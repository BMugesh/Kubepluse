# Phase 3 Architecture — Telemetry Hub & Observability Plane

## 1. Architectural Vision

Phases 1 and 2 established the target workload (`victim-service`, 3 replicas) and the attack controller (`chaos-engine`, Fabric8 Java API). Phase 3 adds an **independent observability, persistence, and real-time streaming plane** (`telemetry-hub`, port `8082`) without turning the platform into a tightly coupled point-to-point integration.

```text
+-------------------------------------------------------------------------+
|                       Kubernetes Cluster (kubepulse)                    |
|                                                                         |
|  +------------------+      Watch (Pods/Deploy/RS/Events)                |
|  | victim-service   | <--- Read-Only ServiceAccount (telemetry-hub)     |
|  | (3 replicas)     |                       |                           |
|  +------------------+                       v                           |
|          ^                       +--------------------+                 |
|          | (Chaos Delete)        |   telemetry-hub    |                 |
|  +-------+----------+  Optional  | (Node.js / TS /    |                 |
|  |   chaos-engine   | <--------> |  Socket.IO :8082)  |                 |
|  |  (Fabric8 :8081) |  Read-Only +----+----------+----+                 |
|  +------------------+                 |          |                      |
+---------------------------------------|----------|----------------------+
                                        |          |
                    Mongoose Persistence|          | Socket.IO + REST (/api/telemetry)
                                        v          v
                              +-------------+  +--------------------+
                              |   MongoDB   |  | Clients / Phase 4  |
                              |   :27017    |  | Mission Control UI |
                              +-------------+  +--------------------+
```

## 2. Core Design Principles

1. **Kubernetes as Source of Truth:** `KubernetesWatcherService` watches `/api/v1/namespaces/kubepulse/pods`, `/apis/apps/v1/namespaces/kubepulse/deployments`, `/apis/apps/v1/namespaces/kubepulse/replicasets`, and `/api/v1/namespaces/kubepulse/events` directly via `@kubernetes/client-node`. Even if `chaos-engine` is stopped or an operator manually runs `kubectl delete pod`, disruptions and recoveries are still captured.
2. **Strict Read-Only Perimeter:** `telemetry-hub` cannot mutate cluster state. Its `Role` grants `get`, `list`, `watch` exclusively on `pods`, `events`, `deployments`, and `replicasets` in `kubepulse`. Its Socket.IO gateway rejects destructive client messages (`pod:delete`, `pod:kill`, `chaos:trigger`, `chaos:kill-pod`, `experiment:start`).
3. **Optional Chaos Correlation (`ChaosEngineIntegrationService`):** When an active victim pod terminates or recovers, `IncidentDetectionService` queries `CHAOS_ENGINE_URL` (`GET /api/chaos/experiments`) with a short timeout (`2000ms` default) to attach a matching `relatedExperimentId` only when target pod name and timestamp match cleanly. Failures leave `chaosEngineIntegration.status = "DEGRADED"` without halting cluster observation.
4. **Degraded Persistence Resilience:** `DatabaseManager` does not crash startup if MongoDB is unreachable. Instead:
   - `IncidentPersistenceService` keeps a bounded FIFO write queue (`MONGODB_BUFFER_MAX_SIZE`, default `500` operations), incrementing `droppedWrites` if saturated.
   - Buffered writes are flushed automatically when Mongoose emits `connected` / `reconnected`.
   - Buffered operations reside in RAM and can be lost if the process terminates before flush; this limitation is surfaced explicitly via `persistence.degradedMode` and `bufferedWrites` in `/api/telemetry/health`.
   - `MONGODB_REQUIRE_FOR_READINESS=false` (default) lets Kubernetes `/api/telemetry/health/ready` report `200 READY_DEGRADED` while Kubernetes watches remain live, or fail `503 NOT_READY` if `MONGODB_REQUIRE_FOR_READINESS=true` is configured for strict persistence environments.

## 3. Component Breakdown

| Layer | File(s) | Responsibility |
| :--- | :--- | :--- |
| **Config** | `environment.ts`, `database.ts`, `kubernetes.ts`, `socket.ts` | Zod env validation; Mongoose auto-reconnect; `KubeConfig.loadFromDefault()` (Minikube kubeconfig locally / SA in-cluster); origin-restricted Socket.IO |
| **Watcher** | `kubernetes-watcher.service.ts` | Manages 4 concurrent watch streams; orders initial list (`replicasets` -> `deployments` -> `pods` -> `events`); handles HTTP `410` resourceVersion expiry; bounded exponential backoff + jitter; periodic snapshot reconciliation (`60000ms`) |
| **State Tracking** | `pod-discovery.service.ts` | Normalizes `V1Pod`/`V1Deployment`/`V1ReplicaSet`/`CoreV1Event` into clean DTOs (`MonitoredPod` etc.), separating `Running` phase vs `status.conditions[type=Ready] === "True"` and `Terminating` (`deletionTimestamp`) |
| **Incident Intelligence** | `incident-detection.service.ts`, `incident-correlation.service.ts`, `recovery-calculator.service.ts` | Detects Pod deletions, unavailability, and impactful container restarts; correlates replacement Pods using namespace, Deployment, ReplicaSet, UID exclusion of pre-existing pods, and creation timestamps; enforces multi-condition recovery gate |
| **Persistence & Metrics** | `incident-persistence.service.ts`, `metrics.service.ts`, `models/*.ts` | Idempotent upserts (`incidentId`, `eventId`), changed-state-only `pod_snapshots`, TTL retention on high-volume collections (`kubernetes_events`, `pod_snapshots`) while retaining `incidents` permanently, MongoDB aggregation MTTR |
| **Streaming & HTTP** | `telemetry.gateway.ts`, `controllers/*.ts`, `routes/telemetry.routes.ts` | Emits initial `cluster:snapshot` on client connect plus live envelopes; exposes paginated/filtered REST views under `/api/telemetry` |

## 4. Watch Reliability & Idempotency Mechanics

- **Ordered Boot Sync:** `ReplicaSets` and `Deployments` are listed before `Pods` so owner references map accurately to parent Deployments (`victim-service` vs `chaos-engine`) before the baseline Pod snapshot is sealed.
- **Deduplication:** `BoundedDeduplicationCache` deduplicates repeated watch deliveries (`kind:uid:resourceVersion`) so reconnect replays do not trigger duplicate incidents.
- **Reconciliation Loop:** Every `KUBERNETES_RECONCILIATION_INTERVAL_MS` (`60000ms`), `KubernetesWatcherService` re-lists Deployments, ReplicaSets, and Pods, upserting missing additions, detecting Pods removed while disconnected, and evaluating recovery on open incidents.
- **Clean Shutdown:** `server.ts` closes HTTP connections, closes Socket.IO clients, aborts active `AbortController` streams on `KubernetesWatcherService`, stops timeout timers, and closes the Mongoose connection cleanly on `SIGINT` / `SIGTERM`.
