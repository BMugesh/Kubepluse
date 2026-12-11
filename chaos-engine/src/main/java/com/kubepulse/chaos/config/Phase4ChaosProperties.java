package com.kubepulse.chaos.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;

/**
 * Configuration for Phase 4 multi-scenario chaos execution, safety boundaries,
 * operator authorization, and dashboard CORS origins.
 */
@ConfigurationProperties(prefix = "chaos.phase4")
public record Phase4ChaosProperties(
        List<String> allowedNamespaces,
        List<String> protectedDeployments,
        List<String> corsOrigins,
        String faultRunnerImage,
        int maxDurationSeconds,
        int defaultMemoryMb,
        int maxMemoryMb,
        String operatorToken,
        boolean networkChaosSupported
) {
    public Phase4ChaosProperties {
        allowedNamespaces = (allowedNamespaces == null || allowedNamespaces.isEmpty())
                ? List.of("kubepulse", "kubepulse-test")
                : allowedNamespaces;
        protectedDeployments = (protectedDeployments == null || protectedDeployments.isEmpty())
                ? List.of("chaos-engine", "telemetry-hub", "remediation-engine", "mongodb")
                : protectedDeployments;
        corsOrigins = (corsOrigins == null || corsOrigins.isEmpty())
                ? List.of("http://localhost:5173", "http://localhost:3000")
                : corsOrigins;
        faultRunnerImage = (faultRunnerImage == null || faultRunnerImage.isBlank())
                ? "telemetry-hub:1.0.0"
                : faultRunnerImage;
        maxDurationSeconds = maxDurationSeconds <= 0 ? 180 : maxDurationSeconds;
        defaultMemoryMb = defaultMemoryMb <= 0 ? 64 : defaultMemoryMb;
        maxMemoryMb = maxMemoryMb <= 0 ? 160 : maxMemoryMb;
        operatorToken = operatorToken == null ? "" : operatorToken.trim();
    }
}
