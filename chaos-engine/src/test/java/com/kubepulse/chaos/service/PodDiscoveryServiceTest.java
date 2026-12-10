package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.dto.PodDiscoveryResponse;
import com.kubepulse.chaos.dto.PodInfo;
import com.kubepulse.chaos.support.TestKubernetesFixtures;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.server.mock.EnableKubernetesMockClient;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

@EnableKubernetesMockClient(crud = true)
class PodDiscoveryServiceTest {

    KubernetesClient client;

    private PodDiscoveryService service;

    @BeforeEach
    void setUp() {
        TargetProperties targetProperties = new TargetProperties("kubepulse", "victim-service", "app=victim-service", 3);
        ChaosProperties chaosProperties = new ChaosProperties(2, 1, 60, 1000, 30, 50);
        service = new PodDiscoveryService(client, targetProperties, chaosProperties);
    }

    @Test
    void discoverPodsFiltersTargetLabelsAndIdentifiesReadyAndUnreadyPods() {
        client.pods().inNamespace("kubepulse").resource(TestKubernetesFixtures.readyPod("victim-1", "kubepulse", Map.of("app", "victim-service"), 2)).create();
        client.pods().inNamespace("kubepulse").resource(TestKubernetesFixtures.unreadyPod("victim-2", "Running")).create();
        client.pods().inNamespace("kubepulse").resource(TestKubernetesFixtures.unreadyPod("victim-3", "Pending")).create();
        client.pods().inNamespace("kubepulse").resource(TestKubernetesFixtures.readyPod("unrelated-pod", "kubepulse", Map.of("app", "other"), 0)).create();

        PodDiscoveryResponse response = service.discoverPods();

        assertThat(response.namespace()).isEqualTo("kubepulse");
        assertThat(response.totalPods()).isEqualTo(3);
        assertThat(response.readyPods()).isEqualTo(1);
        assertThat(response.eligiblePods()).isEqualTo(1);

        PodInfo healthy = response.pods().stream().filter(p -> p.name().equals("victim-1")).findFirst().orElseThrow();
        assertThat(healthy.ready()).isTrue();
        assertThat(healthy.eligible()).isTrue();
        assertThat(healthy.restartCount()).isEqualTo(2);

        PodInfo unready = response.pods().stream().filter(p -> p.name().equals("victim-2")).findFirst().orElseThrow();
        assertThat(unready.ready()).isFalse();
        assertThat(unready.eligible()).isFalse();

        PodInfo pending = response.pods().stream().filter(p -> p.name().equals("victim-3")).findFirst().orElseThrow();
        assertThat(pending.status()).isEqualTo("Pending");
        assertThat(pending.eligible()).isFalse();
    }

    @Test
    void identifiesTerminatingPodsViaDeletionTimestamp() {
        Pod terminating = TestKubernetesFixtures.terminatingPod("victim-term");
        PodInfo info = service.toPodInfo(terminating);

        assertThat(info.terminating()).isTrue();
        assertThat(info.ready()).isFalse();
        assertThat(info.eligible()).isFalse();
    }
}
