package com.kubepulse.chaos;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class ChaosEngineApplication {

    public static void main(String[] args) {
        SpringApplication.run(ChaosEngineApplication.class, args);
    }
}
