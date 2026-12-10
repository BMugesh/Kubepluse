package com.kubepulse.victim.model;

import java.time.Instant;

/**
 * Response payload for {@code GET /api/status}.
 */
public record ServiceStatusResponse(
        String applicationName,
        String status,
        String livenessState,
        String readinessState,
        String hostname,
        long uptimeSeconds,
        Instant timestamp
) {
}
