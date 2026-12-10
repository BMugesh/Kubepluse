package com.kubepulse.chaos.dto;

import java.util.List;

/**
 * Response payload for {@code GET /api/chaos/pods}.
 */
public record PodDiscoveryResponse(
        String namespace,
        int totalPods,
        int readyPods,
        int eligiblePods,
        List<PodInfo> pods
) {
}
