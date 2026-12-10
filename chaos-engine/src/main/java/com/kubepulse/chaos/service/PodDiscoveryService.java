package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.dto.PodDiscoveryResponse;
import com.kubepulse.chaos.dto.PodInfo;
import com.kubepulse.chaos.exception.ChaosException;
import io.fabric8.kubernetes.api.model.ContainerStatus;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.PodCondition;
import io.fabric8.kubernetes.api.model.PodList;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.KubernetesClientException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

import java.util.Collections;
import java.util.List;
import java.util.Optional;

/**
 * Discovers target workload pods and Deployment metadata from the Kubernetes API
 * and maps them into sanitized DTOs.
 */
@Service
public class PodDiscoveryService {

    private static final Logger log = LoggerFactory.getLogger(PodDiscoveryService.class);

    private final KubernetesClient kubernetesClient;
    private final TargetProperties targetProperties;
    private final ChaosProperties chaosProperties;

    public PodDiscoveryService(
            KubernetesClient kubernetesClient,
            TargetProperties targetProperties,
            ChaosProperties chaosProperties
    ) {
        this.kubernetesClient = kubernetesClient;
        this.targetProperties = targetProperties;
        this.chaosProperties = chaosProperties;
    }

    public PodDiscoveryResponse discoverPods() {
        List<Pod> rawPods = findTargetPodsRaw();
        List<PodInfo> podInfos = rawPods.stream()
                .map(this::toPodInfo)
                .toList();

        int readyCount = (int) podInfos.stream().filter(PodInfo::ready).count();
        int eligibleCount = (int) podInfos.stream().filter(PodInfo::eligible).count();

        return new PodDiscoveryResponse(
                targetProperties.namespace(),
                podInfos.size(),
                readyCount,
                eligibleCount,
                podInfos
        );
    }

    public List<Pod> findTargetPodsRaw() {
        try {
            PodList list = kubernetesClient.pods()
                    .inNamespace(targetProperties.namespace())
                    .withLabels(targetProperties.parsedLabels())
                    .list();
            if (list == null || list.getItems() == null) {
                return Collections.emptyList();
            }
            return list.getItems();
        } catch (KubernetesClientException ex) {
            log.error("Failed to query target pods in namespace={} labels={}",
                    targetProperties.namespace(), targetProperties.label(), ex);
            throw new ChaosException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "Unable to query Kubernetes pods in namespace '" + targetProperties.namespace() + "'",
                    ex
            );
        }
    }

    public Optional<Pod> findPodByName(String podName) {
        try {
            Pod pod = kubernetesClient.pods()
                    .inNamespace(targetProperties.namespace())
                    .withName(podName)
                    .get();
            return Optional.ofNullable(pod);
        } catch (KubernetesClientException ex) {
            log.error("Failed to fetch pod={} in namespace={}", podName, targetProperties.namespace(), ex);
            throw new ChaosException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "Unable to query pod '" + podName + "' from Kubernetes API",
                    ex
            );
        }
    }

    public Optional<Deployment> getTargetDeployment() {
        try {
            Deployment deployment = kubernetesClient.apps().deployments()
                    .inNamespace(targetProperties.namespace())
                    .withName(targetProperties.deployment())
                    .get();
            return Optional.ofNullable(deployment);
        } catch (KubernetesClientException ex) {
            log.error("Failed to fetch deployment={} in namespace={}",
                    targetProperties.deployment(), targetProperties.namespace(), ex);
            throw new ChaosException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "Unable to query target deployment '" + targetProperties.deployment() + "'",
                    ex
            );
        }
    }

    public boolean isDeploymentHealthy(Deployment deployment) {
        if (deployment == null || deployment.getSpec() == null || deployment.getStatus() == null) {
            return false;
        }
        if (Boolean.TRUE.equals(deployment.getSpec().getPaused())) {
            return false;
        }
        Integer readyReplicas = deployment.getStatus().getReadyReplicas();
        Integer availableReplicas = deployment.getStatus().getAvailableReplicas();
        int minimumRequired = chaosProperties.minimumHealthyReplicas();
        return readyReplicas != null
                && readyReplicas >= minimumRequired
                && availableReplicas != null
                && availableReplicas >= minimumRequired;
    }

    public PodInfo toPodInfo(Pod pod) {
        String name = pod.getMetadata() != null ? pod.getMetadata().getName() : "unknown";
        String namespace = pod.getMetadata() != null ? pod.getMetadata().getNamespace() : targetProperties.namespace();
        String phase = pod.getStatus() != null && pod.getStatus().getPhase() != null
                ? pod.getStatus().getPhase()
                : "Unknown";
        boolean terminating = isPodTerminating(pod);
        boolean ready = isPodReady(pod) && !terminating;
        boolean eligible = isPodEligible(pod);
        int restarts = calculateRestartCount(pod);
        String podIP = pod.getStatus() != null ? pod.getStatus().getPodIP() : null;
        String nodeName = pod.getSpec() != null ? pod.getSpec().getNodeName() : null;

        return new PodInfo(
                name,
                namespace,
                phase,
                ready,
                terminating,
                eligible,
                restarts,
                podIP,
                nodeName
        );
    }

    public static boolean isPodTerminating(Pod pod) {
        return pod != null
                && pod.getMetadata() != null
                && pod.getMetadata().getDeletionTimestamp() != null
                && !pod.getMetadata().getDeletionTimestamp().isBlank();
    }

    public static boolean isPodRunning(Pod pod) {
        return pod != null
                && pod.getStatus() != null
                && "Running".equalsIgnoreCase(pod.getStatus().getPhase());
    }

    public static boolean isPodReady(Pod pod) {
        if (!isPodRunning(pod)) {
            return false;
        }
        List<PodCondition> conditions = pod.getStatus().getConditions();
        if (conditions != null && !conditions.isEmpty()) {
            return conditions.stream()
                    .anyMatch(c -> "Ready".equalsIgnoreCase(c.getType()) && "True".equalsIgnoreCase(c.getStatus()));
        }
        List<ContainerStatus> containerStatuses = pod.getStatus().getContainerStatuses();
        return containerStatuses != null
                && !containerStatuses.isEmpty()
                && containerStatuses.stream().allMatch(cs -> Boolean.TRUE.equals(cs.getReady()));
    }

    public static boolean isPodEligible(Pod pod) {
        return isPodRunning(pod) && isPodReady(pod) && !isPodTerminating(pod);
    }

    public static int calculateRestartCount(Pod pod) {
        if (pod == null || pod.getStatus() == null || pod.getStatus().getContainerStatuses() == null) {
            return 0;
        }
        return pod.getStatus().getContainerStatuses().stream()
                .mapToInt(cs -> cs.getRestartCount() != null ? cs.getRestartCount() : 0)
                .sum();
    }
}
