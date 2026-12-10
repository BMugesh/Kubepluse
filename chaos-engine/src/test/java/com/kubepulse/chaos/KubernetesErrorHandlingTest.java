package com.kubepulse.chaos;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.dto.ChaosHealthResponse;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.service.ChaosService;
import com.kubepulse.chaos.service.PodDiscoveryService;
import com.kubepulse.chaos.service.PodTerminationService;
import com.kubepulse.chaos.service.RecoveryMonitorService;
import com.kubepulse.chaos.service.SafetyPolicyService;
import io.fabric8.kubernetes.client.ConfigBuilder;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.KubernetesClientBuilder;
import io.fabric8.kubernetes.client.server.mock.EnableKubernetesMockClient;
import io.fabric8.kubernetes.client.server.mock.KubernetesMockServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@EnableKubernetesMockClient
class KubernetesErrorHandlingTest {

    KubernetesMockServer server;
    KubernetesClient client;

    private KubernetesClient noRetryClient;
    private PodDiscoveryService discoveryService;
    private ChaosService chaosService;

    @BeforeEach
    void setUp() {
        noRetryClient = new KubernetesClientBuilder()
                .withConfig(new ConfigBuilder(client.getConfiguration())
                        .withRequestRetryBackoffLimit(0)
                        .build())
                .build();
        TargetProperties targetProps = new TargetProperties("kubepulse", "victim-service", "app=victim-service", 3);
        ChaosProperties chaosProps = new ChaosProperties(2, 1, 10, 100, 30, 20);
        discoveryService = new PodDiscoveryService(noRetryClient, targetProps, chaosProps);
        SafetyPolicyService safetyPolicy = new SafetyPolicyService(discoveryService, targetProps, chaosProps);
        PodTerminationService terminationService = new PodTerminationService(noRetryClient, safetyPolicy, targetProps, chaosProps);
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
        if (noRetryClient != null) {
            noRetryClient.close();
        }
    }

    @Test
    void translatesKubernetesApiErrorsCleanly() {
        server.expect().get().withPath("/apis/apps/v1/namespaces/kubepulse/deployments/victim-service")
                .andReturn(500, "internal server error")
                .always();

        ChaosHealthResponse health = chaosService.getHealth();
        assertThat(health.kubernetesConnected()).isFalse();
        assertThat(health.status()).isEqualTo("DEGRADED");

        assertThatThrownBy(() -> discoveryService.getTargetDeployment())
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
    }
}
