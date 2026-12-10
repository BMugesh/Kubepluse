# Phase 3 Deployment Guide — Docker, MongoDB & Minikube

## 1. Multi-Stage Docker Image (`telemetry-hub:1.0.0`)

`telemetry-hub/Dockerfile` builds a lightweight production runtime image:

- **Stage 1 (`builder`, `node:22-alpine`):** Installs dependencies with `MONGOMS_DISABLE_POSTINSTALL=1` and compiles TypeScript (`npm run build` -> `dist/`).
- **Stage 2 (runtime, `node:22-alpine`):** Creates non-root system user `kubepulse` (`10001:10001`), installs `--omit=dev` production dependencies only, copies `dist/`, sets `USER 10001:10001`, exposes `8082`, configures an HTTP `HEALTHCHECK` against `/api/telemetry/health/live`, and runs `node dist/server.js`.

Build and run standalone Docker container locally (connecting to a local MongoDB instance and Minikube):

```powershell
docker build -t telemetry-hub:1.0.0 ./telemetry-hub
```

---

## 2. MongoDB Topology Options

Keep MongoDB decoupled from the Telemetry Hub process so database restarts do not kill live cluster monitoring.

### Option A: Local Docker MongoDB (for Host / Local Dev Testing)

```powershell
docker run -d --name kubepulse-mongo -p 27017:27017 -v kubepulse_mongo_data:/data/db mongo:7
```

Then point `telemetry-hub` to `MONGODB_URI=mongodb://localhost:27017/kubepulse`.

### Option B: Dedicated In-Cluster StatefulSet (`k8s/mongodb-statefulset.yaml`)

Inside Minikube, `k8s/mongodb-statefulset.yaml` deploys:
- Headless/ClusterIP `Service/mongodb` (`27017/TCP`) in namespace `kubepulse`
- `StatefulSet/mongodb` (`mongo:7`, 1 replica, resource requests `100m CPU / 256Mi`, limits `500m CPU / 512Mi`, `mongosh` exec probes)
- `PersistentVolumeClaim` template (`1Gi`, `ReadWriteOnce`)

> **Local Minikube Limitation:** Minikube provisions a single-node hostPath storage class (`standard`). Data persists across Pod restarts and rollout replacements within the same Minikube VM, but deleting the Minikube cluster destroys the backing volume. Production clusters should use managed replica sets with multi-zone storage classes.

---

## 3. Kubernetes Least-Privilege RBAC (`k8s/telemetry-hub-rbac.yaml`)

- **ServiceAccount:** `telemetry-hub` (`kubepulse` namespace)
- **Role / RoleBinding:** Scoped strictly to `kubepulse`:
  - `""` (`pods`, `events`): `get`, `list`, `watch`
  - `apps` (`deployments`, `replicasets`): `get`, `list`, `watch`
- Explicitly denies `delete`, `create`, `patch`, `update`, `secrets`, `cluster-admin`, wildcards, and cross-namespace listing.

---

## 4. PowerShell Deployment & Operations Scripts

All Phase 3 automation lives in `scripts/`:

| Script | Parameters | What It Does |
| :--- | :--- | :--- |
| `scripts/deploy-telemetry-hub.ps1` | `[-SkipTests] [-SkipDockerBuild] [-SkipMongoDeployment]` | Validates Docker/Minikube/kubectl, runs `typecheck` + `vitest`, builds `telemetry-hub:1.0.0`, loads into Minikube, applies RBAC, deploys MongoDB StatefulSet, deploys `telemetry-hub`, waits for rollout |
| `scripts/verify-telemetry-hub.ps1` | `[-LocalPort 18082] [-UseLocalHub]` | Verifies K8s connectivity, RBAC (`can-i`), Deployment/Pod/Service, REST `/health`, `/health/live`, `/health/ready`, `/pods`, `/incidents`, `/metrics`, `/events`, and Socket.IO `/socket.io/` handshake; outputs formatted PASS/FAIL table |
| `scripts/run-telemetry-test.ps1` | `[-ChaosPort 18081] [-TelemetryPort 18082] [-TimeoutSeconds 90] [-UseLocalServices]` | Confirms `3/3` healthy `victim-service`, triggers `POST /api/chaos/kill-pod` on `chaos-engine`, verifies `telemetry-hub` detects incident, tracks replacement readiness, computes `observedRecoveryTimeMs`, correlates `relatedExperimentId`, updates `/metrics`, and stores incident in MongoDB |
| `scripts/cleanup-telemetry-hub.ps1` | `[-Force]` | Removes `telemetry-hub` Service, Deployment, and RBAC cleanly while preserving `victim-service`, `chaos-engine`, `kubepulse` namespace, and MongoDB PersistentVolume data |
