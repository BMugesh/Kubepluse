# Phase 3 Incident Lifecycle, Correlation & Recovery Math

## 1. Accurate Pod State Classification

Kubernetes Pod `status.phase == "Running"` does **not** guarantee that container readiness probes pass or that the Pod can serve traffic. `PodDiscoveryService` classifies Pods using strict conditions:

- `Ready`: `!isDeleted && !metadata.deletionTimestamp && phase === "Running" && status.conditions[type=Ready].status === "True"`
- `Not Ready`: `!isDeleted && !metadata.deletionTimestamp && phase === "Running"` when `Ready` condition is `"False"` or absent
- `Terminating`: `!isDeleted && metadata.deletionTimestamp != null`
- `Deleted`: Observed on Kubernetes `DELETED` watch event or missing during snapshot reconciliation
- `Pending`, `Failed`, `Unknown`: Mapped directly from `status.phase`

---

## 2. Distinction Between Failure Modes

| Signal | Incident Type | Trigger Rule |
| :--- | :--- | :--- |
| `metadata.deletionTimestamp` appears or Watch `DELETED` fires on victim Pod | `POD_DELETED` | Always opens disruption incident (unless already open for `originalPodUid`) because ReplicaSet must schedule a distinct replacement Pod |
| Victim Pod transitions from `Ready=true` to `Not Ready` / `Failed` / `Unknown` | `POD_UNAVAILABLE` | Opens availability disruption incident |
| `restartCount` increases by `>= INCIDENT_RESTART_DELTA_THRESHOLD` AND (`!current.ready` OR non-zero `lastTerminationExitCode`) | `CONTAINER_RESTART_DISRUPTION` | Distinguishes meaningful container crashes inside an existing Pod from Pod eviction/deletion (`replacementPodUid` stays `null`; recovery verifies original Pod returns to `Ready`) |

---

## 3. Incident State Machine

```text
  [Disruption Detected]
           |
           v
       DETECTED  (Incident opened; baseline healthy/existing UIDs captured)
           |
           +--> INVESTIGATING  (Original Pod fully removed from API server)
           |
           +--> RECOVERING     (Distinct non-terminating replacement Pod matched
           |                    or container crash awaiting readiness recovery)
           |
           +--> RECOVERED      (Replacement Ready == true AND parent Deployment
           |                    readyReplicas >= desiredReplicas & availableReplicas >= desiredReplicas)
           |
           +--> TIMED_OUT      (Elapsed time >= INCIDENT_RECOVERY_TIMEOUT_MS before full recovery)
           |
           +--> FAILED         (Terminal unrecovered failure)
```

---

## 4. Ownership-Based Replacement Correlation

Replacements are matched by `IncidentCorrelationService` using Kubernetes metadata—**never solely by name similarity**:

1. Same `namespace` and same parent `deploymentName`
2. Different UID (`candidate.podUid !== incident.originalPodUid`)
3. Excluded from `baselinePodUidsByIncident` (pre-existing pods that were already running when the incident opened cannot be misclassified as the new replacement)
4. Not already `Terminating` or `Deleted`
5. Matching `replicaSetName` when both owner references are populated
6. `creationTimestamp >= detectionTimestamp - 5000ms` when present

If `CHAOS_ENGINE_URL` is configured and reachable, `ChaosEngineIntegrationService` queries `/api/chaos/experiments` and links `relatedExperimentId` only when the experiment's `terminatedPod` matches `originalPodName` within `INCIDENT_DETECTION_WINDOW_MS`.

---

## 5. Recovery Time & MTTR Calculation & Known Limitations

For Pod deletion incidents, `RecoveryCalculatorService` permits `RECOVERED` **only when all conditions hold simultaneously**:

1. A distinct replacement Pod is attached (`replacementPodUid !== originalPodUid`) and not `Terminating`/`Deleted`.
2. `replacementPod.ready === true` (`Ready` condition `True`).
3. Parent Deployment reports `readyReplicas >= desiredReplicas`, `availableReplicas >= desiredReplicas`, and live Ready pods matching the Deployment meet `desiredReplicas`.

### Formulas

$$\text{Observed Recovery Time (ms)} = \max\left(0,\; T_{\text{recovery}} - T_{\text{detection}}\right)$$

$$\text{MTTR (ms)} = \frac{1}{N_{\text{recovered}}} \sum_{i=1}^{N_{\text{recovered}}} \text{Observed Recovery Time}_i$$

- Incomplete (`DETECTED`, `INVESTIGATING`, `RECOVERING`) and unrecovered (`FAILED`, `TIMED_OUT`) incidents have `observedRecoveryTimeMs = null` and are **excluded** from MTTR averages so partial durations never skew recovery metrics.
- When `recoveredIncidents === 0`, average/min/max recovery times return `null` instead of `0` or `NaN`.

### Measurement Limitation

`telemetry-hub` measures **watch-observed recovery time** from `detectionTimestamp` (when the API server delivers the disruption change via Watch/reconciliation, alongside optional `sourceEventTimestamp` when present on Kubernetes metadata/events) to `recoveryTimestamp` (when the Watch delivers replacement `Ready` + restored Deployment status). Watch propagation delay (~milliseconds locally) means `observedRecoveryTimeMs` measures end-to-end Kubernetes control-plane & telemetry observation latency rather than physical container hardware fault instant.

---

## 6. MongoDB Collections & Retention Policy

| Collection | Indexes | Retention Policy |
| :--- | :--- | :--- |
| `incidents` | Unique `incidentId`; `namespace`, `deploymentName`, `status`, `detectionTimestamp`, sparse `relatedExperimentId`, compound `(namespace, deploymentName, status, detectionTimestamp)` | **No automatic deletion (permanent audit trail)** |
| `kubernetes_events` | Unique `eventId`; `namespace`, `involvedObjectUid`, `reason`, `observedTimestamp`, `relatedIncidentId` | TTL index on `observedTimestamp` (`EVENT_RETENTION_DAYS * 86400`, default 7 days) |
| `pod_snapshots` | `(podUid, observedAt)`, `(namespace, deploymentName, observedAt)` | Persisted **only when Pod state/readiness/phase/restart/IP/terminating signature changes**; TTL index on `observedTimestamp` (`SNAPSHOT_RETENTION_DAYS * 86400`, default 7 days) |
