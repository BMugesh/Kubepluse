package com.kubepulse.victim.service;

import com.kubepulse.victim.model.GreetingResponse;
import com.kubepulse.victim.model.ServiceInfoResponse;
import com.kubepulse.victim.model.ServiceStatusResponse;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.actuate.health.Health;
import org.springframework.boot.actuate.health.HealthComponent;
import org.springframework.boot.actuate.health.HealthEndpoint;
import org.springframework.boot.availability.ApplicationAvailability;
import org.springframework.boot.availability.LivenessState;
import org.springframework.boot.availability.ReadinessState;

import java.net.UnknownHostException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SystemInfoServiceTest {

    @Test
    void shouldPreferPodHostnameEnvironmentVariable() {
        SystemInfoService service = createService(
                Map.of("HOSTNAME", "victim-service-7d9c8b6f4-x8k2m", "COMPUTERNAME", "win-dev"),
                () -> "local-machine",
                Clock.fixed(Instant.parse("2026-12-09T04:15:00Z"), ZoneOffset.UTC),
                null,
                null
        );

        ServiceInfoResponse info = service.getServiceInfo();

        assertThat(info.applicationName()).isEqualTo("victim-service");
        assertThat(info.status()).isEqualTo("UP");
        assertThat(info.hostname()).isEqualTo("victim-service-7d9c8b6f4-x8k2m");
        assertThat(info.timestamp()).isEqualTo(Instant.parse("2026-12-09T04:15:00Z"));
        assertThat(info.version()).isEqualTo("1.0.0");
    }

    @Test
    void shouldFallbackToLocalHostWhenHostnameEnvIsMissing() {
        SystemInfoService service = createService(
                Map.of("HOSTNAME", "  "),
                () -> "docker-container-id",
                Clock.fixed(Instant.parse("2026-12-09T04:15:00Z"), ZoneOffset.UTC),
                null,
                null
        );

        GreetingResponse greeting = service.getGreeting();

        assertThat(greeting.hostname()).isEqualTo("docker-container-id");
        assertThat(greeting.message()).contains("victim-service");
    }

    @Test
    void shouldFallbackToComputerNameAndUnknownHostOnDnsFailure() {
        SystemInfoService withComputerName = createService(
                Map.of("COMPUTERNAME", "WORKSTATION-1"),
                () -> {
                    throw new UnknownHostException("dns lookup failed");
                },
                Clock.systemUTC(),
                null,
                null
        );
        assertThat(withComputerName.resolveHostname()).isEqualTo("WORKSTATION-1");

        SystemInfoService withoutAnyHost = createService(
                Map.of(),
                () -> {
                    throw new UnknownHostException("dns lookup failed");
                },
                Clock.systemUTC(),
                null,
                null
        );
        assertThat(withoutAnyHost.resolveHostname()).isEqualTo("unknown-host");
    }

    @Test
    void shouldReflectHealthEndpointAvailabilityAndUptime() {
        HealthEndpoint healthEndpoint = mock(HealthEndpoint.class);
        HealthComponent downHealth = Health.down().build();
        when(healthEndpoint.health()).thenReturn(downHealth);

        ApplicationAvailability availability = mock(ApplicationAvailability.class);
        when(availability.getLivenessState()).thenReturn(LivenessState.CORRECT);
        when(availability.getReadinessState()).thenReturn(ReadinessState.REFUSING_TRAFFIC);

        AtomicReference<Instant> now = new AtomicReference<>(Instant.parse("2026-12-09T04:15:00Z"));
        Clock advancingClock = new Clock() {
            @Override
            public ZoneOffset getZone() {
                return ZoneOffset.UTC;
            }

            @Override
            public Clock withZone(java.time.ZoneId zone) {
                return this;
            }

            @Override
            public Instant instant() {
                return now.get();
            }
        };

        SystemInfoService service = createService(
                Map.of("HOSTNAME", "pod-abc"),
                () -> "unused",
                advancingClock,
                healthEndpoint,
                availability
        );

        now.set(Instant.parse("2026-12-09T04:15:25Z"));
        ServiceStatusResponse status = service.getServiceStatus();

        assertThat(status.status()).isEqualTo("DOWN");
        assertThat(status.livenessState()).isEqualTo("CORRECT");
        assertThat(status.readinessState()).isEqualTo("REFUSING_TRAFFIC");
        assertThat(status.hostname()).isEqualTo("pod-abc");
        assertThat(status.uptimeSeconds()).isEqualTo(25L);
    }

    private static SystemInfoService createService(
            Map<String, String> env,
            SystemInfoService.HostnameSupplier localHostLookup,
            Clock clock,
            HealthEndpoint healthEndpoint,
            ApplicationAvailability availability
    ) {
        return new SystemInfoService(
                "victim-service",
                "1.0.0",
                providerOf(healthEndpoint),
                providerOf(availability),
                (Function<String, String>) env::get,
                localHostLookup,
                clock
        );
    }

    @SuppressWarnings("unchecked")
    private static <T> ObjectProvider<T> providerOf(T instance) {
        ObjectProvider<T> provider = mock(ObjectProvider.class);
        when(provider.getIfAvailable()).thenReturn(instance);
        return provider;
    }
}
