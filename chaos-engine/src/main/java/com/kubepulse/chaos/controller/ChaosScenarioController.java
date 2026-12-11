package com.kubepulse.chaos.controller;

import com.kubepulse.chaos.dto.ScenarioDtos.ScenarioCapability;
import com.kubepulse.chaos.dto.ScenarioDtos.ScenarioRecord;
import com.kubepulse.chaos.dto.ScenarioDtos.ScenarioRequest;
import com.kubepulse.chaos.service.ScenarioOrchestratorService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequestMapping("/api/chaos/scenarios")
public class ChaosScenarioController {

    private final ScenarioOrchestratorService orchestratorService;

    public ChaosScenarioController(ScenarioOrchestratorService orchestratorService) {
        this.orchestratorService = orchestratorService;
    }

    @GetMapping("/capabilities")
    public ResponseEntity<List<ScenarioCapability>> getCapabilities() {
        return ResponseEntity.ok(orchestratorService.getCapabilities());
    }

    @PostMapping
    public ResponseEntity<ScenarioRecord> startScenario(
            @Valid @RequestBody ScenarioRequest request,
            @RequestHeader(value = "X-KubePulse-Token", required = false) String operatorToken
    ) {
        ScenarioRecord created = orchestratorService.startScenario(request, operatorToken);
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(created);
    }

    @GetMapping
    public ResponseEntity<List<ScenarioRecord>> listScenarios() {
        return ResponseEntity.ok(orchestratorService.listScenarios());
    }

    @GetMapping("/{scenarioId}")
    public ResponseEntity<ScenarioRecord> getScenario(@PathVariable String scenarioId) {
        return ResponseEntity.ok(orchestratorService.getScenario(scenarioId));
    }

    @PostMapping("/{scenarioId}/cancel")
    public ResponseEntity<ScenarioRecord> cancelScenario(
            @PathVariable String scenarioId,
            @RequestHeader(value = "X-KubePulse-Token", required = false) String operatorToken
    ) {
        return ResponseEntity.ok(orchestratorService.cancelOrCleanup(scenarioId, operatorToken, false));
    }

    @PostMapping("/{scenarioId}/cleanup")
    public ResponseEntity<ScenarioRecord> cleanupScenario(
            @PathVariable String scenarioId,
            @RequestHeader(value = "X-KubePulse-Token", required = false) String operatorToken
    ) {
        return ResponseEntity.ok(orchestratorService.cancelOrCleanup(scenarioId, operatorToken, true));
    }
}
