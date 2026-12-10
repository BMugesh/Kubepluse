package com.kubepulse.chaos;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.dto.ChaosHealthResponse;
import com.kubepulse.chaos.dto.ChaosRequest;
import com.kubepulse.chaos.dto.ChaosResponse;
import com.kubepulse.chaos.dto.PodDiscoveryResponse;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ExperimentStatus;
import com.kubepulse.chaos.service.ChaosService;
import com.kubepulse.chaos.service.PodDiscoveryService;
import com.kubepulse.chaos.service.PodTerminationService;
import com.kubepulse.chaos.service.RecoveryMonitorService;
import com.kubepulse.chaos.service.SafetyPolicyService;
import com.kubepulse.chaos.support.TestKubernetesFixtures;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.server.mock.EnableKubernetesMockClient;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@EnableKubernetesMockClient(crud = true)
class KubernetesIntegrationTest {

    KubernetesClient client;

    private ExecutorService monitorExecutor;
    private PodDiscoveryService discoveryService;
    private ChaosService chaosService;

    @BeforeEach
    void setUp() {
        monitorExecutor = Executors.newSingleThreadExecutor();
        TargetProperties targetProps = new TargetProperties("kubepulse", "victim-service", "app=victim-service", 3);
        ChaosProperties chaosProps = new ChaosProperties(2, 1, 10, 100, 30, 20);
        discoveryService = new PodDiscoveryService(client, targetProps, chaosProps);
        SafetyPolicyService safetyPolicy = new SafetyPolicyService(discoveryService, targetProps, chaosProps);
        PodTerminationService terminationService = new PodTerminationService(client, safetyPolicy, targetProps, chaosProps);
        RecoveryMonitorService recoveryMonitor = new RecoveryMonitorService(discoveryService, safetyPolicy, targetProps, chaosProps);
        chaosService = new ChaosService(
                discoveryService,
                safetyPolicy,
                terminationService,
                recoveryMonitor,
                targetProps,
                chaosProps
        );
    }

    @AfterEach
    void tearDown() {
        if (chaosService != null) {
            chaosService.shutdownExecutor();
        }
        if (monitorExecutor != null) {
            monitorExecutor.shutdownNow();
        }
    }

    @Test
    void listsPodsReadsDeploymentAndDeletesEligiblePodViaMockServer() {
        client.apps().deployments().inNamespace("kubepulse").resource(TestKubernetesFixtures.deployment(3, 3, 3, false)).create();
        client.pods().inNamespace("kubepulse").resource(TestKubernetesFixtures.readyPod("victim-1")).create();
        client.pods().inNamespace("kubepulse").resource(TestKubernetesFixtures.readyPod("victim-2")).create();
        client.pods().inNamespace("kubepulse").resource(TestKubernetesFixtures.readyPod("victim-3")).create();

        ChaosHealthResponse health = chaosService.getHealth();
        assertThat(health.kubernetesConnected()).isTrue();
        assertThat(health.deploymentAvailable()).isTrue();

        PodDiscoveryResponse discovered = discoveryService.discoverPods();
        assertThat(discovered.totalPods()).isEqualTo(3);

        ChaosResponse response = chaosService.triggerKillPod(new ChaosRequest("Mock integration kill", 10));
        assertThat(response.status()).isEqualTo(ExperimentStatus.TERMINATING);
        assertThat(response.terminatedPod()).isIn("victim-1", "victim-2", "victim-3");

        // Verify the deleted pod was actually removed from the mock Kubernetes API server
        assertThat(client.pods().inNamespace("kubepulse").list().getItems()).hasSize(2);
    }

    @Test
    void rejectsWhenDeploymentMissingOrReplicasInsufficient() {
        assertThatThrownBy(() -> chaosService.triggerKillPod(new ChaosRequest("Missing dep", 10)))
                .isInstanceOf(ChaosException.class)
                .hasMessageContaining("was not found");

        client.apps().deployments().inNamespace("kubepulse").resource(TestKubernetesFixtures.deployment(3, 1, 1, false)).create();
        client.pods().inNamespace("kubepulse").resource(TestKubernetesFixtures.readyPod("victim-1")).create();

        assertThatThrownBy(() -> chaosService.triggerKillPod(new ChaosRequest("Low replicas", 10)))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.CONFLICT);
    }
}
