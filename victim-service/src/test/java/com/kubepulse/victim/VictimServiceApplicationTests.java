package com.kubepulse.victim;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class VictimServiceApplicationTests {

    private static final ParameterizedTypeReference<Map<String, Object>> MAP_TYPE =
            new ParameterizedTypeReference<>() {
            };

    @Autowired
    private TestRestTemplate restTemplate;

    @Test
    void apiInfoEndpointReturnsExpectedMetadata() {
        ResponseEntity<Map<String, Object>> response = restTemplate.exchange(
                "/api/info",
                HttpMethod.GET,
                null,
                MAP_TYPE
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().get("applicationName")).isEqualTo("victim-service");
        assertThat(response.getBody().get("status")).isEqualTo("UP");
        assertThat(response.getBody().get("version")).isEqualTo("1.0.0");
        assertThat(response.getBody().get("hostname")).asString().isNotBlank();
        assertThat(response.getBody().get("timestamp")).asString().isNotBlank();
    }

    @Test
    void apiHelloEndpointReturnsGreeting() {
        ResponseEntity<Map<String, Object>> response = restTemplate.exchange(
                "/api/hello",
                HttpMethod.GET,
                null,
                MAP_TYPE
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().get("message")).asString().contains("victim-service");
        assertThat(response.getBody().get("hostname")).asString().isNotBlank();
    }

    @Test
    void apiStatusEndpointReturnsHealthyState() {
        ResponseEntity<Map<String, Object>> response = restTemplate.exchange(
                "/api/status",
                HttpMethod.GET,
                null,
                MAP_TYPE
        );

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().get("status")).isEqualTo("UP");
        assertThat(response.getBody().get("livenessState")).isEqualTo("CORRECT");
        assertThat(response.getBody().get("readinessState")).isEqualTo("ACCEPTING_TRAFFIC");
    }

    @Test
    @SuppressWarnings("unchecked")
    void actuatorHealthAndKubernetesProbesAreExposedAndUp() {
        ResponseEntity<Map<String, Object>> health = restTemplate.exchange(
                "/actuator/health",
                HttpMethod.GET,
                null,
                MAP_TYPE
        );
        assertThat(health.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(health.getBody()).isNotNull();
        assertThat(health.getBody().get("status")).isEqualTo("UP");
        assertThat((List<String>) health.getBody().get("groups"))
                .contains("liveness", "readiness");

        ResponseEntity<Map<String, Object>> liveness = restTemplate.exchange(
                "/actuator/health/liveness",
                HttpMethod.GET,
                null,
                MAP_TYPE
        );
        assertThat(liveness.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(liveness.getBody()).isNotNull();
        assertThat(liveness.getBody().get("status")).isEqualTo("UP");

        ResponseEntity<Map<String, Object>> readiness = restTemplate.exchange(
                "/actuator/health/readiness",
                HttpMethod.GET,
                null,
                MAP_TYPE
        );
        assertThat(readiness.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(readiness.getBody()).isNotNull();
        assertThat(readiness.getBody().get("status")).isEqualTo("UP");
    }
}
