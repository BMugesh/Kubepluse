package com.kubepulse.chaos.config;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Configuration properties identifying the target Kubernetes workload.
 */
@Validated
@ConfigurationProperties(prefix = "target")
public record TargetProperties(
        @NotBlank String namespace,
        @NotBlank String deployment,
        @NotBlank String label,
        @Min(1) int desiredReplicas
) {

    /**
     * Parses the {@code key=value[,key=value]} label selector into a deterministic map.
     */
    public Map<String, String> parsedLabels() {
        Map<String, String> labels = new LinkedHashMap<>();
        for (String pair : label.split(",")) {
            String trimmed = pair.trim();
            if (trimmed.isEmpty()) {
                continue;
            }
            int eq = trimmed.indexOf('=');
            if (eq <= 0 || eq == trimmed.length() - 1) {
                throw new IllegalStateException("Invalid target.label selector entry: '" + trimmed + "'");
            }
            labels.put(trimmed.substring(0, eq).trim(), trimmed.substring(eq + 1).trim());
        }
        if (labels.isEmpty()) {
            throw new IllegalStateException("target.label must define at least one key=value pair");
        }
        return Collections.unmodifiableMap(labels);
    }
}
