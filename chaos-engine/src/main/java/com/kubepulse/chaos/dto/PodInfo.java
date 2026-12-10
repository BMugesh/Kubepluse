package com.kubepulse.chaos.dto;

/**
 * Sanitized pod representation exposed by pod discovery endpoints.
 */
public record PodInfo(
        String name,
        String namespace,
        String status,
        boolean ready,
        boolean terminating,
        boolean eligible,
        int restartCount,
        String podIP,
        String nodeName
) {
}
