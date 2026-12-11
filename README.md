# Healix — Autonomous Kubernetes Observability, Chaos Engineering & Self-Healing Platform

> **Healix** (built on the `kubepulse` Kubernetes control-plane namespace) is a full-stack, closed-loop Kubernetes resilience platform that deliberately injects controlled faults, observes live cluster telemetry, classifies failures across 11 categories, executes policy-gated remediations, independently verifies recovery against live Kubernetes APIs, and audits every outcome in MongoDB.

---

## Dashboard Screenshots

### 1. Cluster Overview & 3D Topology
Live cluster health, KPI strip, 3D WebGL cluster topology, `metrics.k8s.io` CPU/Memory telemetry, and real-time self-healing status.

![Healix Overview Dashboard](docs/screenshots/healix-overview.png)

### 2. Autonomous Self-Healing Center (6-Stage Pipeline)
Policy Engine controls (`Auto-Heal`, `Auto-Rollback`, bounded retries & cooldowns) paired with the interactive `DETECT → UNDERSTAND → DECIDE → FIX → VERIFY → LEARN` pipeline and live Kubernetes evidence.

![Healix Autonomous Self-Healing Center](docs/screenshots/healix-self-healing-center.png)

### 3. Chaos Experiments & CNI Capability Matrix
Controlled fault injection (`POD_TERMINATION`, `REPLICA_DISRUPTION`, `CONTAINER_FAILURE`, `POD_RESTART`, `CPU_STRESS`, `MEMORY_STRESS`, `AVAILABILITY_DISRUPTION`), telemetry correlation, and honest `NETWORK_DISRUPTION` (`501`) CNI boundary reporting.

![Healix Chaos Experiments](docs/screenshots/healix-chaos-experiments.png)

### 4. Recovery Audit History
Chronological remediation ledger separating **Verified Succeeded**, **Failed / Timed Out**, and **Escalated Safely** outcomes with before-and-after Kubernetes state snapshots.

![Healix Recovery Audit History](docs/screenshots/healix-recovery-history.png)

---

## Full System Architecture

Healix connects four independently deployable microservices, a MongoDB StatefulSet, and a 10-page React control-plane dashboard over Kubernetes (`minikube`, namespaces `kubepulse` and `kubepulse-test`).

```mermaid
flowchart TB
    UI["Healix Dashboard<br/>React 19 + TypeScript + Three.js<br/>(:5173 dev / :8080 Nginx)"]

    subgraph Services["Control-Plane Microservices (ns: kubepulse)"]
        TH["telemetry-hub (:8082)<br/>Node.js 22 / TypeScript / Express 5<br/>K8s Watch + metrics.k8s.io + 11-Category Classifier<br/>Socket.IO Gateway (Read-Only RBAC)"]
        CE["chaos-engine (:8081)<br/>Java 21 / Spring Boot 3 / Fabric8 7.9<br/>Multi-Mode Chaos & Safety Policies"]
        RE["remediation-engine (:8083)<br/>Node.js 22 / TypeScript / Express 5<br/>PolicyEngine + K8sRemediator + RecoveryVerifier"]
    end

    DB[("MongoDB StatefulSet (:27017)<br/>incidents · failures · remediations · events")]
    VS["victim-service (:8080)<br/>Java 21 / Spring Boot 3 (3 Replicas)<br/>Actuator Liveness & Readiness Probes"]
    K8S[("Kubernetes API Server<br/>Pods · Deployments · ReplicaSets<br/>Events · Nodes · metrics.k8s.io")]

    UI -->|HTTP / Socket.IO| TH
    UI -->|HTTP| CE
    UI -->|HTTP| RE

    TH -->|Watch / List Read-Only| K8S
    TH -->|HTTP Probe| VS
    TH -->|Read Experiments| CE
    TH -->|Persist + Bounded Buffer| DB

    RE -->|Socket.IO + Poll Failures| TH
    RE -->|Scoped Mutations & Verify| K8S
    RE -->|Audit Executions| DB

    CE -->|Scoped Pod/Deployment Chaos| K8S
    K8S -->|Schedules & Probes| VS
```

### Component Responsibilities & Ports

| Component | Runtime & Port | Responsibility | Security Posture |
| :--- | :--- | :--- | :--- |
| **`victim-service`** | Java 21 / Spring Boot 3 (`8080`) | Target 3-replica workload with `/api/info`, `/api/hello`, `/api/status`, and Actuator `/actuator/health/{liveness,readiness}` probes | Non-root container (`UID 10001`), ClusterIP routing |
| **`chaos-engine`** | Java 21 / Spring Boot 3 / Fabric8 `7.9.0` (`8081`) | Controlled chaos injection (`/api/chaos/kill-pod` + multi-mode `/api/chaos/scenarios`) with pre-flight replica checks and `System.nanoTime()` recovery tracking | Namespace-scoped RBAC (`kubepulse`, `kubepulse-test`), blocks system namespaces & protected deployments (`403`), requires `confirmDestructive=true`, rejects `NETWORK_DISRUPTION` on `kindnet` (`501`) |
| **`telemetry-hub`** | Node.js 22 / TypeScript / Express 5 (`8082`) | Independent K8s Watch/Reconcile stream (`pods`, `deployments`, `replicasets`, `events`, `nodes`, `namespaces`), `metrics.k8s.io` telemetry, HTTP health probing, 11-category failure classifier, MTTR analytics, and Socket.IO gateway | Strictly **read-only RBAC** (zero Secrets or Pod delete/patch permissions); bounded in-memory buffer (`500` records) if MongoDB disconnects |
| **`remediation-engine`** | Node.js 22 / TypeScript / Express 5 (`8083`) | Subscribes to Telemetry Hub (`failure:detected`, `failure:updated`, `failure:resolved` + fallback polling), enforces PolicyEngine guardrails, executes K8s fixes with `409 Conflict` retries, and independently verifies recovery | Namespace-scoped RBAC (`kubepulse`, `kubepulse-test`), refuses bare unmanaged pods and protected control-plane deployments, optional `X-KubePulse-Token` auth |
| **`mongodb`** | MongoDB 7 StatefulSet (`27017`) | Persists `incidents`, `failures`, `remediations`, TTL-managed `kubernetes_events`, and change-only `pod_snapshots` | PersistentVolumeClaim-backed `StatefulSet` (`mongodb-0`) |
| **`dashboard`** | React 19 / TypeScript / Vite (`5173` dev, `8080` Nginx) | 10-page operational UI: Overview (3D topology), Self-Healing Center, Cluster Monitoring, Workloads, Incidents, Chaos Experiments, Recovery History, Telemetry & Analytics, Settings, Documentation | Unprivileged Nginx container (`101:101`), `automountServiceAccountToken: false` |

---

## 6-Stage Autonomous Self-Healing Lifecycle

Every detected disruption flows through a verifiable, non-synthetic six-stage loop:

| Stage | Owner | Behavior |
| :--- | :--- | :--- |
| **01 · DETECT** | `telemetry-hub` | Watches Pods, Deployments, ReplicaSets, Events, Nodes, `metrics.k8s.io`, and HTTP probes; classifies 11 failure categories with 60s startup grace protection and deduplication. |
| **02 · UNDERSTAND** | `telemetry-hub` | Captures container waiting reasons, OOM exit codes (`137`), replica baselines, Kubernetes Warning events, and active Chaos experiment correlation. |
| **03 · DECIDE** | `remediation-engine` | Evaluates `Auto-Heal` state, namespace allowlists, protected control-plane exclusions, anti-loop cooldowns (`30s`), and bounded retry budgets (`maxRetries: 2`), choosing a strategy or `ESCALATE_UNRECOVERABLE`. |
| **04 · FIX** | `remediation-engine` | Captures `beforeState` snapshot and executes a scoped Kubernetes operation (`RECREATE_UNHEALTHY_POD`, `RESTORE_DEPLOYMENT_REPLICAS`, `ROLLOUT_RESTART_DEPLOYMENT`, or `ROLLBACK_DEPLOYMENT`) with `409 Conflict` retries. |
| **05 · VERIFY** | `remediation-engine` | Independently polls live Kubernetes Pods and Deployments until replacement readiness and desired replica counts hold simultaneously (or marks `FAILED` on timeout — never fakes success). |
| **06 · LEARN** | MongoDB Audit | Persists full `beforeState` / `afterState` snapshots, recovery duration, verification summary, and retry history to prevent recurrence loops. |

### 11-Category Failure Classifier & Policy Matrix

| Failure Category | Default Remediation Strategy |
| :--- | :--- |
| `DEPLOYMENT_REPLICA_MISMATCH` | `RESTORE_DEPLOYMENT_REPLICAS` (or `ROLLBACK_DEPLOYMENT`) |
| `CRASH_LOOP_BACKOFF` | `RECREATE_UNHEALTHY_POD` |
| `OOM_KILLED` | `RECREATE_UNHEALTHY_POD` |
| `RESTART_SPIKE` | `RECREATE_UNHEALTHY_POD` |
| `POD_READINESS_FAILURE` | `RECREATE_UNHEALTHY_POD` / `ROLLBACK_DEPLOYMENT` |
| `APP_HEALTH_CHECK_FAILURE` | `ROLLOUT_RESTART_DEPLOYMENT` |
| `POD_DELETED` | `MONITOR_ONLY` (ReplicaSet reconciles natively) |
| `IMAGE_PULL_BACKOFF` | `ESCALATE_UNRECOVERABLE` (Registry / image tag issue) |
| `NODE_NOT_READY` | `ESCALATE_UNRECOVERABLE` (Operator intervention required) |
| `HIGH_CPU_UTILIZATION` | `ESCALATE_UNRECOVERABLE` (Capacity alert) |
| `HIGH_MEMORY_UTILIZATION` | `ESCALATE_UNRECOVERABLE` (Capacity alert) |

---

## Security & Least-Privilege RBAC

- **Read-Only Observability (`k8s/telemetry-hub-rbac.yaml`):** Grants `get`, `list`, `watch` on `pods`, `deployments`, `replicasets`, `events` in `kubepulse` / `kubepulse-test` and cluster-wide read-only access to `nodes`, `namespaces`, and `metrics.k8s.io`. Zero `secrets` or write access.
- **Protected Control Plane:** `chaos-engine`, `telemetry-hub`, `remediation-engine`, `mongodb`, and `kubepulse-dashboard` are protected from autonomous mutation and chaos injection (`403 Forbidden` in Chaos Engine; `ESCALATED` in Remediation Engine).
- **System Namespace Blocking:** `kube-system`, `kube-public`, `kube-node-lease`, and `default` are strictly blocked.
- **Honest CNI Boundary:** On Minikube's default `kindnet` CNI (which does not enforce `NetworkPolicy`), `NETWORK_DISRUPTION` explicitly returns `501 Not Implemented` and is disabled in the UI rather than faking packet loss.
- **Operator Token Guard:** Policy updates, manual remediation triggers, and chaos execution support session-scoped `X-KubePulse-Token` authentication when `OPERATOR_AUTH_TOKEN` / `CHAOS_PHASE4_OPERATOR_TOKEN` is configured.

---

## Repository Structure

```text
Kubepluse/
├── victim-service/         # Target Spring Boot 3 / Java 21 microservice (:8080)
├── chaos-engine/           # Java 21 / Fabric8 Chaos Engine (:8081)
├── telemetry-hub/          # TypeScript / Express 5 / Socket.IO Telemetry Hub (:8082)
├── remediation-engine/     # TypeScript / Express 5 Autonomous Remediation Engine (:8083)
├── dashboard/              # React 19 / TypeScript / Vite / Three.js Control Plane (:5173 / :8080)
├── k8s/                    # Kustomize manifests, RBAC Roles/Bindings, Deployments, Services, MongoDB StatefulSet
├── scripts/                # PowerShell automation for cluster setup, deploy, verification, E2E & cleanup
└── docs/                   # Phase 1–4 architecture, API, testing docs & screenshots/
```

---

## Technology Stack

- **Backend Microservices:** Java 21 LTS, Spring Boot 3.5, Fabric8 Kubernetes Client `7.9.0`, Node.js 22+, TypeScript, Express 5, `@kubernetes/client-node`, Zod, Pino
- **Data & Real-Time Streaming:** MongoDB 7 (`StatefulSet`), Mongoose 9, Socket.IO 4
- **Frontend Dashboard:** React 19, TypeScript, Vite 6, Three.js (3D Cluster Topology), Lucide Icons
- **Containers & Orchestration:** Docker (multi-stage non-root images), Kubernetes (Minikube), Kustomize, least-privilege RBAC, `metrics.k8s.io`
- **Testing:** JUnit 5, Spring MockMvc, Fabric8 `kubernetes-server-mock`, Vitest, Supertest, `mongodb-memory-server`, React Testing Library

---

## REST & Socket.IO API Summary

| Service | Base Path | Key Endpoints |
| :--- | :--- | :--- |
| **Victim Service** (`:8080`) | `/` | `GET /api/info`, `GET /api/hello`, `GET /api/status`, `GET /actuator/health/{liveness,readiness}` |
| **Chaos Engine** (`:8081`) | `/api/chaos` | `GET /health`, `GET /pods`, `POST /kill-pod`, `GET /experiments`, `GET /scenarios/capabilities`, `GET/POST /scenarios`, `POST /scenarios/{id}/{cancel,cleanup}` |
| **Telemetry Hub** (`:8082`) | `/api/telemetry` | `GET /health`, `GET /pods`, `GET /deployments`, `GET /nodes`, `GET /namespaces`, `GET /resources`, `GET /metrics`, `GET /failures`, `GET /incidents`, `GET /events`, `GET /remediations`, Socket.IO `/socket.io` |
| **Remediation Engine** (`:8083`) | `/api/remediation` | `GET /health`, `GET/PUT /policies`, `GET /executions`, `GET /executions/:remediationId`, `POST /trigger` |

---

## Quick Start & Deployment

### Prerequisites
- **Java 21 LTS**, **Node.js 22+**, **Docker Desktop**, **Minikube**, **kubectl**

### 1. Bootstrap Minikube Cluster
```powershell
.\scripts\setup.ps1
```

### 2. Deploy Full Stack to Kubernetes
Deploy all namespaces, MongoDB, RBAC policies, backend services, and the dashboard via Kustomize:
```powershell
.\scripts\deploy-phase4.ps1
```
*(Individual phase deployment scripts are also available in [scripts/](scripts/).)*

### 3. Run Locally Against Minikube (Development Mode)
Start each service in its own terminal (with `MONGODB_URI` pointing to local or port-forwarded MongoDB):

```powershell
# Terminal 1 — Chaos Engine (:8081)
cd chaos-engine; .\mvnw.cmd spring-boot:run

# Terminal 2 — Telemetry Hub (:8082)
cd telemetry-hub; npm install; npm run dev

# Terminal 3 — Remediation Engine (:8083)
cd remediation-engine; npm install; npm run dev

# Terminal 4 — Healix Dashboard (:5173)
cd dashboard; npm install; npm run dev
```

Open **http://localhost:5173** in your browser.

---

## Automated Testing & Verification

### Run Service Test Suites
| Module | Command | Coverage |
| :--- | :--- | :--- |
| `victim-service` | `cd victim-service; .\mvnw.cmd test` | 12 JUnit / `@SpringBootTest` tests |
| `chaos-engine` | `cd chaos-engine; .\mvnw.cmd test` | 19 JUnit / MockMvc / Fabric8 mock tests |
| `telemetry-hub` | `cd telemetry-hub; npm test` | 23 Vitest / Supertest / `mongodb-memory-server` tests |
| `remediation-engine` | `cd remediation-engine; npm test` | 7 Vitest policy, K8s retry & verifier tests |
| `dashboard` | `cd dashboard; npm test` | 8 Vitest / React Testing Library tests |

### Live Cluster Verification Scripts
```powershell
# Verify RBAC, Kustomize, Metrics API, Chaos capabilities, Telemetry & Remediation health
.\scripts\verify-phase4.ps1 -UseLocalStack

# Execute live Minikube end-to-end resilience scenarios in isolated namespace kubepulse-test
.\scripts\run-phase4-e2e.ps1
```

---

## Detailed Documentation

- [Architecture & API Reference (Phase 4)](docs/PHASE_4_ARCHITECTURE.md)
- [Self-Healing Policy & Verification Design](docs/PHASE_4_SELF_HEALING.md)
- [Phase 4 Testing & Live E2E Evidence](docs/PHASE_4_TESTING.md)
- [Telemetry Hub Architecture](docs/PHASE_3_ARCHITECTURE.md) & [Incident Lifecycle](docs/PHASE_3_INCIDENT_LIFECYCLE.md)
- [Chaos Engine Architecture & Safety](docs/phase-2-chaos-engine.md)
- [Service Guides](dashboard/README.md) · [Telemetry Hub](telemetry-hub/README.md) · [Remediation Engine](remediation-engine/README.md)

---

## Cleanup

Remove project namespaces and Kubernetes resources (keeps Minikube intact):
```powershell
.\scripts\cleanup.ps1
```
Delete the Minikube cluster as well:
```powershell
.\scripts\cleanup.ps1 -DeleteCluster
```
