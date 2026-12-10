package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.dto.ChaosRequest;
import com.kubepulse.chaos.dto.ChaosResponse;
import com.kubepulse.chaos.dto.ExperimentResult;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ChaosExperiment;
import com.kubepulse.chaos.model.ExperimentStatus;
import io.fabric8.kubernetes.api.model.Pod;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;

import java.time.Instant;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static com.kubepulse.chaos.support.TestKubernetesFixtures.readyPod;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class ChaosServiceTest {

    @Mock
    private PodDiscoveryService podDiscoveryService;

    @Mock
    private SafetyPolicyService safetyPolicyService;

    @Mock
    private PodTerminationService podTerminationService;

    @Mock
    private RecoveryMonitorService recoveryMonitorService;

    private ExecutorService executor;
    private ChaosService chaosService;

    @BeforeEach
    void setUp() {
        executor = Executors.newSingleThreadExecutor();
        TargetProperties targetProperties = new TargetProperties("kubepulse", "victim-service", "app=victim-service", 3);
        ChaosProperties chaosProperties = new ChaosProperties(2, 1, 60, 200, 30, 50);
        chaosService = new ChaosService(
                podDiscoveryService,
                safetyPolicyService,
                podTerminationService,
                recoveryMonitorService,
                targetProperties,
                chaosProperties,
                executor,
                false
        );
    }

    @AfterEach
    void tearDown() {
        executor.shutdownNow();
    }

    @Test
    void rejectsOverlappingExperimentWhileOneIsActiveAndAllowsNextAfterRecovery() throws Exception {
        List<Pod> pods = List.of(readyPod("victim-1"), readyPod("victim-2"), readyPod("victim-3"));
        when(safetyPolicyService.validateExperimentSafety(anyString(), anyBoolean())).thenReturn(pods);
        when(safetyPolicyService.selectTargetPod(anyString(), any())).thenReturn(pods.get(0));
        when(podDiscoveryService.findTargetPodsRaw()).thenReturn(pods);

        when(podTerminationService.terminatePod(anyString(), any(ChaosExperiment.class))).thenAnswer(inv -> {
            ChaosExperiment exp = inv.getArgument(1);
            exp.markDeletionInitiated(Instant.now(), System.nanoTime());
            exp.transitionTo(ExperimentStatus.TERMINATING, Instant.now(), "Terminating victim-1");
            return Instant.now();
        });

        CountDownLatch monitorStarted = new CountDownLatch(1);
        CountDownLatch allowMonitorFinish = new CountDownLatch(1);
        doAnswer(inv -> {
            monitorStarted.countDown();
            allowMonitorFinish.await(5, TimeUnit.SECONDS);
            ChaosExperiment exp = inv.getArgument(0);
            exp.complete(ExperimentStatus.RECOVERED, true, 1200L, Instant.now(), "Recovered");
            return null;
        }).when(recoveryMonitorService).monitorRecovery(any(ChaosExperiment.class), any());

        ChaosResponse first = chaosService.triggerKillPod(new ChaosRequest("Overlap test", 60));
        assertThat(first.status()).isEqualTo(ExperimentStatus.TERMINATING);
        assertThat(monitorStarted.await(5, TimeUnit.SECONDS)).isTrue();

        assertThatThrownBy(() -> chaosService.triggerKillPod(new ChaosRequest("Second", 60)))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.CONFLICT);

        // Cancellation after deletion is rejected rather than falsely claiming reversal
        assertThatThrownBy(() -> chaosService.cancelExperiment(first.experimentId()))
                .isInstanceOf(ChaosException.class)
                .extracting(ex -> ((ChaosException) ex).getStatus())
                .isEqualTo(HttpStatus.CONFLICT);

        allowMonitorFinish.countDown();
        Thread.sleep(150);

        ExperimentResult completed = chaosService.getExperiment(first.experimentId());
        assertThat(completed.status()).isEqualTo(ExperimentStatus.RECOVERED);
        assertThat(chaosService.getExperimentHistory()).hasSize(1);
    }

    @Test
    void cancelBeforeDeletionPreventsPodTermination() {
        List<Pod> pods = List.of(readyPod("victim-1"), readyPod("victim-2"), readyPod("victim-3"));
        when(safetyPolicyService.validateExperimentSafety(anyString(), anyBoolean())).thenReturn(pods);
        when(safetyPolicyService.selectTargetPod(anyString(), any())).thenReturn(pods.get(0));
        when(podDiscoveryService.findTargetPodsRaw()).thenReturn(pods);

        AtomicReference<String> capturedId = new AtomicReference<>();
        assertThatThrownBy(() -> chaosService.triggerKillPod(new ChaosRequest("Cancel test", 60), () -> {
            List<ExperimentResult> history = chaosService.getExperimentHistory();
            String id = history.getFirst().experimentId();
            capturedId.set(id);
            ExperimentResult cancelled = chaosService.cancelExperiment(id);
            assertThat(cancelled.status()).isEqualTo(ExperimentStatus.CANCELLED);
        })).isInstanceOf(ChaosException.class)
                .hasMessageContaining("cancelled");

        verify(podTerminationService, never()).terminatePod(anyString(), any());
        assertThat(chaosService.getExperiment(capturedId.get()).status()).isEqualTo(ExperimentStatus.CANCELLED);
    }
}
