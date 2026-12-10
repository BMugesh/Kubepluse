package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ChaosExperiment;
import com.kubepulse.chaos.model.ExperimentStatus;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/**
 * Observes Kubernetes replacement pod scheduling, readiness progression,
 * and full Deployment recovery after a controlled pod termination.
 */
@Service
public class RecoveryMonitorService {

    private static final Logger log = LoggerFactory.getLogger(RecoveryMonitorService.class);

    private final PodDiscoveryService podDiscoveryService;
    private final SafetyPolicyService safetyPolicyService;
    private final TargetProperties targetProperties;
    private final ChaosProperties chaosProperties;

    public RecoveryMonitorService(
            PodDiscoveryService podDiscoveryService,
            SafetyPolicyService safetyPolicyService,
            TargetProperties targetProperties,
            ChaosProperties chaosProperties
    ) {
        this.podDiscoveryService = podDiscoveryService;
        this.safetyPolicyService = safetyPolicyService;
        this.targetProperties = targetProperties;
        this.chaosProperties = chaosProperties;
    }

    /**
     * Polls Kubernetes until the replacement pod is Ready and the target Deployment
     * restores its desired healthy replica count, or until the timeout expires.
     */
    public void monitorRecovery(ChaosExperiment experiment, Set<String> baselinePodUids) {
        String experimentId = experiment.getExperimentId();
        String deletedPod = experiment.getTerminatedPod();
        long timeoutNanos = TimeUnit.SECONDS.toNanos(experiment.getTimeoutSeconds());
        long pollIntervalMs = chaosProperties.pollingIntervalMilliseconds();

        experiment.transitionTo(
                ExperimentStatus.WAITING_FOR_REPLACEMENT,
                Instant.now(),
                "Waiting for Kubernetes ReplicaSet to create a replacement pod"
        );

        String detectedReplacementName = null;

        while (true) {
            long elapsedNanos = System.nanoTime() - experiment.getStartNanos();
            if (elapsedNanos >= timeoutNanos) {
                long elapsedMs = TimeUnit.NANOSECONDS.toMillis(elapsedNanos);
                experiment.complete(
                        ExperimentStatus.TIMED_OUT,
                        false,
                        elapsedMs,
                        Instant.now(),
                        "Recovery timed out after " + experiment.getTimeoutSeconds() + " seconds"
                );
                log.warn("Experiment timed out [experimentId={}, deletedPod={}, replacementPod={}, elapsedMs={}]",
                        experimentId, deletedPod, detectedReplacementName, elapsedMs);
                return;
            }

            try {
                List<Pod> livePods = podDiscoveryService.findTargetPodsRaw().stream()
                        .filter(safetyPolicyService::belongsToTargetWorkload)
                        .toList();
                Optional<Deployment> deploymentOpt = podDiscoveryService.getTargetDeployment();

                checkDeletedPodState(experiment, deletedPod, livePods);

                Optional<Pod> replacementOpt = findReplacementPod(livePods, baselinePodUids, deletedPod, detectedReplacementName);
                if (replacementOpt.isPresent()) {
                    Pod replacement = replacementOpt.get();
                    String repName = replacement.getMetadata().getName();
                    String repUid = replacement.getMetadata().getUid();
                    if (detectedReplacementName == null) {
                        detectedReplacementName = repName;
                        experiment.markReplacementDetected(repName, repUid, Instant.now());
                        experiment.transitionTo(
                                ExperimentStatus.RECOVERING,
                                Instant.now(),
                                "Replacement pod '" + repName + "' created; waiting for Ready state"
                        );
                        log.info("Detected replacement pod={} [experimentId={}]", repName, experimentId);
                    }
                    if (PodDiscoveryService.isPodRunning(replacement)) {
                        experiment.markReplacementRunning(Instant.now());
                    }
                    if (PodDiscoveryService.isPodEligible(replacement)) {
                        experiment.markReplacementReady(Instant.now());
                    }

                    if (isDeploymentFullyRecovered(replacement, deploymentOpt, livePods)) {
                        long recoveryMs = Math.max(1L, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - experiment.getStartNanos()));
                        experiment.complete(
                                ExperimentStatus.RECOVERED,
                                true,
                                recoveryMs,
                                Instant.now(),
                                "Victim service recovered successfully"
                        );
                        log.info("Experiment recovered [experimentId={}, deletedPod={}, replacementPod={}, recoveryTimeMs={}]",
                                experimentId, deletedPod, repName, recoveryMs);
                        return;
                    }
                }
            } catch (ChaosException ex) {
                log.warn("Transient Kubernetes API failure during recovery polling [experimentId={}]: {}",
                        experimentId, ex.getMessage());
            } catch (Exception ex) {
                long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - experiment.getStartNanos());
                experiment.complete(
                        ExperimentStatus.FAILED,
                        false,
                        elapsedMs,
                        Instant.now(),
                        "Recovery monitoring failed: " + ex.getMessage()
                );
                log.error("Unexpected failure monitoring recovery [experimentId={}]", experimentId, ex);
                return;
            }

            try {
                Thread.sleep(pollIntervalMs);
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - experiment.getStartNanos());
                experiment.complete(
                        ExperimentStatus.FAILED,
                        false,
                        elapsedMs,
                        Instant.now(),
                        "Recovery monitoring was interrupted"
                );
                return;
            }
        }
    }

    private void checkDeletedPodState(ChaosExperiment experiment, String deletedPodName, List<Pod> livePods) {
        Optional<Pod> original = livePods.stream()
                .filter(p -> p.getMetadata() != null && deletedPodName.equals(p.getMetadata().getName()))
                .findFirst();
        if (original.isEmpty() || PodDiscoveryService.isPodTerminating(original.get())) {
            experiment.markPodDeletedObserved(Instant.now());
        }
    }

    private Optional<Pod> findReplacementPod(
            List<Pod> livePods,
            Set<String> baselinePodUids,
            String deletedPodName,
            String knownReplacementName
    ) {
        if (knownReplacementName != null) {
            return livePods.stream()
                    .filter(p -> p.getMetadata() != null && knownReplacementName.equals(p.getMetadata().getName()))
                    .filter(p -> !PodDiscoveryService.isPodTerminating(p))
                    .findFirst();
        }
        return livePods.stream()
                .filter(p -> p.getMetadata() != null)
                .filter(p -> !PodDiscoveryService.isPodTerminating(p))
                .filter(p -> !deletedPodName.equals(p.getMetadata().getName()))
                .filter(p -> !isBaselinePod(p, baselinePodUids))
                .findFirst();
    }

    private static boolean isBaselinePod(Pod pod, Set<String> baselinePodUids) {
        String uid = pod.getMetadata() != null ? pod.getMetadata().getUid() : null;
        return uid != null && baselinePodUids.contains(uid);
    }

    private boolean isDeploymentFullyRecovered(Pod replacement, Optional<Deployment> deploymentOpt, List<Pod> livePods) {
        if (!PodDiscoveryService.isPodEligible(replacement) || deploymentOpt.isEmpty()) {
            return false;
        }
        Deployment deployment = deploymentOpt.get();
        if (deployment.getSpec() == null || deployment.getStatus() == null) {
            return false;
        }
        int desired = deployment.getSpec().getReplicas() != null
                ? deployment.getSpec().getReplicas()
                : targetProperties.desiredReplicas();

        Integer readyReplicas = deployment.getStatus().getReadyReplicas();
        Integer availableReplicas = deployment.getStatus().getAvailableReplicas();
        long liveReadyCount = livePods.stream()
                .filter(PodDiscoveryService::isPodEligible)
                .count();

        return Objects.nonNull(readyReplicas)
                && readyReplicas >= desired
                && Objects.nonNull(availableReplicas)
                && availableReplicas >= desired
                && liveReadyCount >= desired;
    }
}
