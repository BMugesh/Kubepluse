# Phase 3 Verification & Test Evidence

This document records **only actually executed tests, commands, and measured outcomes** against the `telemetry-hub` codebase and live local Minikube cluster. In-cluster Docker Hub image builds (`telemetry-hub:1.0.0`, `mongo:7`) encountered the sandbox TLS proxy block noted under *Environment Limitations & Pending Host Steps* and are clearly separated from verified runs.

---

## 1. Automated TypeScript Build & Vitest Suite

- **Command:** `npm run typecheck`, `npm run build`, `npm test` (inside `telemetry-hub/` with `MONGOMS_SYSTEM_BINARY=$env:USERPROFILE\.cache\mongodb-binaries\mongod-7.0.16.exe`)
- **Result:** **7 passed (7 test files), 18 passed (18 tests), 0 failed, 0 skipped, 0 Mongoose warnings** (`Duration: 3.92s`)

| Test File | Scope Covered | Result |
| :--- | :--- | :--- |
| `tests/unit/pod-discovery.test.ts` | Label selector matching, `Running` vs `Ready` (`status.conditions[type=Ready]`), `Terminating`, `Deleted`, ReplicaSet/Deployment backfill | 3/3 passed |
| `tests/unit/recovery-and-correlation.test.ts` | Ownership-based replacement correlation, pre-existing baseline exclusion, multi-condition recovery gate (rejects pre-Ready replacement & incomplete replicas), negative-duration guard & MTTR average excluding incomplete incidents | 4/4 passed |
| `tests/unit/incident-detection.test.ts` | `Terminating` + `Deleted` deduplication into one incident, non-zero container restart disruption + `TIMED_OUT` handling, causal event ordering (`created` before `updated`/`recovered`) under overlapping async Chaos correlation | 3/3 passed |
| `tests/unit/kubernetes-watcher.test.ts` | HTTP `410` watch expiry -> resource relist -> reconnect; periodic snapshot reconciliation recovering missed Pod deletion | 2/2 passed |
| `tests/unit/persistence-buffering.test.ts` | Bounded FIFO queue while MongoDB offline (`bufferedWrites`, overflow `droppedWrites`), zero snapshot deduplication, auto-flush on DB recovery | 3/3 passed |
| `tests/integration/api-and-socket.test.ts` | Express REST validation/responses (`/health`, `/health/ready`, `/pods`, `/incidents`, `/metrics`), Socket.IO `cluster:snapshot`, `pod:delete` read-only rejection (`READ_ONLY_SOCKET`), live lifecycle broadcast | 2/2 passed |
| `tests/integration/mongodb-persistence.test.ts` | Real `mongod` v7.0.16 integration: `incidents` & `kubernetes_events` idempotent upserts, `pod_snapshots` deduplication, TTL index inspection (`kubernetes_events`, `pod_snapshots`), no TTL on `incidents`, disconnect buffer & reconnect flush | 1/1 passed |

---

## 2. Kubernetes Manifest & Least-Privilege RBAC Validation

- `kubectl kustomize k8s`: exited `0` (`531` rendered lines covering Phases 1, 2, and 3).
- `kubectl apply -f k8s/telemetry-hub-rbac.yaml`: created `ServiceAccount/telemetry-hub`, `Role/telemetry-hub`, and `RoleBinding/telemetry-hub` in namespace `kubepulse`.
- **Verified `kubectl auth can-i` Matrix (`--as=system:serviceaccount:kubepulse:telemetry-hub`):**

| Check | Expected | Observed |
| :--- | :--- | :--- |
| `get`, `list`, `watch` on `pods` (`-n kubepulse`) | `yes` | `yes` |
| `get`, `list`, `watch` on `deployments` (`-n kubepulse`) | `yes` | `yes` |
| `get`, `list`, `watch` on `replicasets` (`-n kubepulse`) | `yes` | `yes` |
| `get`, `list`, `watch` on `events` (`-n kubepulse`) | `yes` | `yes` |
| `delete` pods (`-n kubepulse`) | `no` | `no` |
| `create` pods (`-n kubepulse`) | `no` | `no` |
| `patch` pods (`-n kubepulse`) | `no` | `no` |
| `update` deployments (`-n kubepulse`) | `no` | `no` |
| `delete` deployments (`-n kubepulse`) | `no` | `no` |
| `get` secrets (`-n kubepulse`) | `no` | `no` |
| `list` pods (`-n default`) | `no` | `no` |

All 11 Phase 1, Phase 2, and Phase 3 `.ps1` scripts under `scripts/` also passed `[System.Management.Automation.Language.Parser]::ParseFile`.

---

## 3. Live Minikube + MongoDB + Socket.IO End-to-End Verification

Executed `telemetry-hub` (`node dist/server.js`, port `8082`) connected to Minikube kubeconfig context `minikube`, local `mongod` `v7.0.16` (`127.0.0.1:27017`), and live in-cluster `chaos-engine` (`kubectl port-forward -n kubepulse svc/chaos-engine 18081:8081`).

### A. Telemetry Verification (`scripts/verify-telemetry-hub.ps1 -LocalPort 8082 -UseLocalHub`)

- **10/10 Checks PASSED (`RESULT: PASS`):** Kubernetes API reachable, Read-only RBAC verified, `/api/telemetry/health` (`status=UP`, `watchStatus=ACTIVE`, `watches=replicasets,deployments,pods,events`), MongoDB connected, `/api/telemetry/health/ready` (`READY`), `/api/telemetry/pods?deployment=victim-service` (`found=3`), `/api/telemetry/incidents`, `/api/telemetry/metrics`, `/api/telemetry/events`, and `/socket.io/` Engine.IO handshake (`HTTP 200`).

### B. Live Chaos Disruption -> Telemetry Detection -> Recovery -> MongoDB Persistence (`scripts/run-telemetry-test.ps1 -UseLocalServices`)

- **Chaos Engine Trigger:** `POST http://127.0.0.1:18081/api/chaos/kill-pod`
  - **Experiment ID:** `0c91dff0-8862-4372-8913-306c931e878a`
  - **Original Victim Pod:** `victim-service-6c44cf5789-q7qts` (`5e3402b5-bb3e-46bc-9f5b-fe5283b52a65`)
- **Telemetry Hub Observation:**
  - **Incident ID:** `inc-d18b3897-a603-4769-9512-ac2d63ad1ac7`
  - **Progression Observed:** `DETECTED` -> `INVESTIGATING` -> `RECOVERING` (replacement `victim-service-6c44cf5789-pqgxm`, UID `4870e340-3acc-4b92-8915-723589fbd101`) -> `RECOVERED`
  - **Observed Recovery Time:** `27688 ms`
  - **Correlated Experiment ID:** `0c91dff0-8862-4372-8913-306c931e878a`
  - **Correlated Kubernetes Events:** `8` events persisted and linked (`/api/telemetry/incidents/inc-d18b3897-a603-4769-9512-ac2d63ad1ac7/events`)
  - **Deployment Restoration:** `3/3 Ready` (`victim-service-6c44cf5789-gmtc2`, `victim-service-6c44cf5789-lfgcl`, `victim-service-6c44cf5789-pqgxm`)
  - **Metrics Endpoint (`/api/telemetry/metrics`):** `totalIncidents=1`, `recoveredIncidents=1`, `failedIncidents=0`, `timedOutIncidents=0`, `mttrMs=27688`, `recoverySuccessRate=100`

### C. Live Socket.IO Stream Verification

Real `socket.io-client` connection recorded exact causal event ordering:
1. `cluster:snapshot` immediately on connect (`victimPodCount=3`, `chaosPodCount=1`, `desiredReplicaCount=3`, `readyReplicaCount=3`, `mongoConnected=true`, `watchStatus=ACTIVE`)
2. `telemetry:error` (`READ_ONLY_SOCKET`) upon client-emitted `pod:delete`
3. `incident:created` (`DETECTED`) -> `incident:updated` (`INVESTIGATING`, linked `relatedExperimentId`) -> `pod:updated` (`Terminating`) -> `incident:updated` (`RECOVERING`, `pqgxm`) -> `pod:added` (`pqgxm` `Pending`) -> `pod:updated` (`Not Ready`) -> `pod:deleted` (`q7qts`) -> `pod:updated` (`pqgxm` `Ready`) -> `incident:recovered` (`RECOVERED`, `observedRecoveryTimeMs: 27688`) + `metrics:updated`

### D. Persistence Across Telemetry Hub Restart

- Stopped `telemetry-hub` (`Run 1`), launched fresh process (`Run 2`) against the same `mongod` (`mongodb://127.0.0.1:27017/kubepulse`).
- `GET /api/telemetry/incidents` returned `source=mongodb, total=1`, and `GET /api/telemetry/incidents/inc-d18b3897-a603-4769-9512-ac2d63ad1ac7` returned `status=RECOVERED, observedRecoveryTimeMs=27688` (`mttrMs=27688`).

### E. Phase 1 & Phase 2 Regression Verification

Executed after Phase 3 testing:
- `scripts/verify.ps1`: **13/13 checks PASSED (`RESULT: PASS`)**
- `scripts/verify-chaos-engine.ps1`: **10/10 checks PASSED (`RESULT: PASS`)**

---

## 4. Environment Limitations & Pending Host Steps

Inside the agent sandbox, `docker build -t telemetry-hub:1.0.0 telemetry-hub` failed with:

```text
failed to fetch anonymous token: Get "https://auth.docker.io/token?scope=repository%3Alibrary%2Fnode%3Apull&service=registry.docker.io": tls: failed to verify certificate: x509: certificate signed by unknown authority
```

Consequently, Docker image build (`telemetry-hub:1.0.0`), Docker Hub `mongo:7` image pull, and in-cluster Pod rollout were **not** executed from inside the sandbox proxy. Run these commands from your host PowerShell terminal (outside the proxy) to complete in-cluster Pod deployment:

```powershell
.\scripts\deploy-telemetry-hub.ps1
.\scripts\verify-telemetry-hub.ps1
.\scripts\run-telemetry-test.ps1
```
