package com.kubepulse.chaos.dto;

import java.time.Instant;

/**
 * Standardized JSON error payload returned by {@link com.kubepulse.chaos.exception.GlobalExceptionHandler}.
 */
public record ErrorResponse(
        Instant timestamp,
        int status,
        String error,
        String message,
        String path,
        String experimentId
) {
}
