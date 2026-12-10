package com.kubepulse.chaos.dto;

import com.kubepulse.chaos.model.ExperimentStatus;

import java.time.Instant;

/**
 * Response payload returned immediately when a chaos experiment is initiated.
 */
public record ChaosResponse(
        String experimentId,
        ExperimentStatus status,
        String targetNamespace,
        String targetDeployment,
        String terminatedPod,
        Instant startTime,
        String message
) {
}
