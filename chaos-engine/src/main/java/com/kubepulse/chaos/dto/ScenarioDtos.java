package com.kubepulse.chaos.dto;

import com.kubepulse.chaos.model.ChaosScenarioType;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;

import java.time.Instant;
import java.util.Map;

public final class ScenarioDtos {

    private ScenarioDtos() {
    }

    public record ScenarioRequest(
            @NotNull(message = "type is required")
            ChaosScenarioType type,
            String targetNamespace,
            String targetDeployment,
            String targetPodName,
            String reason,
            @Min(value = 5, message = "durationSeconds must be at least 5")
            @Max(value = 300, message = "durationSeconds must not exceed 300")
            Integer durationSeconds,
            @Min(value = 16, message = "memoryMb must be at least 16")
            @Max(value = 512, message = "memoryMb must not exceed 512")
            Integer memoryMb,
            boolean autoRestore,
            boolean confirmDestructive
    ) {
    }

    public record ScenarioCapability(
            ChaosScenarioType type,
            boolean supported,
            String description,
            String constraintNote
    ) {
    }

    public record ScenarioRecord(
            String scenarioId,
            ChaosScenarioType type,
            String status,
            String targetNamespace,
            String targetDeployment,
            String targetResourceName,
            String reason,
            Map<String, Object> parameters,
            String observedImpact,
            boolean succeeded,
            Instant startTime,
            Instant endTime,
            Long durationMs,
            boolean cleanupCompleted,
            String message
    ) {
    }
}
