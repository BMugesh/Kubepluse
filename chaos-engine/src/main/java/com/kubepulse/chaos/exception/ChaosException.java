package com.kubepulse.chaos.exception;

import org.springframework.http.HttpStatus;

/**
 * Domain exception representing safety rejections, invalid state transitions,
 * or Kubernetes API failures within the Chaos Engine.
 */
public class ChaosException extends RuntimeException {

    private final HttpStatus status;
    private final String experimentId;

    public ChaosException(HttpStatus status, String message) {
        this(status, null, message, null);
    }

    public ChaosException(HttpStatus status, String experimentId, String message) {
        this(status, experimentId, message, null);
    }

    public ChaosException(HttpStatus status, String message, Throwable cause) {
        this(status, null, message, cause);
    }

    public ChaosException(HttpStatus status, String experimentId, String message, Throwable cause) {
        super(message, cause);
        this.status = status;
        this.experimentId = experimentId;
    }

    public HttpStatus getStatus() {
        return status;
    }

    public String getExperimentId() {
        return experimentId;
    }
}
