# KubePulse Phase 4 — System Architecture & API Reference

## End-to-End Architecture

```
                        +---------------------------------------+
                        |   React Dashboard (:5173 / :8080)     |
                        |  KpiStrip | Workloads | Remediation | |
                        |            ChaosControlPanel          |
                        +------+------------+------------+------+
                               |            |            |
                 HTTP/WS Proxy |            | HTTP       | HTTP
                               v            v            v
+----------------------------------+  +-------------------+  +------------------------------+
|     telemetry-hub (:8082)        |  | chaos-engine      |  |  remediation-engine (:8083)  |
| - K8s Watch + Reconciler         |  | (:8081)           |  | - Socket.IO + poll subscriber|
| - metrics.k8s.io + Node/NS API   |  | - Phase 2 kill-pod|  | - PolicyEngine (anti-loop)   |
| - 11-Category FailureClassifier  |  | - Phase 4 Multi-  |  | - K8sRemediator (409 retry)  |
| - Socket.IO live gateway         |  |   Mode Scenarios  |  | - RecoveryVerifier (live K8s)|
+----------------+-----------------+  +---------+---------+  +---------------+--------------+
                 |                              |                            |
                 | Mongoose + Bounded Buffer    |                            | Mongoose Audit
                 v                              v                            v
+----------------------------------+  +----------------------------------------------------+
|       MongoDB (:27017)           |  |        Minikube Kubernetes Cluster (v1.37.0)       |
| - incidents / kubernetes_events  |  |  kubepulse NS: victim-service (3/3), mongodb-0     |
| - failures / remediations        |  |  kubepulse-test NS: disposable test workloads      |
+----------------------------------+  +----------------------------------------------------+
```

## Component Responsibilities

| Component | Runtime & Port | Responsibility | Security Posture |
| :--- | :--- | :--- | :--- |
| `victim-service` | Java 21 / Spring Boot (`8080`) | Target 3-replica workload with `/api/status` & `/actuator/health/{liveness,readiness}` | Non-root UID `10001`, read-only workload |
| `chaos-engine` | Java 21 / Spring Boot (`8081`) | Controlled chaos injection (`POD_TERMINATION`, `REPLICA_DISRUPTION`, `CONTAINER_FAILURE`, `POD_RESTART`, `CPU_STRESS`, `MEMORY_STRESS`, `AVAILABILITY_DISRUPTION`) | Scoped Role (`kubepulse`, `kubepulse-test`), blocks system NS (`403`), rejects `NETWORK_DISRUPTION` (`501`), requires `confirmDestructive=true` |
| `telemetry-hub` | Node.js 22 / TypeScript (`8082`) | Direct K8s Watch/Reconcile, `metrics.k8s.io` CPU/Memory collection, 11-category failure classification, MTTR analytics, Socket.IO gateway | Read-only RBAC (namespace Roles + cluster read-only `nodes`/`namespaces`/`metrics.k8s.io`), zero Secrets/Pod-delete access |
| `remediation-engine` | Node.js 22 / TypeScript (`8083`) | Policy-driven self-healing with bounded retries, cooldowns, K8s `409` retries, independent verification, and escalation | Scoped Role (`kubepulse`, `kubepulse-test`), refuses unmanaged bare pods & protected platform deployments |
| `dashboard` | React 19 / TypeScript (`5173` dev, `8080` container) | Mission Control dashboard backed live by Telemetry, Chaos & Remediation APIs | Unprivileged Nginx container (`101:101`), `automountServiceAccountToken: false` |

## REST APIs Summary

### Telemetry Hub (`/api/telemetry`)
- `GET /health`, `/health/live`, `/health/ready`
- `GET /pods`, `/pods/:podUid`, `/deployments`, `/nodes`, `/namespaces`, `/resources`
- `GET /incidents`, `/incidents/active`, `/incidents/:incidentId`, `/incidents/:incidentId/events`
- `GET /failures`, `/failures/active`, `/failures/:failureId`
- `GET /remediations`, `/metrics`, `/events`

### Chaos Engine (`/api/chaos`)
- Phase 2: `GET /health`, `GET /pods`, `POST /kill-pod`, `GET /experiments`, `GET /experiments/{id}`, `POST /experiments/{id}/cancel`
- Phase 4: `GET /scenarios/capabilities`, `GET /scenarios`, `POST /scenarios`, `GET /scenarios/{id}`, `POST /scenarios/{id}/cancel`, `POST /scenarios/{id}/cleanup`

### Remediation Engine (`/api/remediation`)
- `GET /health`, `/health/live`, `/health/ready`
- `GET /policies`, `PUT /policies` (token guarded if `OPERATOR_AUTH_TOKEN` set)
- `GET /executions`, `/executions/:remediationId`
- `POST /trigger` (requires `confirmAction: true` + `X-KubePulse-Token` when configured)

## Key Environment Variables

- **Telemetry Hub:** `PORT=8082`, `MONGODB_URI`, `MONITORED_NAMESPACES=kubepulse,kubepulse-test`, `VICTIM_HEALTH_CHECK_URL`, `CHAOS_ENGINE_URL`, `REMEDIATION_ENGINE_URL`, `CPU_ALERT_THRESHOLD_PERCENT=85`, `MEMORY_ALERT_THRESHOLD_PERCENT=85`, `RESOURCE_POLL_INTERVAL_MS=10000`, `CORS_ORIGINS`.
- **Chaos Engine:** `SERVER_PORT=8081`, `CHAOS_PHASE4_ALLOWED_NAMESPACES=kubepulse,kubepulse-test`, `CHAOS_PHASE4_OPERATOR_TOKEN`, `CHAOS_PHASE4_CORS_ORIGINS`.
- **Remediation Engine:** `PORT=8083`, `MONGODB_URI`, `TELEMETRY_HUB_URL`, `ALLOWED_NAMESPACES=kubepulse,kubepulse-test`, `PROTECTED_DEPLOYMENTS`, `AUTO_HEAL_ENABLED=true`, `AUTO_ROLLBACK_ENABLED=false`, `COOLDOWN_MS=30000`, `MAX_RETRIES_PER_RESOURCE=2`, `VERIFICATION_TIMEOUT_MS=90000`, `OPERATOR_AUTH_TOKEN`.
