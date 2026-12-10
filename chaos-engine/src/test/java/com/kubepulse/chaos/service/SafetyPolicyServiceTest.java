package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ChaosExperiment;
import com.kubepulse.chaos.support.TestKubernetesFixtures;
import io.fabric8.kubernetes.api.model.Pod;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class SafetyPolicyServiceTest {

    @Mock
    private PodDiscoveryService podDiscoveryService;

    private SafetyPolicyService safetyPolicyService;

    @BeforeEach
    void setUp() {
        TargetProperties targetProperties = new TargetProperties("kubepulse", "victim-service", "app=victim-service", 3);
        ChaosProperties chaosProperties = new ChaosProperties(2, 1, 60, 1000, 30, 50);
        safetyPolicyService = new SafetyPolicyService(podDiscoveryService, targetProperties, chaosProperties);
    }

    @Test
    void validateExperimentSafetyPassesWhenDeploymentAndMinimumReplicasAreHealthy() {
        when(podDiscoveryService.getTargetDeployment())
                .thenReturn(Optional.of(TestKubernetesFixtures.deployment(3, 3, 3, false)));
        when(podDiscoveryService.findTargetPodsRaw()).thenReturn(List.of(
                TestKubernetesFixtures.readyPod("victim-1"),
                TestKubernetesFixtures.readyPod("victim-2"),
                TestKubernetesFixtures.readyPod("victim-3")
        ));

        List<Pod> eligible = safetyPolicyService.validateExperimentSafety("exp-1", false);

        assertThat(eligible).hasSize(3);
        Pod selected = safetyPolicyService.selectTargetPod("exp-1", eligible);
        assertThat(selected.getMetadata().getName()).startsWith("victim-");
    }

    @Test
    void rejectsOverlappingExperiments() {
        assertThatThrownBy(() -> safetyPolicyService.validateExperimentSafety("exp-2", true))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.CONFLICT);
    }

    @Test
    void rejectsWhenDeploymentIsMissingOrPaused() {
        when(podDiscoveryService.getTargetDeployment()).thenReturn(Optional.empty());
        assertThatThrownBy(() -> safetyPolicyService.validateExperimentSafety("exp-missing", false))
                .isInstanceOf(ChaosException.class)
                .hasMessageContaining("was not found");

        when(podDiscoveryService.getTargetDeployment())
                .thenReturn(Optional.of(TestKubernetesFixtures.deployment(3, 3, 3, true)));
        assertThatThrownBy(() -> safetyPolicyService.validateExperimentSafety("exp-paused", false))
                .isInstanceOf(ChaosException.class)
                .hasMessageContaining("paused");
    }

    @Test
    void enforcesMinimumHealthyReplicasAndExcludesTerminatingPods() {
        when(podDiscoveryService.getTargetDeployment())
                .thenReturn(Optional.of(TestKubernetesFixtures.deployment(3, 2, 2, false)));
        when(podDiscoveryService.findTargetPodsRaw()).thenReturn(List.of(
                TestKubernetesFixtures.readyPod("victim-1"),
                TestKubernetesFixtures.terminatingPod("victim-2"),
                TestKubernetesFixtures.unreadyPod("victim-3", "Running")
        ));

        assertThatThrownBy(() -> safetyPolicyService.validateExperimentSafety("exp-min", false))
                .isInstanceOf(ChaosException.class)
                .hasMessageContaining("below minimum required threshold of 2");
    }

    @Test
    void validatePodBeforeTerminationRejectsTerminatingWrongLabelOrCancelledExperiment() {
        when(podDiscoveryService.getTargetDeployment())
                .thenReturn(Optional.of(TestKubernetesFixtures.deployment(3, 3, 3, false)));
        when(podDiscoveryService.findPodByName("victim-term"))
                .thenReturn(Optional.of(TestKubernetesFixtures.terminatingPod("victim-term")));
        when(podDiscoveryService.findPodByName("other-pod"))
                .thenReturn(Optional.of(TestKubernetesFixtures.readyPod("other-pod", "kubepulse", Map.of("app", "other"), 0)));

        ChaosExperiment active = new ChaosExperiment("exp-ok", "test", "kubepulse", "victim-service", 60, Instant.now());
        assertThatThrownBy(() -> safetyPolicyService.validatePodBeforeTermination("victim-term", active))
                .isInstanceOf(ChaosException.class)
                .hasMessageContaining("already terminating");

        assertThatThrownBy(() -> safetyPolicyService.validatePodBeforeTermination("other-pod", active))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.FORBIDDEN);

        active.cancelBeforeDeletion(Instant.now());
        assertThatThrownBy(() -> safetyPolicyService.validatePodBeforeTermination("victim-1", active))
                .isInstanceOf(ChaosException.class)
                .hasMessageContaining("cancelled");
    }
}
