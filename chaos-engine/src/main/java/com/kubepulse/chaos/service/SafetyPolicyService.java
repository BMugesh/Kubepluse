package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ChaosExperiment;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ThreadLocalRandom;

/**
 * Enforces safety policies prior to selecting and terminating any Kubernetes pod.
 */
@Service
public class SafetyPolicyService {

    private static final Logger log = LoggerFactory.getLogger(SafetyPolicyService.class);

    private final PodDiscoveryService podDiscoveryService;
    private final TargetProperties targetProperties;
    private final ChaosProperties chaosProperties;

    public SafetyPolicyService(
            PodDiscoveryService podDiscoveryService,
            TargetProperties targetProperties,
            ChaosProperties chaosProperties
    ) {
        this.podDiscoveryService = podDiscoveryService;
        this.targetProperties = targetProperties;
        this.chaosProperties = chaosProperties;
    }

    /**
     * Validates cluster readiness, Deployment availability, and minimum healthy replicas,
     * returning the eligible pods that may be safely targeted.
     */
    public List<Pod> validateExperimentSafety(String experimentId, boolean anotherExperimentActive) {
        if (anotherExperimentActive) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Another chaos experiment is already in progress; overlapping experiments are forbidden"
            );
        }

        if (chaosProperties.maximumDisruptions() != 1) {
            throw new ChaosException(
                    HttpStatus.BAD_REQUEST,
                    experimentId,
                    "Phase 2 permits at most 1 disruption per experiment"
            );
        }

        Deployment deployment = podDiscoveryService.getTargetDeployment()
                .orElseThrow(() -> new ChaosException(
                        HttpStatus.CONFLICT,
                        experimentId,
                        "Target deployment '" + targetProperties.deployment() + "' was not found in namespace '"
                                + targetProperties.namespace() + "'"
                ));

        validateDeploymentState(experimentId, deployment);

        List<Pod> livePods = podDiscoveryService.findTargetPodsRaw();
        List<Pod> eligiblePods = livePods.stream()
                .filter(this::belongsToTargetWorkload)
                .filter(PodDiscoveryService::isPodEligible)
                .toList();

        int minHealthy = chaosProperties.minimumHealthyReplicas();
        if (eligiblePods.size() < minHealthy) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Safety rejection: found " + eligiblePods.size()
                            + " healthy eligible pods, below minimum required threshold of " + minHealthy
            );
        }

        log.info("Safety checks passed [experimentId={}, eligiblePods={}, minimumHealthyReplicas={}]",
                experimentId, eligiblePods.size(), minHealthy);
        return eligiblePods;
    }

    /**
     * Selects one eligible pod from validated candidates.
     */
    public Pod selectTargetPod(String experimentId, List<Pod> eligiblePods) {
        if (eligiblePods == null || eligiblePods.isEmpty()) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "No eligible Running and Ready pods available for termination"
            );
        }
        int index = eligiblePods.size() == 1
                ? 0
                : ThreadLocalRandom.current().nextInt(eligiblePods.size());
        return eligiblePods.get(index);
    }

    /**
     * Revalidates safety invariants and cancellation state immediately prior to pod deletion.
     */
    public Pod validatePodBeforeTermination(String podName, ChaosExperiment experiment) {
        String experimentId = experiment.getExperimentId();
        if (experiment.isCancelled()) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Experiment was cancelled before pod deletion could execute"
            );
        }

        Deployment deployment = podDiscoveryService.getTargetDeployment()
                .orElseThrow(() -> new ChaosException(
                        HttpStatus.CONFLICT,
                        experimentId,
                        "Target deployment disappeared prior to termination"
                ));
        validateDeploymentState(experimentId, deployment);

        Pod livePod = podDiscoveryService.findPodByName(podName)
                .orElseThrow(() -> new ChaosException(
                        HttpStatus.CONFLICT,
                        experimentId,
                        "Selected pod '" + podName + "' no longer exists"
                ));

        if (!belongsToTargetWorkload(livePod)) {
            throw new ChaosException(
                    HttpStatus.FORBIDDEN,
                    experimentId,
                    "Pod '" + podName + "' does not match protected target namespace/labels"
            );
        }

        if (PodDiscoveryService.isPodTerminating(livePod)) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Pod '" + podName + "' is already terminating"
            );
        }

        if (!PodDiscoveryService.isPodEligible(livePod)) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Pod '" + podName + "' is no longer Running and Ready"
            );
        }

        long currentHealthyCount = podDiscoveryService.findTargetPodsRaw().stream()
                .filter(this::belongsToTargetWorkload)
                .filter(PodDiscoveryService::isPodEligible)
                .count();

        if (currentHealthyCount < chaosProperties.minimumHealthyReplicas()) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Pre-deletion safety check failed: healthy replica count dropped to " + currentHealthyCount
            );
        }

        return livePod;
    }

    private void validateDeploymentState(String experimentId, Deployment deployment) {
        if (deployment.getSpec() == null || deployment.getStatus() == null) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Target deployment status could not be verified"
            );
        }
        if (Boolean.TRUE.equals(deployment.getSpec().getPaused())) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Target deployment '" + targetProperties.deployment() + "' is paused"
            );
        }
        Integer desired = deployment.getSpec().getReplicas();
        Integer ready = deployment.getStatus().getReadyReplicas();
        Integer available = deployment.getStatus().getAvailableReplicas();
        int minHealthy = chaosProperties.minimumHealthyReplicas();

        if (desired == null || desired < minHealthy) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Target deployment desired replicas (" + desired + ") is below minimum healthy threshold (" + minHealthy + ")"
            );
        }
        if (ready == null || ready < minHealthy || available == null || available < minHealthy) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    experimentId,
                    "Target deployment is not sufficiently available (ready=" + ready + ", available=" + available
                            + ", required>=" + minHealthy + ")"
            );
        }
    }

    public boolean belongsToTargetWorkload(Pod pod) {
        if (pod == null || pod.getMetadata() == null) {
            return false;
        }
        if (!targetProperties.namespace().equals(pod.getMetadata().getNamespace())) {
            return false;
        }
        Map<String, String> podLabels = pod.getMetadata().getLabels();
        if (podLabels == null || podLabels.isEmpty()) {
            return false;
        }
        for (Map.Entry<String, String> required : targetProperties.parsedLabels().entrySet()) {
            if (!required.getValue().equals(podLabels.get(required.getKey()))) {
                return false;
            }
        }
        return true;
    }
}
