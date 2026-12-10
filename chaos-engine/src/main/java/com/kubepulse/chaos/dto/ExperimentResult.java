package com.kubepulse.chaos.dto;

import com.kubepulse.chaos.model.ChaosExperiment.StatusTransition;
import com.kubepulse.chaos.model.ExperimentStatus;

import java.time.Instant;
import java.util.List;

/**
 * Full status and recovery measurement record for a chaos experiment.
 */
public record ExperimentResult(
        String experimentId,
        ExperimentStatus status,
        String targetNamespace,
        String targetDeployment,
        String terminatedPod,
        String replacementPod,
        String reason,
        Instant startTime,
        Instant endTime,
        Long recoveryTimeMs,
        boolean recoverySuccessful,
        String message,
        List<StatusTransition> transitions
) {
}
