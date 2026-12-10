package com.kubepulse.chaos.controller;

import com.kubepulse.chaos.dto.ChaosHealthResponse;
import com.kubepulse.chaos.dto.ChaosResponse;
import com.kubepulse.chaos.dto.ExperimentResult;
import com.kubepulse.chaos.dto.PodDiscoveryResponse;
import com.kubepulse.chaos.dto.PodInfo;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ExperimentStatus;
import com.kubepulse.chaos.service.ChaosService;
import com.kubepulse.chaos.service.PodDiscoveryService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;
import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(ChaosController.class)
class ChaosControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private ChaosService chaosService;

    @MockitoBean
    private PodDiscoveryService podDiscoveryService;

    @Test
    void healthAndPodDiscoveryEndpointsReturnExpectedPayloads() throws Exception {
        when(chaosService.getHealth()).thenReturn(new ChaosHealthResponse(
                "UP", true, "kubepulse", "victim-service", true, 3, 3, null, "Healthy"
        ));
        when(podDiscoveryService.discoverPods()).thenReturn(new PodDiscoveryResponse(
                "kubepulse", 3, 3, 3,
                List.of(new PodInfo("victim-service-abc", "kubepulse", "Running", true, false, true, 0, "10.244.0.3", "minikube"))
        ));

        mockMvc.perform(get("/api/chaos/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"))
                .andExpect(jsonPath("$.kubernetesConnected").value(true))
                .andExpect(jsonPath("$.deploymentAvailable").value(true));

        mockMvc.perform(get("/api/chaos/pods"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.namespace").value("kubepulse"))
                .andExpect(jsonPath("$.totalPods").value(3))
                .andExpect(jsonPath("$.pods[0].name").value("victim-service-abc"));
    }

    @Test
    void killPodReturnsAcceptedAndValidationRejectsInvalidTimeout() throws Exception {
        when(chaosService.triggerKillPod(any())).thenReturn(new ChaosResponse(
                "exp-123",
                ExperimentStatus.TERMINATING,
                "kubepulse",
                "victim-service",
                "victim-service-abc",
                Instant.parse("2026-12-10T04:00:00Z"),
                "Controlled pod termination initiated"
        ));

        mockMvc.perform(post("/api/chaos/kill-pod")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"Verify recovery\",\"timeoutSeconds\":60}"))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.experimentId").value("exp-123"))
                .andExpect(jsonPath("$.status").value("TERMINATING"))
                .andExpect(jsonPath("$.terminatedPod").value("victim-service-abc"));

        mockMvc.perform(post("/api/chaos/kill-pod")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"Too short\",\"timeoutSeconds\":1}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400));
    }

    @Test
    void experimentStatusHistoryAndCancelEndpointsWork() throws Exception {
        ExperimentResult result = new ExperimentResult(
                "exp-123", ExperimentStatus.RECOVERED, "kubepulse", "victim-service",
                "victim-a", "victim-b", "Verify", Instant.now(), Instant.now(), 27000L, true, "Recovered", List.of()
        );
        when(chaosService.getExperiment("exp-123")).thenReturn(result);
        when(chaosService.getExperimentHistory()).thenReturn(List.of(result));
        when(chaosService.cancelExperiment("exp-123"))
                .thenThrow(new ChaosException(HttpStatus.CONFLICT, "exp-123", "Already executed"));

        mockMvc.perform(get("/api/chaos/experiments/exp-123"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("RECOVERED"))
                .andExpect(jsonPath("$.recoveryTimeMs").value(27000));

        mockMvc.perform(get("/api/chaos/experiments"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].experimentId").value("exp-123"));

        mockMvc.perform(post("/api/chaos/experiments/exp-123/cancel"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.experimentId").value("exp-123"));
    }
}
