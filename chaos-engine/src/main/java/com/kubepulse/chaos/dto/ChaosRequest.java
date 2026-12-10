package com.kubepulse.chaos.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;

/**
 * Request payload for {@code POST /api/chaos/kill-pod}.
 */
public record ChaosRequest(
        String reason,
        @Min(value = 5, message = "timeoutSeconds must be at least 5 seconds")
        @Max(value = 300, message = "timeoutSeconds must not exceed 300 seconds")
        Integer timeoutSeconds
) {
}
