package com.kubepulse.chaos.model;

/**
 * Supported and explicitly evaluated chaos scenario categories in Phase 4.
 */
public enum ChaosScenarioType {
    POD_TERMINATION,
    CONTAINER_FAILURE,
    POD_RESTART,
    REPLICA_DISRUPTION,
    CPU_STRESS,
    MEMORY_STRESS,
    AVAILABILITY_DISRUPTION,
    NETWORK_DISRUPTION
}
