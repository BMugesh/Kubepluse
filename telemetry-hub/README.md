# KubePulse — `telemetry-hub` (Phase 3)

Independent Kubernetes telemetry, incident intelligence, Socket.IO streaming, and MongoDB persistence microservice for the KubePulse platform.

---

## Core Architectural Principle

**Kubernetes is the authoritative source of cluster state.** `telemetry-hub` connects directly to the Kubernetes API via `@kubernetes/client-node` Watch streams (`pods`, `deployments`, `replicasets`, `events`) plus periodic snapshot reconciliation. It continues detecting disruptions and measuring recovery even when `chaos-engine` is offline, and optionally queries `CHAOS_ENGINE_URL` (read-only) for experiment correlation.

It is strictly **read-only**:
- Kubernetes `Role` (`kubepulse` namespace) grants `get`, `list`, `watch` only—no `delete`, `create`, `patch`, `update`, `secrets`, `cluster-admin`, or wildcards.
- Socket.IO gateway rejects client-emitted destructive commands (`pod:delete`, `pod:kill`, `chaos:trigger`, `chaos:kill-pod`, `experiment:start`) with `telemetry:error` (`code: READ_ONLY_SOCKET`).

---

## Directory Structure

```text
telemetry-hub/
├── src/
│   ├── config/          # Zod env validation, Mongoose connection manager, K8s client, Socket.IO setup
│   ├── controllers/     # REST route handlers (health, pods, incidents, metrics, events)
│   ├── middleware/      # Structured request logging and centralized Zod/HTTP error mapping
│   ├── models/          # Mongoose schemas: incidents, kubernetes_events, pod_snapshots
│   ├── routes/          # Express /api/telemetry router
│   ├── services/        # Watcher, PodDiscovery, IncidentDetection, Correlation, RecoveryCalculator, Metrics, Persistence, ChaosIntegration
│   ├── sockets/         # TelemetryGateway & typed Socket.IO event names
│   ├── types/           # Normalized domain DTOs (no raw K8s objects leaked on REST/WS)
│   ├── utils/           # Pino structured logger, UTC date math, bounded dedup cache
│   ├── app.ts           # Composition root (Express + HTTP + Socket.IO + services)
│   └── server.ts        # Graceful startup & SIGINT/SIGTERM teardown
├── tests/
│   ├── unit/            # Pod discovery, recovery/correlation, incident lifecycle, watcher/410 relist, persistence buffer
│   └── integration/     # Express REST + Socket.IO E2E, real MongoDB Mongoose CRUD/TTL/reconnect tests
├── Dockerfile           # Multi-stage non-root node:22-alpine image (UID/GID 10001)
├── .dockerignore
├── .env.example
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

---

## Prerequisites

- **Node.js `>= 22.0.0`** (ESM + TypeScript strict compilation)
- **MongoDB** (local container, host `mongod`, or in-cluster StatefulSet)
- **Active Kubernetes context** (e.g., Minikube `kubepulse` namespace for live watches; unit tests do not require Kubernetes)

---

## Local Development

```powershell
cd telemetry-hub
cp .env.example .env   # Adjust MONGODB_URI or CHAOS_ENGINE_URL if running locally
npm install
npm run typecheck
npm run build
npm test
npm run dev
```

For real MongoDB integration tests in environments where `mongodb-memory-server` binary download is disabled:

```powershell
$env:MONGOMS_SYSTEM_BINARY = "$env:USERPROFILE\.cache\mongodb-binaries\mongod-7.0.16.exe"
npm test
```

---

## Environment Variables

Validated at startup via Zod (`src/config/environment.ts`). Wildcard `CORS_ORIGINS=*` is rejected when `NODE_ENV=production`.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | `development` \| `test` \| `production` |
| `PORT` / `HOST` | `8082` / `0.0.0.0` | HTTP + Socket.IO bind address |
| `MONGODB_URI` | `mongodb://localhost:27017/kubepulse` | MongoDB connection string |
| `MONGODB_CONNECT_TIMEOUT_MS` | `5000` | Initial/retry connection timeout |
| `MONGODB_BUFFER_MAX_SIZE` | `500` | Bounded in-memory write buffer while DB offline |
| `MONGODB_RETRY_INTERVAL_MS` | `5000` | Background reconnect interval |
| `MONGODB_REQUIRE_FOR_READINESS` | `false` | `false` allows degraded monitoring readiness without MongoDB |
| `KUBERNETES_NAMESPACE` | `kubepulse` | Target watch namespace |
| `VICTIM_SERVICE_SELECTOR` | `app=victim-service` | Target workload selector |
| `CHAOS_ENGINE_SELECTOR` | `app=chaos-engine` | Platform workload selector |
| `VICTIM_DEPLOYMENT_NAME` | `victim-service` | Parent Deployment used for recovery gate |
| `CHAOS_ENGINE_DEPLOYMENT_NAME` | `chaos-engine` | Platform Deployment tracked in snapshots |
| `KUBERNETES_WATCH_RECONNECT_BASE_MS` | `1000` | Initial watch retry backoff |
| `KUBERNETES_WATCH_RECONNECT_MAX_MS` | `30000` | Max watch retry backoff cap |
| `KUBERNETES_RECONCILIATION_INTERVAL_MS` | `60000` | Periodic snapshot resync interval |
| `INCIDENT_RECOVERY_TIMEOUT_MS` | `120000` | Timeout before `TIMED_OUT` transition |
| `INCIDENT_DETECTION_WINDOW_MS` | `30000` | Correlation window for events/experiments |
| `INCIDENT_RESTART_DELTA_THRESHOLD` | `1` | Restart delta needed for disruption incident |
| `SNAPSHOT_RETENTION_DAYS` | `7` | TTL retention for `pod_snapshots` |
| `EVENT_RETENTION_DAYS` | `7` | TTL retention for `kubernetes_events` |
| `CHAOS_ENGINE_URL` | `http://chaos-engine:8081` | Optional read-only Chaos Engine base URL |
| `CHAOS_ENGINE_TIMEOUT_MS` | `2000` | Read-only correlation request timeout |
| `CORS_ORIGINS` | `http://localhost:5173,http://localhost:3000` | Allowed HTTP/Socket.IO origins |
| `LOG_LEVEL` | `info` | Pino structured log level |

---

## Documentation Index

- Architecture & Data Flows: [`docs/PHASE_3_ARCHITECTURE.md`](../docs/PHASE_3_ARCHITECTURE.md)
- REST & Socket.IO Contract: [`docs/PHASE_3_API.md`](../docs/PHASE_3_API.md)
- Incident Lifecycle & Recovery Math: [`docs/PHASE_3_INCIDENT_LIFECYCLE.md`](../docs/PHASE_3_INCIDENT_LIFECYCLE.md)
- Docker, MongoDB & Kubernetes Deployment: [`docs/PHASE_3_DEPLOYMENT.md`](../docs/PHASE_3_DEPLOYMENT.md)
- Verification & E2E Evidence: [`docs/PHASE_3_TESTING.md`](../docs/PHASE_3_TESTING.md)
