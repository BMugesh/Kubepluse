package com.kubepulse.victim.controller;

import com.kubepulse.victim.model.GreetingResponse;
import com.kubepulse.victim.model.ServiceInfoResponse;
import com.kubepulse.victim.model.ServiceStatusResponse;
import com.kubepulse.victim.service.SystemInfoService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * REST endpoints exposing identity, greeting, and availability status for {@code victim-service}.
 */
@RestController
@RequestMapping("/api")
public class VictimController {

    private final SystemInfoService systemInfoService;

    public VictimController(SystemInfoService systemInfoService) {
        this.systemInfoService = systemInfoService;
    }

    @GetMapping("/info")
    public ResponseEntity<ServiceInfoResponse> getInfo() {
        return ResponseEntity.ok(systemInfoService.getServiceInfo());
    }

    @GetMapping("/hello")
    public ResponseEntity<GreetingResponse> getHello() {
        return ResponseEntity.ok(systemInfoService.getGreeting());
    }

    @GetMapping("/status")
    public ResponseEntity<ServiceStatusResponse> getStatus() {
        ServiceStatusResponse status = systemInfoService.getServiceStatus();
        HttpStatus httpStatus = "UP".equalsIgnoreCase(status.status())
                ? HttpStatus.OK
                : HttpStatus.SERVICE_UNAVAILABLE;
        return ResponseEntity.status(httpStatus).body(status);
    }
}
