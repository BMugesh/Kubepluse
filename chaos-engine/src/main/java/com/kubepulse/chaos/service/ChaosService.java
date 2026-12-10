package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.dto.ChaosHealthResponse;
import com.kubepulse.chaos.dto.ChaosRequest;
import com.kubepulse.chaos.dto.ChaosResponse;
import com.kubepulse.chaos.dto.ExperimentResult;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ChaosExperiment;
import com.kubepulse.chaos.model.ExperimentStatus;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Collectors;

/**
 * Coordinates controlled chaos experiments: locking, safety validation, pod selection,
 * Fabric8 termination, asynchronous recovery monitoring, and bounded in-memory history.
 */
@Service
public class ChaosService {

    private static final Logger log = LoggerFactory.getLogger(ChaosService.class);

    private final PodDiscoveryService podDiscoveryService;
    private final SafetyPolicyService safetyPolicyService;
    private final PodTerminationService podTerminationService;
    private final RecoveryMonitorService recoveryMonitorService;
    private final TargetProperties targetProperties;
    private final ChaosProperties chaosProperties;
    private final ExecutorService monitorExecutor;
    private final boolean ownsExecutor;

    private final AtomicReference<String> activeExperimentId = new AtomicReference<>(null);
    private final Object storeLock = new Object();
    private final Map<String, ChaosExperiment> experimentHistory;

    @Autowired
    public ChaosService(
            PodDiscoveryService podDiscoveryService,
            SafetyPolicyService safetyPolicyService,
            PodTerminationService podTerminationService,
            RecoveryMonitorService recoveryMonitorService,
            TargetProperties targetProperties,
            ChaosProperties chaosProperties
    ) {
        this(
                podDiscoveryService,
                safetyPolicyService,
                podTerminationService,
                recoveryMonitorService,
                targetProperties,
                chaosProperties,
                Executors.newSingleThreadExecutor(r -> {
                    Thread t = new Thread(r, "chaos-recovery-monitor");
                    t.setDaemon(true);
                    return t;
                }),
                true
        );
    }

    ChaosService(
            PodDiscoveryService podDiscoveryService,
            SafetyPolicyService safetyPolicyService,
            PodTerminationService podTerminationService,
            RecoveryMonitorService recoveryMonitorService,
            TargetProperties targetProperties,
            ChaosProperties chaosProperties,
            ExecutorService monitorExecutor,
            boolean ownsExecutor
    ) {
        this.podDiscoveryService = podDiscoveryService;
        this.safetyPolicyService = safetyPolicyService;
        this.podTerminationService = podTerminationService;
        this.recoveryMonitorService = recoveryMonitorService;
        this.targetProperties = targetProperties;
        this.chaosProperties = chaosProperties;
        this.monitorExecutor = monitorExecutor;
        this.ownsExecutor = ownsExecutor;
        this.experimentHistory = new LinkedHashMap<>() {
            @Override
            protected boolean removeEldestEntry(Map.Entry<String, ChaosExperiment> eldest) {
                return size() > chaosProperties.maxHistorySize() && !eldest.getValue().getStatus().isActive();
            }
        };
    }

    public ChaosHealthResponse getHealth() {
        try {
            Optional<Deployment> deploymentOpt = podDiscoveryService.getTargetDeployment();
            if (deploymentOpt.isEmpty()) {
                return new ChaosHealthResponse(
                        "DEGRADED",
                        true,
                        targetProperties.namespace(),
                        targetProperties.deployment(),
                        false,
                        null,
                        null,
                        activeExperimentId.get(),
                        "Connected to Kubernetes API, but target deployment '" + targetProperties.deployment() + "' was not found"
                );
            }

            Deployment deployment = deploymentOpt.get();
            Integer desired = deployment.getSpec() != null ? deployment.getSpec().getReplicas() : null;
            Integer ready = deployment.getStatus() != null ? deployment.getStatus().getReadyReplicas() : null;
            boolean available = podDiscoveryService.isDeploymentHealthy(deployment);

            return new ChaosHealthResponse(
                    "UP",
                    true,
                    targetProperties.namespace(),
                    targetProperties.deployment(),
                    available,
                    desired,
                    ready,
                    activeExperimentId.get(),
                    available ? "Kubernetes connected and target workload healthy" : "Kubernetes connected; target workload degraded"
            );
        } catch (ChaosException ex) {
            return new ChaosHealthResponse(
                    "DEGRADED",
                    false,
                    targetProperties.namespace(),
                    targetProperties.deployment(),
                    false,
                    null,
                    null,
                    activeExperimentId.get(),
                    ex.getMessage()
            );
        }
    }

    public ChaosResponse triggerKillPod(ChaosRequest request) {
        return triggerKillPod(request, null);
    }

    ChaosResponse triggerKillPod(ChaosRequest request, Runnable preTerminationHook) {
        String reason = request != null && request.reason() != null && !request.reason().isBlank()
                ? request.reason().trim()
                : "Controlled self-healing verification";
        int timeoutSeconds = request != null && request.timeoutSeconds() != null
                ? request.timeoutSeconds()
                : chaosProperties.recoveryTimeoutSeconds();

        String experimentId = UUID.randomUUID().toString();
        if (!activeExperimentId.compareAndSet(null, experimentId)) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    activeExperimentId.get(),
                    "An active chaos experiment (" + activeExperimentId.get() + ") is already running"
            );
        }

        ChaosExperiment experiment = new ChaosExperiment(
                experimentId,
                reason,
                targetProperties.namespace(),
                targetProperties.deployment(),
                timeoutSeconds,
                Instant.now()
        );
        saveExperiment(experiment);

        boolean asyncMonitoringStarted = false;
        try {
            experiment.transitionTo(ExperimentStatus.VALIDATING, Instant.now(), "Validating cluster and safety policies");

            List<Pod> eligiblePods = safetyPolicyService.validateExperimentSafety(experimentId, false);
            Pod selectedPod = safetyPolicyService.selectTargetPod(experimentId, eligiblePods);
            String targetPodName = selectedPod.getMetadata().getName();
            String targetPodUid = selectedPod.getMetadata().getUid();
            experiment.markTargetSelected(targetPodName, targetPodUid);

            Set<String> baselinePodUids = podDiscoveryService.findTargetPodsRaw().stream()
                    .map(p -> p.getMetadata() != null ? p.getMetadata().getUid() : null)
                    .filter(uid -> uid != null && !uid.isBlank())
                    .collect(Collectors.toSet());

            if (preTerminationHook != null) {
                preTerminationHook.run();
            }

            if (experiment.isCancelled()) {
                throw new ChaosException(
                        HttpStatus.CONFLICT,
                        experimentId,
                        "Experiment was cancelled before pod deletion"
                );
            }

            podTerminationService.terminatePod(targetPodName, experiment);

            CompletableFuture.runAsync(() -> {
                try {
                    recoveryMonitorService.monitorRecovery(experiment, baselinePodUids);
                } finally {
                    activeExperimentId.compareAndSet(experimentId, null);
                }
            }, monitorExecutor);
            asyncMonitoringStarted = true;

            return experiment.toChaosResponse();
        } catch (ChaosException ex) {
            if (!experiment.isCancelled()) {
                ExperimentStatus terminalStatus = experiment.getStatus() == ExperimentStatus.TERMINATING
                        ? ExperimentStatus.FAILED
                        : ExperimentStatus.REJECTED;
                experiment.complete(terminalStatus, false, 0L, Instant.now(), ex.getMessage());
            }
            throw ex;
        } catch (RuntimeException ex) {
            experiment.complete(ExperimentStatus.FAILED, false, 0L, Instant.now(), ex.getMessage());
            throw ex;
        } finally {
            if (!asyncMonitoringStarted) {
                activeExperimentId.compareAndSet(experimentId, null);
            }
        }
    }

    public ExperimentResult getExperiment(String experimentId) {
        ChaosExperiment experiment;
        synchronized (storeLock) {
            experiment = experimentHistory.get(experimentId);
        }
        if (experiment == null) {
            throw new ChaosException(HttpStatus.NOT_FOUND, experimentId, "Experiment '" + experimentId + "' not found");
        }
        return experiment.toExperimentResult();
    }

    public List<ExperimentResult> getExperimentHistory() {
        List<ChaosExperiment> snapshot;
        synchronized (storeLock) {
            snapshot = new ArrayList<>(experimentHistory.values());
        }
        Collections.reverse(snapshot);
        return snapshot.stream()
                .map(ChaosExperiment::toExperimentResult)
                .toList();
    }

    public ExperimentResult cancelExperiment(String experimentId) {
        ChaosExperiment experiment;
        synchronized (storeLock) {
            experiment = experimentHistory.get(experimentId);
        }
        if (experiment == null) {
            throw new ChaosException(HttpStatus.NOT_FOUND, experimentId, "Experiment '" + experimentId + "' not found");
        }

        synchronized (experiment) {
            if (experiment.isDeletionExecuted()) {
                throw new ChaosException(
                        HttpStatus.CONFLICT,
                        experimentId,
                        "Cannot cancel experiment after pod termination was already executed (current status: "
                                + experiment.getStatus() + ")"
                );
            }
            if (!experiment.getStatus().isActive()) {
                throw new ChaosException(
                        HttpStatus.CONFLICT,
                        experimentId,
                        "Experiment is already in terminal state: " + experiment.getStatus()
                );
            }
            experiment.cancelBeforeDeletion(Instant.now());
            activeExperimentId.compareAndSet(experimentId, null);
            log.info("Cancelled experiment [experimentId={}] prior to pod deletion", experimentId);
            return experiment.toExperimentResult();
        }
    }

    private void saveExperiment(ChaosExperiment experiment) {
        synchronized (storeLock) {
            experimentHistory.put(experiment.getExperimentId(), experiment);
        }
    }

    @PreDestroy
    public void shutdownExecutor() {
        if (ownsExecutor) {
            monitorExecutor.shutdownNow();
        }
    }
}
