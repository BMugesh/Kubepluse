package com.kubepulse.chaos.controller;

import com.kubepulse.chaos.dto.ChaosHealthResponse;
import com.kubepulse.chaos.dto.ChaosRequest;
import com.kubepulse.chaos.dto.ChaosResponse;
import com.kubepulse.chaos.dto.ExperimentResult;
import com.kubepulse.chaos.dto.PodDiscoveryResponse;
import com.kubepulse.chaos.service.ChaosService;
import com.kubepulse.chaos.service.PodDiscoveryService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * REST controller exposing health, pod discovery, chaos injection, and experiment lifecycle APIs.
 */
@RestController
@RequestMapping("/api/chaos")
public class ChaosController {

    private final ChaosService chaosService;
    private final PodDiscoveryService podDiscoveryService;

    public ChaosController(ChaosService chaosService, PodDiscoveryService podDiscoveryService) {
        this.chaosService = chaosService;
        this.podDiscoveryService = podDiscoveryService;
    }

    @GetMapping("/health")
    public ResponseEntity<ChaosHealthResponse> getHealth() {
        return ResponseEntity.ok(chaosService.getHealth());
    }

    @GetMapping("/pods")
    public ResponseEntity<PodDiscoveryResponse> discoverPods() {
        return ResponseEntity.ok(podDiscoveryService.discoverPods());
    }

    @PostMapping("/kill-pod")
    public ResponseEntity<ChaosResponse> triggerKillPod(@Valid @RequestBody(required = false) ChaosRequest request) {
        ChaosResponse response = chaosService.triggerKillPod(request);
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(response);
    }

    @GetMapping("/experiments/{experimentId}")
    public ResponseEntity<ExperimentResult> getExperiment(@PathVariable String experimentId) {
        return ResponseEntity.ok(chaosService.getExperiment(experimentId));
    }

    @GetMapping("/experiments")
    public ResponseEntity<List<ExperimentResult>> getExperimentHistory() {
        return ResponseEntity.ok(chaosService.getExperimentHistory());
    }

    @PostMapping("/experiments/{experimentId}/cancel")
    public ResponseEntity<ExperimentResult> cancelExperiment(@PathVariable String experimentId) {
        return ResponseEntity.ok(chaosService.cancelExperiment(experimentId));
    }
}
