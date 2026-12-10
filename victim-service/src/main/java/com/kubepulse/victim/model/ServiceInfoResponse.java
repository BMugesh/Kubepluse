package com.kubepulse.victim.model;

import java.time.Instant;

/**
 * Response payload for {@code GET /api/info}.
 */
public record ServiceInfoResponse(
        String applicationName,
        String status,
        String hostname,
        Instant timestamp,
        String version
) {
}
