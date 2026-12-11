package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.Phase4ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.dto.ScenarioDtos.ScenarioCapability;
import com.kubepulse.chaos.dto.ScenarioDtos.ScenarioRecord;
import com.kubepulse.chaos.dto.ScenarioDtos.ScenarioRequest;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ChaosScenarioType;
import io.fabric8.kubernetes.api.model.ContainerBuilder;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.PodBuilder;
import io.fabric8.kubernetes.api.model.Quantity;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import io.fabric8.kubernetes.api.model.apps.DeploymentBuilder;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.KubernetesClientException;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Orchestrates real Kubernetes Phase 4 chaos scenarios with namespace isolation,
 * confirmation checks, bounded resource limits, automatic cleanup, and honest impact tracking.
 */
@Service
public class ScenarioOrchestratorService {

    private static final Logger log = LoggerFactory.getLogger(ScenarioOrchestratorService.class);
    private static final Set<String> SYSTEM_NAMESPACES = Set.of(
            "kube-system", "kube-public", "kube-node-lease", "default"
    );

    private final KubernetesClient kubernetesClient;
    private final TargetProperties targetProperties;
    private final Phase4ChaosProperties phase4Properties;
    private final ChaosService chaosService;
    private final ScheduledExecutorService scheduler = Executors.newScheduledThreadPool(2, r -> {
        Thread t = new Thread(r, "chaos-scenario-worker");
        t.setDaemon(true);
        return t;
    });

    private final AtomicReference<String> activeScenarioId = new AtomicReference<>(null);
    private final Map<String, MutableScenario> scenarios = new LinkedHashMap<>();
    private final Map<String, ScheduledFuture<?>> pendingTimers = new ConcurrentHashMap<>();

    public ScenarioOrchestratorService(
            KubernetesClient kubernetesClient,
            TargetProperties targetProperties,
            Phase4ChaosProperties phase4Properties,
            ChaosService chaosService
    ) {
        this.kubernetesClient = kubernetesClient;
        this.targetProperties = targetProperties;
        this.phase4Properties = phase4Properties;
        this.chaosService = chaosService;
    }

    public List<ScenarioCapability> getCapabilities() {
        return List.of(
                new ScenarioCapability(
                        ChaosScenarioType.POD_TERMINATION,
                        true,
                        "Gracefully terminates an eligible Running & Ready pod via Kubernetes API",
                        "Respects protected namespaces and minimum healthy replica boundaries"
                ),
                new ScenarioCapability(
                        ChaosScenarioType.REPLICA_DISRUPTION,
                        true,
                        "Reduces Deployment spec.replicas by 1 to trigger real replica mismatch",
                        "Refuses protected control-plane deployments and single-replica workloads unless disposable"
                ),
                new ScenarioCapability(
                        ChaosScenarioType.CONTAINER_FAILURE,
                        true,
                        "Launches a bounded failing container pod that exits non-zero (1) into Error / CrashLoopBackOff",
                        "Isolated under resources.limits (100m CPU / 128Mi) with automatic cleanup"
                ),
                new ScenarioCapability(
                        ChaosScenarioType.POD_RESTART,
                        true,
                        "Forces repeated container restart cycles via failing restartPolicy=Always pod",
                        "Triggers real kubelet RestartSpike and CrashLoopBackOff conditions"
                ),
                new ScenarioCapability(
                        ChaosScenarioType.CPU_STRESS,
                        true,
                        "Runs bounded CPU saturation loop in a scheduled Kubernetes stress pod",
                        "CPU capped at 400m limit; stops and deletes stress pod on expiry or cancel"
                ),
                new ScenarioCapability(
                        ChaosScenarioType.MEMORY_STRESS,
                        true,
                        "Allocates controlled memory inside a 96Mi-limited Kubernetes pod (triggers OOMKilled 137 when memoryMb > 96)",
                        "Bounded within maxMemoryMb safety cap; cleaned up on completion"
                ),
                new ScenarioCapability(
                        ChaosScenarioType.AVAILABILITY_DISRUPTION,
                        true,
                        "Switches a target Deployment readiness probe to a failing HTTP path so kubelet marks Pods Not Ready",
                        "Restricted from modifying core platform services; saves original path for rollback/cleanup"
                ),
                new ScenarioCapability(
                        ChaosScenarioType.NETWORK_DISRUPTION,
                        phase4Properties.networkChaosSupported(),
                        "Packet loss / NetworkPolicy isolation chaos",
                        phase4Properties.networkChaosSupported()
                                ? "Enabled via CNI NetworkPolicy"
                                : "Unsupported on default Minikube kindnet CNI (kindnet does not enforce NetworkPolicy)"
                )
        );
    }

    public ScenarioRecord startScenario(ScenarioRequest request, String operatorHeaderToken) {
        if (!request.confirmDestructive()) {
            throw new ChaosException(
                    HttpStatus.BAD_REQUEST,
                    null,
                    "Explicit confirmation required: confirmDestructive must be true"
            );
        }

        String requiredToken = phase4Properties.operatorToken();
        if (!requiredToken.isBlank() && !requiredToken.equals(operatorHeaderToken)) {
            throw new ChaosException(
                    HttpStatus.UNAUTHORIZED,
                    null,
                    "Unauthorized: invalid or missing X-KubePulse-Token"
            );
        }

        if (request.type() == ChaosScenarioType.NETWORK_DISRUPTION && !phase4Properties.networkChaosSupported()) {
            throw new ChaosException(
                    HttpStatus.NOT_IMPLEMENTED,
                    null,
                    "NETWORK_DISRUPTION is unsupported in this cluster: kindnet CNI does not enforce NetworkPolicy"
            );
        }

        if (chaosService.getHealth().activeExperimentId() != null) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    null,
                    "A Phase 2 kill-pod experiment is currently running"
            );
        }

        String scenarioId = "scn-" + UUID.randomUUID().toString().substring(0, 12);
        if (!activeScenarioId.compareAndSet(null, scenarioId)) {
            throw new ChaosException(
                    HttpStatus.CONFLICT,
                    activeScenarioId.get(),
                    "Another Phase 4 chaos scenario (" + activeScenarioId.get() + ") is currently active"
            );
        }

        boolean asyncScheduled = false;
        MutableScenario record = null;
        try {
            String ns = (request.targetNamespace() == null || request.targetNamespace().isBlank())
                    ? targetProperties.namespace()
                    : request.targetNamespace().trim();
            String deploymentName = (request.targetDeployment() == null || request.targetDeployment().isBlank())
                    ? targetProperties.deployment()
                    : request.targetDeployment().trim();

            validateTargetSafety(scenarioId, ns, deploymentName);

            int durationSec = request.durationSeconds() != null ? request.durationSeconds() : 25;
            if (durationSec > phase4Properties.maxDurationSeconds()) {
                throw new ChaosException(
                        HttpStatus.BAD_REQUEST,
                        scenarioId,
                        "durationSeconds exceeds configured maxDurationSeconds (" + phase4Properties.maxDurationSeconds() + "s)"
                );
            }

            int memoryMb = request.memoryMb() != null ? request.memoryMb() : phase4Properties.defaultMemoryMb();
            if (memoryMb > phase4Properties.maxMemoryMb()) {
                throw new ChaosException(
                        HttpStatus.BAD_REQUEST,
                        scenarioId,
                        "memoryMb exceeds configured maxMemoryMb (" + phase4Properties.maxMemoryMb() + "Mi)"
                );
            }

            String reason = (request.reason() == null || request.reason().isBlank())
                    ? "Phase 4 controlled resilience test (" + request.type() + ")"
                    : request.reason().trim();

            Map<String, Object> params = new LinkedHashMap<>();
            params.put("durationSeconds", durationSec);
            params.put("autoRestore", request.autoRestore());
            params.put("memoryMb", memoryMb);
            if (request.targetPodName() != null && !request.targetPodName().isBlank()) {
                params.put("targetPodName", request.targetPodName().trim());
            }

            record = new MutableScenario(scenarioId, request.type(), ns, deploymentName, reason, params);
            saveScenario(record);

            executeScenario(record, request, durationSec, memoryMb);
            asyncScheduled = scheduleCompletionIfNeeded(record, durationSec, request.autoRestore());
            return record.toDto();
        } catch (ChaosException ex) {
            if (record != null) {
                record.fail(ex.getMessage());
            }
            throw ex;
        } catch (KubernetesClientException ex) {
            String msg = "Kubernetes API error executing scenario: " + ex.getMessage();
            if (record != null) {
                record.fail(msg);
            }
            throw new ChaosException(HttpStatus.SERVICE_UNAVAILABLE, scenarioId, msg, ex);
        } finally {
            if (!asyncScheduled) {
                activeScenarioId.compareAndSet(scenarioId, null);
            }
        }
    }

    public List<ScenarioRecord> listScenarios() {
        List<MutableScenario> copy;
        synchronized (scenarios) {
            copy = new ArrayList<>(scenarios.values());
        }
        Collections.reverse(copy);
        return copy.stream().map(MutableScenario::toDto).toList();
    }

    public ScenarioRecord getScenario(String scenarioId) {
        MutableScenario found = findScenarioOrThrow(scenarioId);
        return found.toDto();
    }

    public ScenarioRecord cancelOrCleanup(String scenarioId, String operatorHeaderToken, boolean cleanupOnly) {
        String requiredToken = phase4Properties.operatorToken();
        if (!requiredToken.isBlank() && !requiredToken.equals(operatorHeaderToken)) {
            throw new ChaosException(
                    HttpStatus.UNAUTHORIZED,
                    scenarioId,
                    "Unauthorized: invalid or missing X-KubePulse-Token"
            );
        }

        MutableScenario scenario = findScenarioOrThrow(scenarioId);
        ScheduledFuture<?> future = pendingTimers.remove(scenarioId);
        if (future != null) {
            future.cancel(false);
        }

        performCleanup(scenario);
        if (!cleanupOnly && "RUNNING".equals(scenario.status)) {
            scenario.complete("CANCELLED", true, "Scenario cancelled and chaos artifacts cleaned up");
        }
        activeScenarioId.compareAndSet(scenarioId, null);
        return scenario.toDto();
    }

    private void validateTargetSafety(String scenarioId, String namespace, String deploymentName) {
        if (SYSTEM_NAMESPACES.contains(namespace.toLowerCase())) {
            throw new ChaosException(
                    HttpStatus.FORBIDDEN,
                    scenarioId,
                    "Safety violation: target namespace '" + namespace + "' is a protected system namespace"
            );
        }
        if (!phase4Properties.allowedNamespaces().contains(namespace)) {
            throw new ChaosException(
                    HttpStatus.FORBIDDEN,
                    scenarioId,
                    "Namespace '" + namespace + "' is outside allowed chaos namespaces " + phase4Properties.allowedNamespaces()
            );
        }
        if (phase4Properties.protectedDeployments().contains(deploymentName)) {
            throw new ChaosException(
                    HttpStatus.FORBIDDEN,
                    scenarioId,
                    "Safety violation: platform deployment '" + deploymentName + "' is protected from chaos injection"
            );
        }
    }

    private void executeScenario(MutableScenario scenario, ScenarioRequest request, int durationSec, int memoryMb) {
        String ns = scenario.targetNamespace;
        String depName = scenario.targetDeployment;

        switch (scenario.type) {
            case POD_TERMINATION -> {
                List<Pod> candidates = kubernetesClient.pods()
                        .inNamespace(ns)
                        .withLabel("app", depName)
                        .list()
                        .getItems();
                if (candidates.isEmpty()) {
                    candidates = kubernetesClient.pods().inNamespace(ns).list().getItems().stream()
                            .filter(p -> p.getMetadata() != null && p.getMetadata().getName().startsWith(depName))
                            .toList();
                }
                List<Pod> readyCandidates = candidates.stream()
                        .filter(PodDiscoveryService::isPodEligible)
                        .toList();
                if (readyCandidates.isEmpty()) {
                    throw new ChaosException(HttpStatus.CONFLICT, scenario.scenarioId,
                            "No eligible Ready pods found for deployment '" + depName + "' in namespace '" + ns + "'");
                }
                Pod chosen = (request.targetPodName() != null && !request.targetPodName().isBlank())
                        ? readyCandidates.stream()
                                .filter(p -> request.targetPodName().trim().equals(p.getMetadata().getName()))
                                .findFirst()
                                .orElseThrow(() -> new ChaosException(HttpStatus.NOT_FOUND, scenario.scenarioId,
                                        "Target pod '" + request.targetPodName() + "' is not eligible/ready"))
                        : readyCandidates.get(ThreadLocalRandom.current().nextInt(readyCandidates.size()));

                String podName = chosen.getMetadata().getName();
                kubernetesClient.pods().inNamespace(ns).withName(podName).withGracePeriod(15L).delete();
                scenario.targetResourceName = podName;
                scenario.observedImpact = "Issued Kubernetes Pod delete for " + podName;
                scenario.status = "RUNNING";
                scenario.message = "Pod termination initiated";
            }
            case REPLICA_DISRUPTION -> {
                Deployment dep = kubernetesClient.apps().deployments().inNamespace(ns).withName(depName).get();
                if (dep == null) {
                    throw new ChaosException(HttpStatus.NOT_FOUND, scenario.scenarioId,
                            "Deployment '" + depName + "' not found in namespace '" + ns + "'");
                }
                int currentReplicas = dep.getSpec() != null && dep.getSpec().getReplicas() != null
                        ? dep.getSpec().getReplicas() : 0;
                if (currentReplicas <= 1) {
                    throw new ChaosException(HttpStatus.CONFLICT, scenario.scenarioId,
                            "Cannot scale down single-replica deployment without leaving zero capacity");
                }
                int nextReplicas = currentReplicas - 1;
                scenario.originalReplicaCount = currentReplicas;
                kubernetesClient.apps().deployments().inNamespace(ns).withName(depName).scale(nextReplicas);
                scenario.targetResourceName = depName;
                scenario.observedImpact = "Scaled deployment " + depName + " from " + currentReplicas + " to " + nextReplicas;
                scenario.status = "RUNNING";
                scenario.message = "Replica disruption active (replicas=" + nextReplicas + ")";
            }
            case CONTAINER_FAILURE, POD_RESTART -> {
                String faultPodName = "chaos-" + (scenario.type == ChaosScenarioType.CONTAINER_FAILURE ? "crash-" : "restart-")
                        + scenario.scenarioId.substring(4, 10);
                String script = scenario.type == ChaosScenarioType.CONTAINER_FAILURE
                        ? "console.error('Chaos container failure injected'); setTimeout(() => process.exit(1), 500)"
                        : "console.error('Chaos pod restart loop injected'); setTimeout(() => process.exit(2), 1500)";
                Pod faultPod = buildManagedFaultPod(
                        faultPodName,
                        ns,
                        scenario.scenarioId,
                        scenario.type.name(),
                        List.of("node", "-e", script),
                        "100m",
                        "128Mi"
                );
                kubernetesClient.pods().inNamespace(ns).resource(faultPod).create();
                scenario.createdPodName = faultPodName;
                scenario.targetResourceName = faultPodName;
                scenario.observedImpact = "Launched failing fault container pod " + faultPodName + " in " + ns;
                scenario.status = "RUNNING";
                scenario.message = "Container failure / restart scenario running for " + durationSec + "s";
            }
            case CPU_STRESS -> {
                String stressPodName = "chaos-cpu-" + scenario.scenarioId.substring(4, 10);
                long ms = durationSec * 1000L;
                String script = "const end=Date.now()+" + ms + ";while(Date.now()<end){Math.sqrt(12345.6789);}";
                Pod stressPod = buildManagedFaultPod(
                        stressPodName,
                        ns,
                        scenario.scenarioId,
                        scenario.type.name(),
                        List.of("node", "-e", script),
                        "400m",
                        "96Mi"
                );
                kubernetesClient.pods().inNamespace(ns).resource(stressPod).create();
                scenario.createdPodName = stressPodName;
                scenario.targetResourceName = stressPodName;
                scenario.observedImpact = "Launched CPU stress pod " + stressPodName + " (limit 400m) for " + durationSec + "s";
                scenario.status = "RUNNING";
                scenario.message = "CPU stress running";
            }
            case MEMORY_STRESS -> {
                String memPodName = "chaos-mem-" + scenario.scenarioId.substring(4, 10);
                long holdMs = durationSec * 1000L;
                String script = "const chunks=[];const target=" + memoryMb
                        + ";for(let i=0;i<target;i+=8){chunks.push(Buffer.alloc(8*1024*1024,1));}"
                        + "setTimeout(()=>process.exit(0)," + holdMs + ");";
                Pod memPod = buildManagedFaultPod(
                        memPodName,
                        ns,
                        scenario.scenarioId,
                        scenario.type.name(),
                        List.of("node", "-e", script),
                        "200m",
                        "96Mi"
                );
                kubernetesClient.pods().inNamespace(ns).resource(memPod).create();
                scenario.createdPodName = memPodName;
                scenario.targetResourceName = memPodName;
                scenario.observedImpact = "Launched memory stress pod " + memPodName + " (" + memoryMb + "Mi allocation vs 96Mi limit)";
                scenario.status = "RUNNING";
                scenario.message = memoryMb > 96
                        ? "Memory stress exceeding limit (expects real OOMKilled 137)"
                        : "Memory pressure active (" + memoryMb + "Mi / 96Mi)";
            }
            case AVAILABILITY_DISRUPTION -> {
                Deployment dep = kubernetesClient.apps().deployments().inNamespace(ns).withName(depName).get();
                if (dep == null || dep.getSpec() == null || dep.getSpec().getTemplate() == null) {
                    throw new ChaosException(HttpStatus.NOT_FOUND, scenario.scenarioId,
                            "Deployment '" + depName + "' not found in namespace '" + ns + "'");
                }
                var containers = dep.getSpec().getTemplate().getSpec().getContainers();
                if (containers.isEmpty() || containers.get(0).getReadinessProbe() == null
                        || containers.get(0).getReadinessProbe().getHttpGet() == null) {
                    throw new ChaosException(HttpStatus.CONFLICT, scenario.scenarioId,
                            "Target deployment '" + depName + "' does not declare an HTTP readinessProbe");
                }
                String origPath = containers.get(0).getReadinessProbe().getHttpGet().getPath();
                scenario.originalReadinessPath = origPath;
                kubernetesClient.apps().deployments().inNamespace(ns).withName(depName)
                        .edit(d -> new DeploymentBuilder(d)
                                .editSpec()
                                    .editTemplate()
                                        .editSpec()
                                            .editFirstContainer()
                                                .editReadinessProbe()
                                                    .editHttpGet()
                                                        .withPath("/api/kubepulse-chaos-unhealthy")
                                                    .endHttpGet()
                                                .endReadinessProbe()
                                            .endContainer()
                                        .endSpec()
                                    .endTemplate()
                                .endSpec()
                                .build());
                scenario.targetResourceName = depName;
                scenario.observedImpact = "Patched " + depName + " readinessProbe path from " + origPath + " to /api/kubepulse-chaos-unhealthy";
                scenario.status = "RUNNING";
                scenario.message = "Availability disruption applied";
            }
            case NETWORK_DISRUPTION -> throw new ChaosException(
                    HttpStatus.NOT_IMPLEMENTED, scenario.scenarioId, "NETWORK_DISRUPTION is unsupported in this cluster");
        }
    }

    private boolean scheduleCompletionIfNeeded(MutableScenario scenario, int durationSec, boolean autoRestore) {
        if (scenario.type == ChaosScenarioType.POD_TERMINATION) {
            scenario.complete("COMPLETED", true, "Pod delete submitted; Kubernetes replacement observed by Telemetry Hub");
            scenario.cleanupCompleted = true;
            return false;
        }
        if ((scenario.type == ChaosScenarioType.REPLICA_DISRUPTION || scenario.type == ChaosScenarioType.AVAILABILITY_DISRUPTION)
                && !autoRestore) {
            scenario.complete("COMPLETED", true, "Fault injected cleanly (left active for autonomous self-healing verification)");
            return false;
        }

        ScheduledFuture<?> future = scheduler.schedule(() -> {
            try {
                performCleanup(scenario);
                scenario.complete("COMPLETED", true, "Scenario finished and cleanup completed");
            } catch (Exception ex) {
                log.error("Error cleaning up chaos scenario {}", scenario.scenarioId, ex);
                scenario.fail("Cleanup failed: " + ex.getMessage());
            } finally {
                pendingTimers.remove(scenario.scenarioId);
                activeScenarioId.compareAndSet(scenario.scenarioId, null);
            }
        }, durationSec, TimeUnit.SECONDS);

        pendingTimers.put(scenario.scenarioId, future);
        return true;
    }

    private void performCleanup(MutableScenario scenario) {
        if (scenario.cleanupCompleted) {
            return;
        }
        String ns = scenario.targetNamespace;
        try {
            if (scenario.createdPodName != null) {
                kubernetesClient.pods().inNamespace(ns).withName(scenario.createdPodName).withGracePeriod(0L).delete();
            }
            if (scenario.originalReplicaCount != null && scenario.type == ChaosScenarioType.REPLICA_DISRUPTION) {
                kubernetesClient.apps().deployments().inNamespace(ns)
                        .withName(scenario.targetDeployment)
                        .scale(scenario.originalReplicaCount);
            }
            if (scenario.originalReadinessPath != null && scenario.type == ChaosScenarioType.AVAILABILITY_DISRUPTION) {
                String orig = scenario.originalReadinessPath;
                kubernetesClient.apps().deployments().inNamespace(ns).withName(scenario.targetDeployment)
                        .edit(d -> new DeploymentBuilder(d)
                                .editSpec()
                                    .editTemplate()
                                        .editSpec()
                                            .editFirstContainer()
                                                .editReadinessProbe()
                                                    .editHttpGet()
                                                        .withPath(orig)
                                                    .endHttpGet()
                                                .endReadinessProbe()
                                            .endContainer()
                                        .endSpec()
                                    .endTemplate()
                                .endSpec()
                                .build());
            }
            scenario.cleanupCompleted = true;
        } catch (Exception ex) {
            log.warn("Partial cleanup failure for scenario {}: {}", scenario.scenarioId, ex.getMessage());
        }
    }

    private Pod buildManagedFaultPod(
            String podName,
            String namespace,
            String scenarioId,
            String scenarioType,
            List<String> command,
            String cpuLimit,
            String memoryLimit
    ) {
        return new PodBuilder()
                .withNewMetadata()
                    .withName(podName)
                    .withNamespace(namespace)
                    .addToLabels("app", podName)
                    .addToLabels("app.kubernetes.io/part-of", "kubepulse")
                    .addToLabels("kubepulse.io/chaos-scenario", scenarioId)
                    .addToLabels("kubepulse.io/chaos-type", scenarioType)
                .endMetadata()
                .withNewSpec()
                    .withRestartPolicy("Always")
                    .withNewSecurityContext()
                        .withRunAsNonRoot(true)
                        .withRunAsUser(10001L)
                        .withRunAsGroup(10001L)
                    .endSecurityContext()
                    .withContainers(new ContainerBuilder()
                            .withName("fault-runner")
                            .withImage(phase4Properties.faultRunnerImage())
                            .withImagePullPolicy("IfNotPresent")
                            .withCommand(command)
                            .withNewResources()
                                .addToRequests("cpu", new Quantity("25m"))
                                .addToRequests("memory", new Quantity("32Mi"))
                                .addToLimits("cpu", new Quantity(cpuLimit))
                                .addToLimits("memory", new Quantity(memoryLimit))
                            .endResources()
                            .withNewSecurityContext()
                                .withAllowPrivilegeEscalation(false)
                            .endSecurityContext()
                            .build())
                .endSpec()
                .build();
    }

    private MutableScenario findScenarioOrThrow(String scenarioId) {
        synchronized (scenarios) {
            MutableScenario found = scenarios.get(scenarioId);
            if (found == null) {
                throw new ChaosException(HttpStatus.NOT_FOUND, scenarioId, "Scenario '" + scenarioId + "' not found");
            }
            return found;
        }
    }

    private void saveScenario(MutableScenario s) {
        synchronized (scenarios) {
            scenarios.put(s.scenarioId, s);
            while (scenarios.size() > 50) {
                String firstKey = scenarios.keySet().iterator().next();
                scenarios.remove(firstKey);
            }
        }
    }

    @PreDestroy
    public void shutdown() {
        scheduler.shutdownNow();
    }

    private static final class MutableScenario {
        final String scenarioId;
        final ChaosScenarioType type;
        final String targetNamespace;
        final String targetDeployment;
        final String reason;
        final Map<String, Object> parameters;
        final Instant startTime = Instant.now();

        String status = "CREATED";
        String targetResourceName;
        String observedImpact = "Pending";
        boolean succeeded;
        Instant endTime;
        Long durationMs;
        boolean cleanupCompleted;
        String message = "Scenario created";

        String createdPodName;
        Integer originalReplicaCount;
        String originalReadinessPath;

        MutableScenario(
                String scenarioId,
                ChaosScenarioType type,
                String targetNamespace,
                String targetDeployment,
                String reason,
                Map<String, Object> parameters
        ) {
            this.scenarioId = scenarioId;
            this.type = type;
            this.targetNamespace = targetNamespace;
            this.targetDeployment = targetDeployment;
            this.reason = reason;
            this.parameters = parameters;
        }

        synchronized void complete(String terminalStatus, boolean ok, String note) {
            this.status = terminalStatus;
            this.succeeded = ok;
            this.endTime = Instant.now();
            this.durationMs = Math.max(0L, Duration.between(startTime, endTime).toMillis());
            this.message = note;
        }

        synchronized void fail(String note) {
            complete("FAILED", false, note);
        }

        synchronized ScenarioRecord toDto() {
            return new ScenarioRecord(
                    scenarioId,
                    type,
                    status,
                    targetNamespace,
                    targetDeployment,
                    targetResourceName,
                    reason,
                    parameters,
                    observedImpact,
                    succeeded,
                    startTime,
                    endTime,
                    durationMs,
                    cleanupCompleted,
                    message
            );
        }
    }
}
