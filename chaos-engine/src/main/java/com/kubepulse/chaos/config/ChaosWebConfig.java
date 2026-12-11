package com.kubepulse.chaos.config;

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
@EnableConfigurationProperties(Phase4ChaosProperties.class)
public class ChaosWebConfig implements WebMvcConfigurer {

    private final Phase4ChaosProperties phase4Properties;

    public ChaosWebConfig(Phase4ChaosProperties phase4Properties) {
        this.phase4Properties = phase4Properties;
    }

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        String[] origins = phase4Properties.corsOrigins().toArray(String[]::new);
        registry.addMapping("/api/chaos/**")
                .allowedOrigins(origins)
                .allowedMethods("GET", "POST", "OPTIONS")
                .allowedHeaders("Content-Type", "X-KubePulse-Token", "X-KubePulse-Operator")
                .allowCredentials(true);
    }
}
