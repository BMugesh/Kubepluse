# Phase 3 API & Real-Time Socket.IO Contract

All REST routes are mounted under `/api/telemetry` on port `8082` (default) and use standardized JSON envelopes:

```json
{
  "success": true,
  "data": {},
  "timestamp": "2026-12-10T00:00:00.000Z",
  "meta": {}
}
```

Errors return an explicit HTTP status (`400`, `404`, `500`, `503`) with:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid request parameters"
  },
  "timestamp": "2026-12-10T00:00:00.000Z"
}
```

---

## 1. REST Endpoints (`/api/telemetry`)

### Health & Probes

| Method & Path | Purpose | Readiness / Status Notes |
| :--- | :--- | :--- |
| `GET /api/telemetry/health` | Full diagnostics: uptime, `kubernetesConnected`, `mongoConnected`, `watchStatus`, `activeWatches`, `monitoring`, `persistence` (`bufferedWrites`, `droppedWrites`, `degradedMode`), and `chaosEngineIntegration` | Returns `UP` when Kubernetes + MongoDB are healthy, `DEGRADED` when Kubernetes is connected without MongoDB, or `DOWN` if Kubernetes is disconnected |
| `GET /api/telemetry/health/live` | Kubernetes liveness probe (`status: ALIVE`, `uptimeSeconds`) | Always `200` while event loop is responsive |
| `GET /api/telemetry/health/ready` | Kubernetes readiness probe | `200` (`READY` or `READY_DEGRADED` when `MONGODB_REQUIRE_FOR_READINESS=false`); `503` (`NOT_READY`) when Kubernetes is disconnected or MongoDB is required and offline |

### Monitored Pods

| Method & Path | Query Params / Params | Description |
| :--- | :--- | :--- |
| `GET /api/telemetry/pods` | `namespace`, `deployment`, `status`, `ready` (`true` \| `false`) | Returns normalized `MonitoredPod[]` from the live cluster snapshot, with `meta.total` and `meta.readyCount` |
| `GET /api/telemetry/pods/:podUid` | `podUid` | Returns single normalized `MonitoredPod` or `404` (`POD_NOT_FOUND`) |

### Incidents

| Method & Path | Query Params / Params | Description |
| :--- | :--- | :--- |
| `GET /api/telemetry/incidents` | `page` (default `1`), `limit` (`1..100`, default `20`), `status`, `severity`, `namespace`, `deployment`, `from` (ISO-8601), `to` (ISO-8601) | Paginated incident history queried from MongoDB (falls back to `memory-degraded` bounded cache if MongoDB is temporarily offline) |
| `GET /api/telemetry/incidents/active` | — | Returns open incidents (`DETECTED`, `INVESTIGATING`, `RECOVERING`) merged from MongoDB and live detection memory |
| `GET /api/telemetry/incidents/:incidentId` | `incidentId` | Returns complete incident record including `timeline`, replacement details, timestamps, and `observedRecoveryTimeMs` (`404 INCIDENT_NOT_FOUND` if absent) |
| `GET /api/telemetry/incidents/:incidentId/events` | `incidentId` | Returns persisted `kubernetes_events` correlated with the incident |

### Reliability Metrics

`GET /api/telemetry/metrics` computes reliability figures from MongoDB (falling back to in-memory recent records if offline):

- `totalIncidents`, `activeIncidents`, `recoveredIncidents`, `failedIncidents`, `timedOutIncidents`
- `averageObservedRecoveryTimeMs`, `minObservedRecoveryTimeMs`, `maxObservedRecoveryTimeMs`, `mttrMs` (nullable when `recoveredIncidents == 0`; excludes incomplete/timed-out incidents — never divides by zero)
- `recoverySuccessRate` (percentage `0..100` over `recovered + failed + timedOut`, or `null` when completed count is `0`)
- `currentPodCount`, `readyPodCount`, `desiredReplicaCount`, `currentReadyReplicaCount`, `containerRestartTotal`, `computedAt`

### Kubernetes Events

`GET /api/telemetry/events` supports `page`, `limit`, `namespace`, `reason`, `eventType`, `involvedObjectUid`, and `relatedIncidentId`.

---

## 2. Socket.IO Telemetry Contract

Clients connect on port `8082` (default path `/socket.io/`) subject to `CORS_ORIGINS`.

Every emitted event uses a normalized `SocketEventEnvelope<T>`:

```json
{
  "eventId": "uuid-v4",
  "timestamp": "2026-12-10T04:40:00.000Z",
  "resourceId": "pod-uid-or-incident-id-or-null",
  "data": {}
}
```

### Server -> Client Events

| Event | `resourceId` | When Emitted / Payload |
| :--- | :--- | :--- |
| `cluster:snapshot` | `null` | Immediately upon client connection (`victimPods`, `chaosEnginePods`, `victimDeployment`, `chaosEngineDeployment`, replica counts, `activeIncidents`, `metrics`, `monitoring`, `persistence`) |
| `pod:added` | `podUid` | New monitored pod observed in watch or reconciliation |
| `pod:updated` | `podUid` | Monitored pod phase, readiness, restarts, IP, or terminating state changed |
| `pod:deleted` | `podUid` | Monitored pod deleted from Kubernetes API |
| `incident:created` | `incidentId` | Disruption detected (`POD_DELETED`, `POD_UNAVAILABLE`, `CONTAINER_RESTART_DISRUPTION`) |
| `incident:updated` | `incidentId` | Replacement correlated (`RECOVERING`), K8s event linked, or removal logged |
| `incident:recovered` | `incidentId` | Replacement `Ready` + parent Deployment capacity restored (`RECOVERED`) |
| `incident:failed` | `incidentId` | Recovery timed out (`TIMED_OUT`) or marked `FAILED` |
| `metrics:updated` | `null` | Recomputed `TelemetryMetrics` emitted on pod/incident changes |
| `telemetry:status` | `null` | `MonitoringStatus` state transition (`INITIALIZING`, `ACTIVE`, `RECONNECTING`, `DEGRADED`, `STOPPED`) |
| `telemetry:error` | `null` | Watch error or read-only violation (`{ code: "READ_ONLY_SOCKET", message: "..." }`) |

### Read-Only Enforcement

Client messages named `pod:delete`, `pod:kill`, `chaos:trigger`, `chaos:kill-pod`, or `experiment:start` are never executed and immediately trigger a `telemetry:error` notice back to the sender.
