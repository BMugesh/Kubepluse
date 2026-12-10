package com.kubepulse.victim.model;

import java.time.Instant;

/**
 * Response payload for {@code GET /api/hello}.
 */
public record GreetingResponse(
        String message,
        String applicationName,
        String hostname,
        Instant timestamp
) {
}
