package com.kubepulse.chaos.dto;

/**
 * Response payload for {@code GET /api/chaos/health}.
 */
public record ChaosHealthResponse(
        String status,
        boolean kubernetesConnected,
        String targetNamespace,
        String targetDeployment,
        boolean deploymentAvailable,
        Integer desiredReplicas,
        Integer readyReplicas,
        String activeExperimentId,
        String message
) {
}
