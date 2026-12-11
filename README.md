# KubePulse — Kubernetes Self-Healing & Java Chaos Engine

## 1. Project Introduction

**KubePulse** is a self-healing chaos engineering and live incident response platform designed to deliberately introduce controlled failures into distributed systems, observe system behaviour, measure recovery time, and verify infrastructure resilience.

- **Phase 1 (Complete):** Foundational target microservice (`victim-service`), Docker packaging, 3-replica Kubernetes deployment in `kubepulse`, health probes, ClusterIP routing, and manual self-healing verification.
- **Phase 2 (Complete & Verified In-Cluster):** Standalone Java **`chaos-engine`** microservice using the Fabric8 Kubernetes Client to discover target pods, enforce safety policies, trigger controlled pod deletion via REST API, track replacement readiness, and measure recovery time (`System.nanoTime()`).

> **Future Phases (Not Implemented Yet):** Node.js telemetry hub, MongoDB incident persistence, Socket.io streaming, React dashboard, CPU/network chaos, and Jenkins CI/CD resilience gates.

---

## 2. Problem Statement

Modern microservices run inside orchestrated containers across distributed clusters. When an application container crashes or a pod is terminated unexpectedly, engineering teams need confidence—before production incidents occur—that:

1. Health probes accurately distinguish healthy instances from failing or unready ones.
2. Kubernetes automatically replaces failed pods without manual operator intervention.
3. Service routing continues delivering traffic to healthy replicas while replacement pods initialize.

Phase 1 builds and verifies this self-healing baseline locally.

---

## 3. Phase 1 Objectives

Phase 1 delivers and validates:

1. A lightweight Spring Boot 3 microservice (`victim-service`) compiled for Java 21 LTS.
2. A production-oriented, multi-stage Docker image running as a non-root user.
3. Three `victim-service` replicas deployed in a dedicated Kubernetes namespace (`kubepulse`).
4. `ClusterIP` Service-based access routing traffic across healthy pods.
5. Spring Boot Actuator liveness (`/actuator/health/liveness`) and readiness (`/actuator/health/readiness`) probes wired into Kubernetes.
6. Demonstrated Kubernetes self-healing when an active pod is intentionally deleted.
7. Maintained application availability during recovery through surviving replicas.

---

## 4. Technology Stack

| Layer | Technology (Phase 1 & Phase 2) |
| :--- | :--- |
| Language & Runtime | Java 21 LTS (Eclipse Temurin in Docker; compiled with `--release 21`) |
| Microservice Framework | Spring Boot 3.5.16 (`spring-boot-starter-web`, `spring-boot-starter-actuator`, `spring-boot-starter-validation`) |
| Kubernetes Integration | Fabric8 Kubernetes Client `7.9.0` & `kubernetes-server-mock` |
| Build Tool | Apache Maven (`3.9.16` via included Maven Wrapper `mvnw.cmd` / `mvnw`) |
| Containerization | Docker Desktop (`victim-service:1.0.0`, `chaos-engine:1.0.0`, multi-stage `eclipse-temurin:21-jre-alpine`) |
| Orchestration | Kubernetes via Minikube (Docker driver), `kubectl`, Kustomize, least-privilege RBAC |
| Automation | Windows PowerShell (`setup.ps1`, `deploy.ps1`, `verify.ps1`, `deploy-chaos-engine.ps1`, `verify-chaos-engine.ps1`, `run-chaos-experiment.ps1`, `cleanup.ps1`) |

> **Future Phases:** Node.js + Socket.io telemetry, MongoDB incident persistence, React dashboard, and Jenkins resilience gates.

---

## 5. Architecture Overview

```
Local Client / kubectl port-forward
        │
        ▼
ClusterIP Service: victim-service (port 80 -> targetPort 8080)
        │
        ├──► Pod 1 (victim-service-xxxxx)  [Readiness + Liveness Probes]
        ├──► Pod 2 (victim-service-yyyyy)  [Readiness + Liveness Probes]
        └──► Pod 3 (victim-service-zzzzz)  [Readiness + Liveness Probes]
                ▲
                │ reconciles desired count = 3
        ReplicaSet  ◄── managed by ──  Deployment (victim-service, ns: kubepulse)
```

For a deeper explanation of how Docker, Deployments, ReplicaSets, Pods, Probes, and Services interact—and how future phases plug into this layout—see [docs/architecture.md](docs/architecture.md).

---

## 6. Repository Structure

```text
Kubepluse/
├── victim-service/                 # Phase 1 target microservice (:8080)
│   ├── src/...
│   ├── .dockerignore
│   ├── Dockerfile
│   ├── mvnw / mvnw.cmd
│   └── pom.xml
├── chaos-engine/                   # Phase 2 Java Chaos Engine (:8081)
│   ├── src/main/java/com/kubepulse/chaos/
│   │   ├── ChaosEngineApplication.java
│   │   ├── config/ (KubernetesConfig, TargetProperties, ChaosProperties)
│   │   ├── controller/ChaosController.java
│   │   ├── dto/ (ChaosRequest, ChaosResponse, ChaosHealthResponse, PodInfo, PodDiscoveryResponse, ExperimentResult, ErrorResponse)
│   │   ├── exception/ (ChaosException, GlobalExceptionHandler)
│   │   ├── model/ (ChaosExperiment, ExperimentStatus)
│   │   └── service/ (ChaosService, PodDiscoveryService, SafetyPolicyService, PodTerminationService, RecoveryMonitorService)
│   ├── src/main/resources/application.yml
│   ├── src/test/...
│   ├── .dockerignore
│   ├── Dockerfile
│   ├── mvnw / mvnw.cmd
│   └── pom.xml
├── k8s/
│   ├── chaos-engine-deployment.yaml
│   ├── chaos-engine-rbac.yaml
│   ├── chaos-engine-service.yaml
│   ├── kustomization.yaml
│   ├── namespace.yaml
│   ├── victim-deployment.yaml
│   └── victim-service.yaml
├── scripts/
│   ├── cleanup.ps1
│   ├── deploy-chaos-engine.ps1
│   ├── deploy.ps1
│   ├── run-chaos-experiment.ps1
│   ├── setup.ps1
│   ├── verify-chaos-engine.ps1
│   └── verify.ps1
├── docs/
│   ├── architecture.md
│   ├── phase-1-testing.md
│   └── phase-2-chaos-engine.md
├── .gitignore
└── README.md
```

---

## 7. Prerequisites

Target workstation baseline: **Windows 11**, **16 GB RAM**, **Docker Desktop**, **Minikube**, **kubectl**, **Java 21 LTS** (or newer JDK capable of `--release 21`), and **Maven** (optional—`victim-service\mvnw.cmd` is included).

Verify tools in PowerShell:

```powershell
java -version
docker --version
kubectl version --client
minikube version
```

If `minikube` is not yet installed on Windows:

```powershell
winget install Kubernetes.minikube
```

---

## 8. Installation Instructions

1. Clone or open the repository root:

```powershell
cd c:\Mugi\Projects\Kubepluse
```

2. Run the prerequisite and cluster bootstrap script (ensure Docker Desktop is running, or pass `-StartDocker`):

```powershell
.\scripts\setup.ps1
```

---

## 9. Local Application Execution

Run unit & integration tests and start `victim-service` directly on your workstation:

```powershell
cd victim-service
.\mvnw.cmd clean test
.\mvnw.cmd spring-boot:run
```

Or build the executable JAR and run it:

```powershell
cd victim-service
.\mvnw.cmd clean package
java -jar target\victim-service-1.0.0.jar
```

Test locally:

```powershell
Invoke-RestMethod http://localhost:8080/api/info
Invoke-RestMethod http://localhost:8080/api/hello
Invoke-RestMethod http://localhost:8080/api/status
Invoke-RestMethod http://localhost:8080/actuator/health
Invoke-RestMethod http://localhost:8080/actuator/health/liveness
Invoke-RestMethod http://localhost:8080/actuator/health/readiness
```

---

## 10. Docker Build and Execution

All commands below assume the repository root (`c:\Mugi\Projects\Kubepluse`) unless noted.

1. **Build the Docker image:**

```powershell
docker build -t victim-service:1.0.0 .\victim-service
```

2. **Run the container:**

```powershell
docker run -d --name victim-service-local -p 8080:8080 victim-service:1.0.0
```

3. **Inspect running containers:**

```powershell
docker ps --filter "name=victim-service-local"
docker logs victim-service-local
```

4. **Test API endpoints:**

```powershell
Invoke-RestMethod http://localhost:8080/api/info
Invoke-RestMethod http://localhost:8080/api/hello
Invoke-RestMethod http://localhost:8080/api/status
Invoke-RestMethod http://localhost:8080/actuator/health
```

5. **Stop and remove the container:**

```powershell
docker stop victim-service-local
docker rm victim-service-local
```

---

## 11. Minikube Cluster Setup

Start Minikube using the Docker driver with resource limits tuned for a 16 GB RAM Windows machine:

```powershell
minikube start --driver=docker --cpus=2 --memory=3072
kubectl get nodes -o wide
```

Or run `.\scripts\setup.ps1`, which performs all prerequisite checks, starts Minikube if needed, and waits until the node reaches `Ready`.

---

## 12. Kubernetes Deployment

Automated deployment (build, test, Docker build, Minikube image load, Kustomize apply, rollout wait):

```powershell
.\scripts\deploy.ps1
```

Manual deployment steps:

```powershell
docker build -t victim-service:1.0.0 .\victim-service
minikube image load victim-service:1.0.0
kubectl apply -k .\k8s
kubectl rollout status deployment/victim-service -n kubepulse --timeout=180s
```

Verify deployment health and endpoints:

```powershell
.\scripts\verify.ps1
```

---

## 13. API Documentation

| Method & Path | Purpose | Expected HTTP Status |
| :--- | :--- | :--- |
| `GET /api/info` | Returns service name, status, pod/container hostname, UTC timestamp, and version | `200 OK` |
| `GET /api/hello` | Returns a greeting along with service name, hostname, and timestamp | `200 OK` |
| `GET /api/status` | Returns health status, Actuator liveness/readiness states, hostname, and uptime | `200 OK` (`503` if unhealthy) |
| `GET /actuator/health` | Aggregated Spring Boot Actuator health (`groups`: `liveness`, `readiness`) | `200 OK` |
| `GET /actuator/health/liveness` | Kubernetes liveness probe endpoint | `200 OK` |
| `GET /actuator/health/readiness` | Kubernetes readiness probe endpoint | `200 OK` |

Example `GET /api/info` response inside Kubernetes:

```json
{
  "applicationName": "victim-service",
  "status": "UP",
  "hostname": "victim-service-6c7b8f9d4-x9k2m",
  "timestamp": "2026-12-09T04:15:00.123456Z",
  "version": "1.0.0"
}
```

---

## 14. Self-Healing Demonstration

Verify the initial 3 healthy replicas:

```powershell
kubectl get deployments -n kubepulse
kubectl get replicasets -n kubepulse
kubectl get pods -n kubepulse
```

Start watching pod state changes in one terminal:

```powershell
kubectl get pods -n kubepulse -w
```

In a second terminal, keep sending requests via `port-forward` (or run a loop) while deleting one pod:

```powershell
kubectl delete pod POD_NAME -n kubepulse
```

Observed sequence:

1. Initially, 3 replicas of `victim-service` are `Running` and `1/1 Ready`.
2. One pod is deleted (`Terminating` -> removed).
3. The ReplicaSet controller detects `current (2) != desired (3)` and creates a brand-new pod with a new name and UID.
4. Kubernetes schedules the new pod, waits for `readinessProbe` (`GET /actuator/health/readiness`) to succeed, and adds it back to the `victim-service` Service endpoints.
5. `kubectl get deployments -n kubepulse` returns to `3/3` ready replicas while the two surviving pods continued serving requests during recovery.

### Key Kubernetes Concepts

- **Pod restart:** A container inside an *existing* Pod exits or fails its liveness probe, and Kubelet restarts that container in place while keeping the same Pod name, IP, and UID (its `RESTARTS` counter increments).
- **Pod replacement:** When a Pod object is deleted (or evicted), Kubernetes does **not** repair or revive the deleted Pod. Pods are ephemeral; the controller schedules an entirely new Pod instance with a new name and IP.
- **ReplicaSet reconciliation:** A control loop continuously compares the actual number of non-terminating matching Pods with `spec.replicas`. Whenever the count drops below `3`, it creates new Pods to close the gap.
- **Deployment desired state:** A declarative specification (`replicas: 3`, pod template, probe rules, resource bounds) managed by the Deployment controller via an owned ReplicaSet.

---

## 15. Troubleshooting

- **Docker daemon unreachable:** Ensure Docker Desktop is running (`docker info` should return server details without error).
- **`ErrImageNeverPull` / `ImagePullBackOff` in Minikube:** Run `minikube image load victim-service:1.0.0` again and confirm `imagePullPolicy: IfNotPresent` is intact.
- **Pod stays `0/1 Ready` or restarts:** Inspect probe events and container logs:

```powershell
kubectl describe pod POD_NAME -n kubepulse
kubectl logs POD_NAME -n kubepulse
```

- **OutOfMemory / slow startup on 16 GB Windows host:** Confirm Minikube has enough memory (`--memory=3072`) and other heavy Docker containers are stopped.

---

## 16. Cleanup Instructions

Remove only the `kubepulse` namespace and Phase 1 Kubernetes resources (keeps Minikube intact):

```powershell
.\scripts\cleanup.ps1
```

To also delete the Minikube cluster completely:

```powershell
.\scripts\cleanup.ps1 -DeleteCluster
```

---

## 17. Phase 1 Completion Checklist

- [x] Spring Boot 3 (`victim-service`) implemented with Java 21 target and clean separation of concerns
- [x] `/api/info`, `/api/hello`, `/api/status`, and Actuator liveness/readiness groups implemented
- [x] Unit and `@SpringBootTest` integration tests added
- [x] Multi-stage non-root `Dockerfile` and `.dockerignore` created
- [x] Kubernetes `Namespace`, `Deployment` (3 replicas), `ClusterIP` `Service`, and `Kustomization` manifests created
- [x] PowerShell scripts (`setup.ps1`, `deploy.ps1`, `verify.ps1`, `cleanup.ps1`) created
- [x] Architecture and Phase 1 testing documentation created
- [x] Live Docker container execution & Minikube self-healing validation verified (see [docs/phase-1-testing.md](docs/phase-1-testing.md))

---

## 18. Phase 2: Java Chaos Engine (`chaos-engine`)

### Overview & Safety Architecture

`chaos-engine` (`port 8081`) connects to Kubernetes via Fabric8 (`Config.autoConfigure(null)` — using active Minikube kubeconfig locally or mounted `ServiceAccount` inside Kubernetes) and automates controlled pod deletion experiments. Detailed architecture and safety mechanics are documented in [docs/phase-2-chaos-engine.md](docs/phase-2-chaos-engine.md).

**Key safety guardrails:**
- Scoped strictly to `kubepulse` / `app=victim-service`.
- Excludes non-`Running`, unready, or already-terminating pods (`deletionTimestamp != null`).
- Requires at least `2` healthy replicas and an available `victim-service` Deployment before and immediately prior to deletion.
- Allows at most `1` disruption per experiment and rejects overlapping concurrent experiments (`409 Conflict`).
- Reports `RECOVERED` **only** once the replacement pod is `Ready` and all `3` Deployment replicas are restored.

### Least-Privilege RBAC (`k8s/chaos-engine-rbac.yaml`)

- **ServiceAccount:** `chaos-engine` (`kubepulse` namespace)
- **Role / RoleBinding:** Grants `pods` (`get, list, watch, delete`), `deployments`/`replicasets` (`get, list, watch`), and `events` (`get, list, watch`) in `kubepulse` only—no `cluster-admin`, no wildcards, no `secrets`, and no access in `default` or system namespaces.

Verify RBAC permissions:

```powershell
kubectl auth can-i delete pods --as=system:serviceaccount:kubepulse:chaos-engine -n kubepulse   # yes
kubectl auth can-i delete pods --as=system:serviceaccount:kubepulse:chaos-engine -n default     # no
kubectl auth can-i get secrets --as=system:serviceaccount:kubepulse:chaos-engine -n kubepulse   # no
```

### Phase 2 Local Development & Testing

Run unit and Fabric8 mock server integration tests (no active Minikube required):

```powershell
cd chaos-engine
.\mvnw.cmd clean test
```

Run `chaos-engine` locally connected to your running Minikube cluster:

```powershell
cd chaos-engine
.\mvnw.cmd spring-boot:run
```

Then execute an end-to-end experiment against the local engine:

```powershell
cd ..
.\scripts\run-chaos-experiment.ps1 -LocalPort 8081 -UseLocalEngine
```

### Phase 2 Kubernetes Deployment & Verification

Build, test, containerize (`chaos-engine:1.0.0`), load into Minikube, apply RBAC, and deploy:

```powershell
.\scripts\deploy-chaos-engine.ps1
.\scripts\verify-chaos-engine.ps1
```

Trigger a controlled chaos experiment against the in-cluster engine:

```powershell
.\scripts\run-chaos-experiment.ps1
```

### Chaos Engine REST API (`port 8081`)

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/chaos/health` | Chaos Engine status, Kubernetes connectivity, and target Deployment readiness |
| `GET /api/chaos/pods` | Discovers `victim-service` pods (`status`, `ready`, `terminating`, `eligible`, `restartCount`, `podIP`, `nodeName`) |
| `POST /api/chaos/kill-pod` | Validates safety policies, deletes one eligible pod via Fabric8, returns `202 Accepted` (`status: TERMINATING`) |
| `GET /api/chaos/experiments/{experimentId}` | Polls current state (`CREATED` -> `VALIDATING` -> `TERMINATING` -> `WAITING_FOR_REPLACEMENT` -> `RECOVERING` -> `RECOVERED` / `TIMED_OUT` / `FAILED` / `REJECTED` / `CANCELLED`) |
| `GET /api/chaos/experiments` | Returns bounded in-memory experiment history |
| `POST /api/chaos/experiments/{experimentId}/cancel` | Cancels an experiment prior to pod deletion (rejects with `409 Conflict` after deletion) |
| `GET /actuator/health` (+ `/liveness`, `/readiness`) | Spring Boot Actuator Kubernetes probes |

### Phase 2 Completion Checklist

- [x] `chaos-engine` Spring Boot 3.5 microservice built for Java 21 with Fabric8 `7.9.0`
- [x] Unit, MockMvc, and Fabric8 mock server tests passing (`17/17`)
- [x] Least-privilege RBAC (`k8s/chaos-engine-rbac.yaml`) applied and verified on Minikube
- [x] Live end-to-end Minikube chaos experiment verified via `chaos-engine` (`victim-service-6c44cf5789-xnsgv` -> `victim-service-6c44cf5789-vwhgg`, `RECOVERED` in `27748 ms`)
- [x] Phase 1 `verify.ps1` regression check passed (`13/13`)
- [x] In-cluster `chaos-engine:1.0.0` Docker build, pod deployment (`chaos-engine-59dccd447d-zvk9j`), `verify-chaos-engine.ps1` (`10/10` `PASS`), and in-cluster experiment (`1de7b8c9-3823-4d1a-abbc-5cb362cda32e`, `RECOVERED` in `27662 ms`) verified (see [docs/phase-2-chaos-engine.md](docs/phase-2-chaos-engine.md))

---

## 19. Phase 3: Independent Telemetry Hub (`telemetry-hub`)

### Overview & Architecture

`telemetry-hub` (`port 8082`, Node.js 22+ / TypeScript / Express 5 / Socket.IO 4 / Mongoose 9 / `@kubernetes/client-node`) is an independent, **strictly read-only** observability and incident intelligence plane:

- **Kubernetes as Source of Truth:** Watches `pods`, `deployments`, `replicasets`, and `events` directly in namespace `kubepulse` using Watch streams (with HTTP `410` relist handling, exponential backoff + jitter, and periodic snapshot reconciliation). Continues detecting disruptions even if `chaos-engine` is offline or Pods are deleted directly via `kubectl`.
- **Optional Read-Only Chaos Correlation:** Queries `CHAOS_ENGINE_URL` (`GET /api/chaos/experiments`) to link `relatedExperimentId` when target Pod and window match, degrading gracefully without blocking monitoring if Chaos Engine is unreachable.
- **MongoDB Persistence & Degraded Buffering:** Persists permanent `incidents` and TTL-managed `kubernetes_events` + change-only `pod_snapshots`. If MongoDB disconnects temporarily, buffered writes (bounded by `MONGODB_BUFFER_MAX_SIZE`, default `500`) queue in memory and flush automatically upon reconnection.
- **Least-Privilege Read-Only RBAC (`k8s/telemetry-hub-rbac.yaml`):** `ServiceAccount/telemetry-hub` grants `get`, `list`, `watch` exclusively on `pods`, `events`, `deployments`, and `replicasets` inside `kubepulse` (denies `delete`, `create`, `patch`, `update`, `secrets`, `cluster-admin`, wildcards, and cross-namespace access).

Detailed Phase 3 docs:
- Service Guide: [telemetry-hub/README.md](telemetry-hub/README.md)
- Architecture: [docs/PHASE_3_ARCHITECTURE.md](docs/PHASE_3_ARCHITECTURE.md)
- REST & Socket.IO Contract: [docs/PHASE_3_API.md](docs/PHASE_3_API.md)
- Incident Lifecycle & Recovery Math: [docs/PHASE_3_INCIDENT_LIFECYCLE.md](docs/PHASE_3_INCIDENT_LIFECYCLE.md)
- Docker, MongoDB & K8s Deployment: [docs/PHASE_3_DEPLOYMENT.md](docs/PHASE_3_DEPLOYMENT.md)
- Test & Live Verification Evidence: [docs/PHASE_3_TESTING.md](docs/PHASE_3_TESTING.md)

### Phase 3 Local Development & Testing

```powershell
cd telemetry-hub
npm install
npm run typecheck
npm run build
npm test
npm run dev
```

### Phase 3 Kubernetes Deployment & Verification

Deploy MongoDB (`k8s/mongodb-statefulset.yaml`) and `telemetry-hub:1.0.0`, verify RBAC & REST/Socket endpoints, and execute end-to-end Chaos -> Telemetry verification:

```powershell
.\scripts\deploy-telemetry-hub.ps1
.\scripts\verify-telemetry-hub.ps1
.\scripts\run-telemetry-test.ps1
.\scripts\cleanup-telemetry-hub.ps1
```

### Telemetry Hub REST API (`port 8082`) & Socket.IO

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/telemetry/health` (+ `/live`, `/ready`) | Service status, active K8s watches, MongoDB connectivity/buffer status, optional Chaos Engine status |
| `GET /api/telemetry/pods` & `/pods/:podUid` | Live normalized Pod states (distinguishes `Running` vs `Ready` and `Terminating`) |
| `GET /api/telemetry/incidents` (+ `/active`, `/:incidentId`, `/:incidentId/events`) | Paginated/filtered incident records, timeline transitions, and correlated Kubernetes events |
| `GET /api/telemetry/metrics` | MongoDB-backed MTTR (`average`/`min`/`max`), recovery success rate, and live replica counts |
| `GET /api/telemetry/events` | Paginated persisted Kubernetes Events |
| Socket.IO (`:8082`) | Read-only live stream: `cluster:snapshot`, `pod:*`, `incident:*`, `metrics:updated`, `telemetry:status`, `telemetry:error` |

### Phase 3 Completion Checklist

- [x] Independent `telemetry-hub` TypeScript microservice implemented with strict separation of concerns
- [x] Unit & integration tests passing (`7/7` test files, `18/18` tests passing against real `mongod` v7.0.16)
- [x] Least-privilege read-only RBAC (`k8s/telemetry-hub-rbac.yaml`) applied and verified on Minikube (`19/19` `kubectl auth can-i` assertions)
- [x] Live Minikube + local MongoDB + Socket.IO E2E verified (`inc-d18b3897-a603-4769-9512-ac2d63ad1ac7` correlated to Chaos experiment `0c91dff0-8862-4372-8913-306c931e878a`, `RECOVERED` in `27688 ms`, persisted across restart; Phase 1 `13/13` & Phase 2 `10/10` regression passed)
- [ ] Host Docker build (`telemetry-hub:1.0.0`), `mongo:7` pull, and in-cluster Pod rollout (`.\scripts\deploy-telemetry-hub.ps1` — blocked by sandbox TLS proxy; run on host terminal)

---

## 20. Phase 4 — Autonomous Self-Healing, Failure Intelligence & Operational Dashboard

Phase 4 integrates Phases 1–3 into an autonomous Kubernetes resilience platform:

1. **Multi-Mode Chaos (`chaos-engine`, `:8081`)** — Preserves Phase 2 `/api/chaos/kill-pod` and adds `/api/chaos/scenarios` (`POD_TERMINATION`, `REPLICA_DISRUPTION`, `CONTAINER_FAILURE`, `POD_RESTART`, `CPU_STRESS`, `MEMORY_STRESS`, `AVAILABILITY_DISRUPTION`) guarded by `confirmDestructive=true`, optional `X-KubePulse-Token`, namespace allowlists, `403` system/protected blocking, and an explicit `501` response for `NETWORK_DISRUPTION` on Minikube `kindnet`.
2. **Observability & 11-Category Failure Detection (`telemetry-hub`, `:8082`)** — Watches Pods, Deployments, ReplicaSets, Events, Nodes, Namespaces, and live `metrics.k8s.io` CPU/Memory metrics (gracefully returning `metricsServerAvailable: false` with `null` values if unavailable), plus an HTTP app health probe (`VICTIM_HEALTH_CHECK_URL`) and `60s` Pod/Deployment startup-grace protection.
3. **Autonomous Self-Healing (`remediation-engine`, `:8083`)** — Listens to Telemetry Hub (`failure:detected`, `failure:updated`, `failure:resolved` + fallback polling), evaluates bounded retries/cooldowns at both target and Deployment level, executes Kubernetes remediations (`RECREATE_UNHEALTHY_POD`, `RESTORE_DEPLOYMENT_REPLICAS`, `ROLLOUT_RESTART_DEPLOYMENT`, `ROLLBACK_DEPLOYMENT`) with `409 Conflict` optimistic-concurrency retries, independently verifies resulting K8s state, and escalates unrecoverable faults (`IMAGE_PULL_BACKOFF`, `NODE_NOT_READY`, exhausted retries, protected targets) without faking success.
4. **Operational Dashboard (`dashboard/`, `:5173` / `:8080`)** — React + TypeScript UI driven directly by REST + Socket.IO telemetry, chaos capabilities/scenarios, and remediation policy controls.

### Phase 4 Deployment, Verification & Live Minikube E2E

```powershell
# Verify RBAC, Kustomize, Metrics API, Chaos capabilities, Telemetry & Remediation health
.\scripts\verify-phase4.ps1 -UseLocalStack

# Execute live Minikube Tests 1-8 against isolated namespace kubepulse-test
.\scripts\run-phase4-e2e.ps1

# Deploy full Kubernetes manifests & build containers on Docker host
.\scripts\deploy-phase4.ps1
```

Detailed documentation:
- [docs/PHASE_4_ARCHITECTURE.md](file:///c:/Mugi/Projects/Kubepluse/docs/PHASE_4_ARCHITECTURE.md)
- [docs/PHASE_4_SELF_HEALING.md](file:///c:/Mugi/Projects/Kubepluse/docs/PHASE_4_SELF_HEALING.md)
- [docs/PHASE_4_TESTING.md](file:///c:/Mugi/Projects/Kubepluse/docs/PHASE_4_TESTING.md)
- [remediation-engine/README.md](file:///c:/Mugi/Projects/Kubepluse/remediation-engine/README.md)
- [dashboard/README.md](file:///c:/Mugi/Projects/Kubepluse/dashboard/README.md)

### Phase 4 Completion Checklist

- [x] Existing Phase 1–3 functionality preserved and verified against Minikube (`verify.ps1` 13/13, `verify-chaos-engine.ps1` 10/10, `verify-telemetry-hub.ps1` 14/14)
- [x] `chaos-engine` multi-mode scenario orchestration + `403`/`501` boundary guards implemented & unit tested (`19/19` passing)
- [x] `telemetry-hub` `metrics.k8s.io` observability + 11-category deduplicated failure classifier (`23/23` unit/integration tests passing)
- [x] `remediation-engine` policy engine, K8s `409 Conflict` retry execution & independent recovery verification (`7/7` tests passing)
- [x] React `dashboard/` built cleanly with zero TS/build errors and live browser verification (`4/4` tests passing)
- [x] Least-privilege RBAC across all 3 backend ServiceAccounts + isolated `kubepulse-test` namespace verified via `kubectl auth can-i`
- [x] Live Minikube Tests 1–8 (`run-phase4-e2e.ps1` `8/8 PASS`) + live `MEMORY_STRESS` OOM classification verified
- [ ] Host Docker image rebuilds (`chaos-engine:1.0.0`, `telemetry-hub:1.0.0`, `remediation-engine:1.0.0`, `kubepulse-dashboard:1.0.0`) via `.\scripts\deploy-phase4.ps1` (external Docker Hub base pulls hit `auth.docker.io` x509 inside sandbox proxy; execute from Docker Desktop host terminal)
