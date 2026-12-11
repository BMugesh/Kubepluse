package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.Phase4ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.dto.ChaosHealthResponse;
import com.kubepulse.chaos.dto.ScenarioDtos.ScenarioRecord;
import com.kubepulse.chaos.dto.ScenarioDtos.ScenarioRequest;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ChaosScenarioType;
import io.fabric8.kubernetes.api.model.NamespaceBuilder;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.PodBuilder;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import io.fabric8.kubernetes.api.model.apps.DeploymentBuilder;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.server.mock.EnableKubernetesMockClient;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@EnableKubernetesMockClient(crud = true)
class ScenarioOrchestratorServiceTest {

    KubernetesClient client;

    private ScenarioOrchestratorService orchestrator;
    private ChaosService mockChaosService;

    @BeforeEach
    void setUp() {
        TargetProperties targetProps = new TargetProperties("kubepulse", "victim-service", "app=victim-service", 3);
        Phase4ChaosProperties phase4Props = new Phase4ChaosProperties(
                List.of("kubepulse", "kubepulse-test"),
                List.of("chaos-engine", "telemetry-hub", "remediation-engine", "mongodb"),
                List.of("http://localhost:5173"),
                "telemetry-hub:1.0.0",
                120,
                64,
                160,
                "secret-token",
                false
        );

        mockChaosService = mock(ChaosService.class);
        when(mockChaosService.getHealth()).thenReturn(new ChaosHealthResponse(
                "UP", true, "kubepulse", "victim-service", true, 3, 3, null, "OK"
        ));

        client.namespaces().resource(new NamespaceBuilder().withNewMetadata().withName("kubepulse-test").endMetadata().build()).create();
        client.apps().deployments().inNamespace("kubepulse").resource(new DeploymentBuilder()
                .withNewMetadata().withName("victim-service").withNamespace("kubepulse").endMetadata()
                .withNewSpec()
                    .withReplicas(3)
                    .withNewSelector().addToMatchLabels("app", "victim-service").endSelector()
                    .withNewTemplate()
                        .withNewMetadata().addToLabels("app", "victim-service").endMetadata()
                        .withNewSpec()
                            .addNewContainer()
                                .withName("victim-service")
                                .withImage("victim-service:1.0.0")
                                .withNewReadinessProbe()
                                    .withNewHttpGet().withPath("/actuator/health/readiness").withNewPort(8080).endHttpGet()
                                .endReadinessProbe()
                            .endContainer()
                        .endSpec()
                    .endTemplate()
                .endSpec()
                .build()).create();

        orchestrator = new ScenarioOrchestratorService(client, targetProps, phase4Props, mockChaosService);
        // Reference unused ChaosProperties constructor sanity
        assertThat(new ChaosProperties(2, 1, 60, 1000, 30, 50).maximumDisruptions()).isEqualTo(1);
    }

    @AfterEach
    void tearDown() {
        orchestrator.shutdown();
    }

    @Test
    void enforcesSafetyBoundariesTokenConfirmationAndHonestUnsupportedNetwork() {
        ScenarioRequest missingConfirm = new ScenarioRequest(
                ChaosScenarioType.REPLICA_DISRUPTION, "kubepulse", "victim-service", null, "Test", 15, null, false, false
        );
        assertThatThrownBy(() -> orchestrator.startScenario(missingConfirm, "secret-token"))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.BAD_REQUEST);

        ScenarioRequest badToken = new ScenarioRequest(
                ChaosScenarioType.REPLICA_DISRUPTION, "kubepulse", "victim-service", null, "Test", 15, null, false, true
        );
        assertThatThrownBy(() -> orchestrator.startScenario(badToken, "wrong"))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.UNAUTHORIZED);

        ScenarioRequest systemNs = new ScenarioRequest(
                ChaosScenarioType.POD_TERMINATION, "kube-system", "coredns", null, "Unsafe", 15, null, false, true
        );
        assertThatThrownBy(() -> orchestrator.startScenario(systemNs, "secret-token"))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.FORBIDDEN);

        ScenarioRequest protectedDeploy = new ScenarioRequest(
                ChaosScenarioType.REPLICA_DISRUPTION, "kubepulse", "telemetry-hub", null, "Unsafe", 15, null, false, true
        );
        assertThatThrownBy(() -> orchestrator.startScenario(protectedDeploy, "secret-token"))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.FORBIDDEN);

        ScenarioRequest netUnsupported = new ScenarioRequest(
                ChaosScenarioType.NETWORK_DISRUPTION, "kubepulse", "victim-service", null, "Test", 15, null, false, true
        );
        assertThatThrownBy(() -> orchestrator.startScenario(netUnsupported, "secret-token"))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.NOT_IMPLEMENTED);
    }

    @Test
    void executesReplicaDisruptionContainerFailureAndReadinessDisruptionWithCleanup() {
        ScenarioRecord rep = orchestrator.startScenario(
                new ScenarioRequest(ChaosScenarioType.REPLICA_DISRUPTION, "kubepulse", "victim-service", null, "Scale down test", 20, null, false, true),
                "secret-token"
        );
        assertThat(rep.status()).isEqualTo("COMPLETED");
        Deployment scaled = client.apps().deployments().inNamespace("kubepulse").withName("victim-service").get();
        assertThat(scaled.getSpec().getReplicas()).isEqualTo(2);

        ScenarioRecord cleaned = orchestrator.cancelOrCleanup(rep.scenarioId(), "secret-token", true);
        assertThat(cleaned.cleanupCompleted()).isTrue();
        Deployment restored = client.apps().deployments().inNamespace("kubepulse").withName("victim-service").get();
        assertThat(restored.getSpec().getReplicas()).isEqualTo(3);

        ScenarioRecord crash = orchestrator.startScenario(
                new ScenarioRequest(ChaosScenarioType.CONTAINER_FAILURE, "kubepulse-test", "disposable-app", null, "Crash test", 25, null, true, true),
                "secret-token"
        );
        assertThat(crash.status()).isEqualTo("RUNNING");
        List<Pod> testPods = client.pods().inNamespace("kubepulse-test").list().getItems();
        assertThat(testPods).hasSize(1);
        assertThat(testPods.get(0).getSpec().getSecurityContext().getRunAsNonRoot()).isTrue();

        ScenarioRecord cancelled = orchestrator.cancelOrCleanup(crash.scenarioId(), "secret-token", false);
        assertThat(cancelled.status()).isEqualTo("CANCELLED");
        assertThat(cancelled.cleanupCompleted()).isTrue();
        assertThat(client.pods().inNamespace("kubepulse-test").list().getItems()).isEmpty();

        ScenarioRecord ready = orchestrator.startScenario(
                new ScenarioRequest(ChaosScenarioType.AVAILABILITY_DISRUPTION, "kubepulse", "victim-service", null, "Probe test", 20, null, false, true),
                "secret-token"
        );
        Deployment patched = client.apps().deployments().inNamespace("kubepulse").withName("victim-service").get();
        assertThat(patched.getSpec().getTemplate().getSpec().getContainers().get(0)
                .getReadinessProbe().getHttpGet().getPath()).isEqualTo("/api/kubepulse-chaos-unhealthy");
        orchestrator.cancelOrCleanup(ready.scenarioId(), "secret-token", true);
        Deployment reverted = client.apps().deployments().inNamespace("kubepulse").withName("victim-service").get();
        assertThat(reverted.getSpec().getTemplate().getSpec().getContainers().get(0)
                .getReadinessProbe().getHttpGet().getPath()).isEqualTo("/actuator/health/readiness");
    }
}
