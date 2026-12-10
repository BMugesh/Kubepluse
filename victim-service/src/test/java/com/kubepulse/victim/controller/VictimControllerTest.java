package com.kubepulse.victim.controller;

import com.kubepulse.victim.model.GreetingResponse;
import com.kubepulse.victim.model.ServiceInfoResponse;
import com.kubepulse.victim.model.ServiceStatusResponse;
import com.kubepulse.victim.service.SystemInfoService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;

import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(VictimController.class)
class VictimControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private SystemInfoService systemInfoService;

    @Test
    void getInfoShouldReturnApplicationMetadata() throws Exception {
        Instant fixedTime = Instant.parse("2026-12-09T04:15:00Z");
        when(systemInfoService.getServiceInfo()).thenReturn(
                new ServiceInfoResponse("victim-service", "UP", "victim-service-pod-1", fixedTime, "1.0.0")
        );

        mockMvc.perform(get("/api/info"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.applicationName").value("victim-service"))
                .andExpect(jsonPath("$.status").value("UP"))
                .andExpect(jsonPath("$.hostname").value("victim-service-pod-1"))
                .andExpect(jsonPath("$.timestamp").value("2026-12-09T04:15:00Z"))
                .andExpect(jsonPath("$.version").value("1.0.0"));
    }

    @Test
    void getHelloShouldReturnGreeting() throws Exception {
        Instant fixedTime = Instant.parse("2026-12-09T04:15:00Z");
        when(systemInfoService.getGreeting()).thenReturn(
                new GreetingResponse("Hello from KubePulse victim-service!", "victim-service", "victim-service-pod-1", fixedTime)
        );

        mockMvc.perform(get("/api/hello"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.message").value("Hello from KubePulse victim-service!"))
                .andExpect(jsonPath("$.applicationName").value("victim-service"))
                .andExpect(jsonPath("$.hostname").value("victim-service-pod-1"));
    }

    @Test
    void getStatusShouldReturnOkWhenHealthy() throws Exception {
        Instant fixedTime = Instant.parse("2026-12-09T04:15:00Z");
        when(systemInfoService.getServiceStatus()).thenReturn(
                new ServiceStatusResponse(
                        "victim-service",
                        "UP",
                        "CORRECT",
                        "ACCEPTING_TRAFFIC",
                        "victim-service-pod-1",
                        15L,
                        fixedTime
                )
        );

        mockMvc.perform(get("/api/status"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"))
                .andExpect(jsonPath("$.livenessState").value("CORRECT"))
                .andExpect(jsonPath("$.readinessState").value("ACCEPTING_TRAFFIC"))
                .andExpect(jsonPath("$.uptimeSeconds").value(15));
    }

    @Test
    void getStatusShouldReturnServiceUnavailableWhenDown() throws Exception {
        Instant fixedTime = Instant.parse("2026-12-09T04:15:00Z");
        when(systemInfoService.getServiceStatus()).thenReturn(
                new ServiceStatusResponse(
                        "victim-service",
                        "DOWN",
                        "BROKEN",
                        "REFUSING_TRAFFIC",
                        "victim-service-pod-1",
                        15L,
                        fixedTime
                )
        );

        mockMvc.perform(get("/api/status"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.status").value("DOWN"));
    }
}
