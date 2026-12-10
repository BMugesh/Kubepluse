package com.kubepulse.chaos.config;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

/**
 * Safety thresholds, timing bounds, and history limits for Chaos Engine experiments.
 */
@Validated
@ConfigurationProperties(prefix = "chaos")
public record ChaosProperties(
        @Min(1) int minimumHealthyReplicas,
        @Min(1) @Max(1) int maximumDisruptions,
        @Min(5) int recoveryTimeoutSeconds,
        @Min(100) long pollingIntervalMilliseconds,
        @Min(0) long terminationGracePeriodSeconds,
        @Min(1) int maxHistorySize
) {
}
