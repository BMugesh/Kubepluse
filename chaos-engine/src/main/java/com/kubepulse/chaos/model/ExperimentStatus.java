package com.kubepulse.chaos.model;

/**
 * Lifecycle states of a controlled pod-termination chaos experiment.
 */
public enum ExperimentStatus {
    CREATED,
    VALIDATING,
    REJECTED,
    TERMINATING,
    WAITING_FOR_REPLACEMENT,
    RECOVERING,
    RECOVERED,
    FAILED,
    TIMED_OUT,
    CANCELLED;

    public boolean isActive() {
        return this == CREATED
                || this == VALIDATING
                || this == TERMINATING
                || this == WAITING_FOR_REPLACEMENT
                || this == RECOVERING;
    }
}
