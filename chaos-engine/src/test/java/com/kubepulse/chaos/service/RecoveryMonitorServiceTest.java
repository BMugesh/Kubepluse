package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.model.ChaosExperiment;
import com.kubepulse.chaos.model.ExperimentStatus;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.apps.Deployment;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;

import static com.kubepulse.chaos.support.TestKubernetesFixtures.deployment;
import static com.kubepulse.chaos.support.TestKubernetesFixtures.readyPod;
import static com.kubepulse.chaos.support.TestKubernetesFixtures.terminatingPod;
import static com.kubepulse.chaos.support.TestKubernetesFixtures.unreadyPod;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class RecoveryMonitorServiceTest {

    @Mock
    private PodDiscoveryService podDiscoveryService;

    @Mock
    private SafetyPolicyService safetyPolicyService;

    private RecoveryMonitorService recoveryMonitorService;

    @BeforeEach
    void setUp() {
        TargetProperties targetProperties = new TargetProperties("kubepulse", "victim-service", "app=victim-service", 3);
        ChaosProperties chaosProperties = new ChaosProperties(2, 1, 5, 100, 30, 50);
        recoveryMonitorService = new RecoveryMonitorService(podDiscoveryService, safetyPolicyService, targetProperties, chaosProperties);
        when(safetyPolicyService.belongsToTargetWorkload(any(Pod.class))).thenReturn(true);
    }

    @Test
    void marksRecoveredOnlyAfterReplacementIsReadyAndDesiredReplicasRestored() {
        Pod pod1 = readyPod("victim-1");
        Pod pod2 = readyPod("victim-2");
        Pod pod3 = readyPod("victim-3");
        Pod replacementPending = unreadyPod("victim-4", "Pending");
        Pod replacementReady = readyPod("victim-4");

        Set<String> baselineUids = Set.of(
                pod1.getMetadata().getUid(),
                pod2.getMetadata().getUid(),
                pod3.getMetadata().getUid()
        );

        ChaosExperiment experiment = new ChaosExperiment("exp-rec", "test", "kubepulse", "victim-service", 10, Instant.now());
        experiment.markTargetSelected("victim-2", pod2.getMetadata().getUid());
        experiment.markDeletionInitiated(Instant.now(), System.nanoTime() - 25_000_000L);

        when(podDiscoveryService.findTargetPodsRaw())
                .thenReturn(List.of(pod1, terminatingPod("victim-2"), pod3))
                .thenReturn(List.of(pod1, pod3, replacementPending))
                .thenReturn(List.of(pod1, pod3, replacementReady));

        Deployment degradedDep = deployment(3, 2, 2, false);
        Deployment healthyDep = deployment(3, 3, 3, false);
        when(podDiscoveryService.getTargetDeployment())
                .thenReturn(Optional.of(degradedDep))
                .thenReturn(Optional.of(degradedDep))
                .thenReturn(Optional.of(healthyDep));

        recoveryMonitorService.monitorRecovery(experiment, baselineUids);

        var result = experiment.toExperimentResult();
        assertThat(result.status()).isEqualTo(ExperimentStatus.RECOVERED);
        assertThat(result.recoverySuccessful()).isTrue();
        assertThat(result.replacementPod()).isEqualTo("victim-4");
        assertThat(result.recoveryTimeMs()).isPositive();
        assertThat(result.transitions())
                .extracting(ChaosExperiment.StatusTransition::status)
                .contains(ExperimentStatus.WAITING_FOR_REPLACEMENT, ExperimentStatus.RECOVERING, ExperimentStatus.RECOVERED);
    }

    @Test
    void marksTimedOutWhenReplacementDoesNotBecomeReadyInTime() {
        Pod pod1 = readyPod("victim-1");
        Pod pod2 = readyPod("victim-2");
        Pod pod3 = readyPod("victim-3");
        Pod replacementUnready = unreadyPod("victim-4", "Running");

        Set<String> baselineUids = Set.of(
                pod1.getMetadata().getUid(),
                pod2.getMetadata().getUid(),
                pod3.getMetadata().getUid()
        );

        ChaosExperiment experiment = new ChaosExperiment("exp-timeout", "test", "kubepulse", "victim-service", 1, Instant.now());
        experiment.markTargetSelected("victim-2", pod2.getMetadata().getUid());
        experiment.markDeletionInitiated(Instant.now(), System.nanoTime());

        when(podDiscoveryService.findTargetPodsRaw()).thenReturn(List.of(pod1, pod3, replacementUnready));
        when(podDiscoveryService.getTargetDeployment()).thenReturn(Optional.of(deployment(3, 2, 2, false)));

        recoveryMonitorService.monitorRecovery(experiment, baselineUids);

        var result = experiment.toExperimentResult();
        assertThat(result.status()).isEqualTo(ExperimentStatus.TIMED_OUT);
        assertThat(result.recoverySuccessful()).isFalse();
        assertThat(result.replacementPod()).isEqualTo("victim-4");
    }
}
