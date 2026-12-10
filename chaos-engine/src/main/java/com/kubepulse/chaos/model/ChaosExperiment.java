package com.kubepulse.chaos.model;

import com.kubepulse.chaos.dto.ChaosResponse;
import com.kubepulse.chaos.dto.ExperimentResult;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/**
 * Thread-safe mutable state record for a single chaos experiment execution.
 */
public class ChaosExperiment {

    public record StatusTransition(
            ExperimentStatus status,
            Instant timestamp,
            String note
    ) {
    }

    private final String experimentId;
    private final String reason;
    private final String targetNamespace;
    private final String targetDeployment;
    private final int timeoutSeconds;
    private final Instant createdAt;

    private ExperimentStatus status;
    private String terminatedPod;
    private String terminatedPodUid;
    private String replacementPod;
    private String replacementPodUid;
    private Instant startTime;
    private Instant deletionTimestamp;
    private Instant podDeletedObservedAt;
    private Instant replacementCreatedAt;
    private Instant replacementRunningAt;
    private Instant replacementReadyAt;
    private Instant endTime;
    private long startNanos;
    private Long recoveryTimeMs;
    private boolean recoverySuccessful;
    private String message;
    private boolean cancelled;
    private boolean deletionExecuted;
    private final List<StatusTransition> transitions = new ArrayList<>();

    public ChaosExperiment(
            String experimentId,
            String reason,
            String targetNamespace,
            String targetDeployment,
            int timeoutSeconds,
            Instant createdAt
    ) {
        this.experimentId = experimentId;
        this.reason = reason;
        this.targetNamespace = targetNamespace;
        this.targetDeployment = targetDeployment;
        this.timeoutSeconds = timeoutSeconds;
        this.createdAt = createdAt;
        this.startTime = createdAt;
        this.status = ExperimentStatus.CREATED;
        this.message = "Experiment created";
        this.transitions.add(new StatusTransition(ExperimentStatus.CREATED, createdAt, this.message));
    }

    public String getExperimentId() {
        return experimentId;
    }

    public String getTargetNamespace() {
        return targetNamespace;
    }

    public String getTargetDeployment() {
        return targetDeployment;
    }

    public int getTimeoutSeconds() {
        return timeoutSeconds;
    }

    public synchronized ExperimentStatus getStatus() {
        return status;
    }

    public synchronized boolean isCancelled() {
        return cancelled;
    }

    public synchronized boolean isDeletionExecuted() {
        return deletionExecuted;
    }

    public synchronized String getTerminatedPod() {
        return terminatedPod;
    }

    public synchronized String getTerminatedPodUid() {
        return terminatedPodUid;
    }

    public synchronized long getStartNanos() {
        return startNanos;
    }

    public synchronized void transitionTo(ExperimentStatus nextStatus, Instant timestamp, String note) {
        this.status = nextStatus;
        this.message = note;
        this.transitions.add(new StatusTransition(nextStatus, timestamp, note));
    }

    public synchronized void markTargetSelected(String podName, String podUid) {
        this.terminatedPod = podName;
        this.terminatedPodUid = podUid;
    }

    public synchronized void markDeletionInitiated(Instant deletionTime, long nanoTime) {
        this.deletionExecuted = true;
        this.deletionTimestamp = deletionTime;
        this.startTime = deletionTime;
        this.startNanos = nanoTime;
    }

    public synchronized void markPodDeletedObserved(Instant timestamp) {
        if (this.podDeletedObservedAt == null) {
            this.podDeletedObservedAt = timestamp;
        }
    }

    public synchronized void markReplacementDetected(String podName, String podUid, Instant createdAtTime) {
        if (this.replacementPod == null) {
            this.replacementPod = podName;
            this.replacementPodUid = podUid;
            this.replacementCreatedAt = createdAtTime;
        }
    }

    public synchronized void markReplacementRunning(Instant timestamp) {
        if (this.replacementRunningAt == null) {
            this.replacementRunningAt = timestamp;
        }
    }

    public synchronized void markReplacementReady(Instant timestamp) {
        if (this.replacementReadyAt == null) {
            this.replacementReadyAt = timestamp;
        }
    }

    public synchronized void complete(
            ExperimentStatus terminalStatus,
            boolean successful,
            long elapsedMs,
            Instant completedAt,
            String note
    ) {
        this.recoverySuccessful = successful;
        this.recoveryTimeMs = elapsedMs;
        this.endTime = completedAt;
        transitionTo(terminalStatus, completedAt, note);
    }

    public synchronized void cancelBeforeDeletion(Instant timestamp) {
        this.cancelled = true;
        this.endTime = timestamp;
        transitionTo(ExperimentStatus.CANCELLED, timestamp, "Experiment cancelled before pod termination");
    }

    public synchronized ChaosResponse toChaosResponse() {
        return new ChaosResponse(
                experimentId,
                status,
                targetNamespace,
                targetDeployment,
                terminatedPod,
                startTime,
                message
        );
    }

    public synchronized ExperimentResult toExperimentResult() {
        return new ExperimentResult(
                experimentId,
                status,
                targetNamespace,
                targetDeployment,
                terminatedPod,
                replacementPod,
                reason,
                startTime,
                endTime,
                recoveryTimeMs,
                recoverySuccessful,
                message,
                List.copyOf(transitions)
        );
    }
}
