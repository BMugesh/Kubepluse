package com.kubepulse.victim.service;

import com.kubepulse.victim.model.GreetingResponse;
import com.kubepulse.victim.model.ServiceInfoResponse;
import com.kubepulse.victim.model.ServiceStatusResponse;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.actuate.health.HealthEndpoint;
import org.springframework.boot.availability.ApplicationAvailability;
import org.springframework.boot.info.BuildProperties;
import org.springframework.stereotype.Service;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.function.Function;

/**
 * Provides runtime identity, availability, and health information for {@code victim-service}.
 */
@Service
public class SystemInfoService {

    private static final String UNKNOWN_HOST = "unknown-host";

    private final String applicationName;
    private final String applicationVersion;
    private final ObjectProvider<HealthEndpoint> healthEndpointProvider;
    private final ObjectProvider<ApplicationAvailability> availabilityProvider;
    private final Function<String, String> envLookup;
    private final HostnameSupplier localHostLookup;
    private final Clock clock;
    private final Instant startedAt;

    @Autowired
    public SystemInfoService(
            @Value("${spring.application.name:victim-service}") String applicationName,
            @Value("${app.version:1.0.0}") String configuredVersion,
            ObjectProvider<BuildProperties> buildPropertiesProvider,
            ObjectProvider<HealthEndpoint> healthEndpointProvider,
            ObjectProvider<ApplicationAvailability> availabilityProvider
    ) {
        this(
                applicationName,
                resolveVersion(buildPropertiesProvider.getIfAvailable(), configuredVersion),
                healthEndpointProvider,
                availabilityProvider,
                System::getenv,
                () -> InetAddress.getLocalHost().getHostName(),
                Clock.systemUTC()
        );
    }

    SystemInfoService(
            String applicationName,
            String applicationVersion,
            ObjectProvider<HealthEndpoint> healthEndpointProvider,
            ObjectProvider<ApplicationAvailability> availabilityProvider,
            Function<String, String> envLookup,
            HostnameSupplier localHostLookup,
            Clock clock
    ) {
        this.applicationName = applicationName;
        this.applicationVersion = applicationVersion;
        this.healthEndpointProvider = healthEndpointProvider;
        this.availabilityProvider = availabilityProvider;
        this.envLookup = envLookup;
        this.localHostLookup = localHostLookup;
        this.clock = clock;
        this.startedAt = clock.instant();
    }

    public ServiceInfoResponse getServiceInfo() {
        return new ServiceInfoResponse(
                applicationName,
                resolveHealthStatus(),
                resolveHostname(),
                clock.instant(),
                applicationVersion
        );
    }

    public GreetingResponse getGreeting() {
        return new GreetingResponse(
                "Hello from KubePulse " + applicationName + "!",
                applicationName,
                resolveHostname(),
                clock.instant()
        );
    }

    public ServiceStatusResponse getServiceStatus() {
        Instant now = clock.instant();
        ApplicationAvailability availability = availabilityProvider.getIfAvailable();
        String livenessState = availability != null ? availability.getLivenessState().name() : "CORRECT";
        String readinessState = availability != null ? availability.getReadinessState().name() : "ACCEPTING_TRAFFIC";
        long uptimeSeconds = Math.max(0L, Duration.between(startedAt, now).getSeconds());

        return new ServiceStatusResponse(
                applicationName,
                resolveHealthStatus(),
                livenessState,
                readinessState,
                resolveHostname(),
                uptimeSeconds,
                now
        );
    }

    String resolveHostname() {
        // Kubernetes and Docker populate HOSTNAME with the pod or container identifier.
        String podHostname = normalize(envLookup.apply("HOSTNAME"));
        if (podHostname != null) {
            return podHostname;
        }

        try {
            String localHost = normalize(localHostLookup.getHostName());
            if (localHost != null) {
                return localHost;
            }
        } catch (UnknownHostException ignored) {
            // Fall through to OS-specific fallback when local DNS resolution is unavailable.
        }

        String computerName = normalize(envLookup.apply("COMPUTERNAME"));
        return computerName != null ? computerName : UNKNOWN_HOST;
    }

    private String resolveHealthStatus() {
        HealthEndpoint healthEndpoint = healthEndpointProvider.getIfAvailable();
        if (healthEndpoint == null) {
            return "UP";
        }
        return healthEndpoint.health().getStatus().getCode();
    }

    private static String resolveVersion(BuildProperties buildProperties, String fallbackVersion) {
        if (buildProperties != null) {
            String version = normalize(buildProperties.getVersion());
            if (version != null) {
                return version;
            }
        }
        String fallback = normalize(fallbackVersion);
        return fallback != null ? fallback : "1.0.0";
    }

    private static String normalize(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    @FunctionalInterface
    interface HostnameSupplier {
        String getHostName() throws UnknownHostException;
    }
}
