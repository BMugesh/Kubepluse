package com.kubepulse.chaos.support;

import io.fabric8.kubernetes.api.model.ContainerStatusBuilder;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.PodBuilder;
import io.fabric8.kubernetes.api.model.PodConditionBuilder;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import io.fabric8.kubernetes.api.model.apps.DeploymentBuilder;

import java.util.Map;
import java.util.UUID;

/**
 * Shared test builders for Kubernetes {@link Pod} and {@link Deployment} fixtures.
 */
public final class TestKubernetesFixtures {

    public static final String NAMESPACE = "kubepulse";
    public static final String DEPLOYMENT = "victim-service";

    private TestKubernetesFixtures() {
    }

    public static Pod readyPod(String name) {
        return readyPod(name, NAMESPACE, Map.of("app", DEPLOYMENT), 0);
    }

    public static Pod readyPod(String name, String namespace, Map<String, String> labels, int restarts) {
        return new PodBuilder()
                .withNewMetadata()
                    .withName(name)
                    .withNamespace(namespace)
                    .withUid(UUID.nameUUIDFromBytes(name.getBytes()).toString())
                    .withLabels(labels)
                .endMetadata()
                .withNewSpec()
                    .withNodeName("minikube")
                .endSpec()
                .withNewStatus()
                    .withPhase("Running")
                    .withPodIP("10.244.0.10")
                    .withConditions(new PodConditionBuilder()
                            .withType("Ready")
                            .withStatus("True")
                            .build())
                    .withContainerStatuses(new ContainerStatusBuilder()
                            .withName(DEPLOYMENT)
                            .withReady(true)
                            .withRestartCount(restarts)
                            .build())
                .endStatus()
                .build();
    }

    public static Pod terminatingPod(String name) {
        return new PodBuilder(readyPod(name))
                .editMetadata()
                    .withDeletionTimestamp("2026-12-10T04:00:00Z")
                .endMetadata()
                .build();
    }

    public static Pod unreadyPod(String name, String phase) {
        return new PodBuilder()
                .withNewMetadata()
                    .withName(name)
                    .withNamespace(NAMESPACE)
                    .withUid(UUID.nameUUIDFromBytes(name.getBytes()).toString())
                    .withLabels(Map.of("app", DEPLOYMENT))
                .endMetadata()
                .withNewSpec()
                    .withNodeName("minikube")
                .endSpec()
                .withNewStatus()
                    .withPhase(phase)
                    .withConditions(new PodConditionBuilder()
                            .withType("Ready")
                            .withStatus("False")
                            .build())
                    .withContainerStatuses(new ContainerStatusBuilder()
                            .withName(DEPLOYMENT)
                            .withReady(false)
                            .withRestartCount(0)
                            .build())
                .endStatus()
                .build();
    }

    public static Deployment deployment(int desired, int ready, int available, boolean paused) {
        return new DeploymentBuilder()
                .withNewMetadata()
                    .withName(DEPLOYMENT)
                    .withNamespace(NAMESPACE)
                    .withLabels(Map.of("app", DEPLOYMENT))
                .endMetadata()
                .withNewSpec()
                    .withReplicas(desired)
                    .withPaused(paused)
                    .withNewSelector()
                        .withMatchLabels(Map.of("app", DEPLOYMENT))
                    .endSelector()
                .endSpec()
                .withNewStatus()
                    .withReplicas(desired)
                    .withReadyReplicas(ready)
                    .withAvailableReplicas(available)
                .endStatus()
                .build();
    }
}
