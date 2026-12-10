# KubePulse Phase 1 — Testing & Validation Report

This document specifies the Phase 1 verification plan across Application, Docker, and Kubernetes layers and records objective evidence from tests executed in the current environment.

---

## 1. Execution Status Summary

| Layer | Scenario | Status | Evidence / Notes |
| :--- | :--- | :--- | :--- |
| Application | Maven build & package (`mvnw.cmd -B clean test package`) | **Verified (PASS)** | `BUILD SUCCESS`; produces `victim-service/target/victim-service-1.0.0.jar` compiled with `--release 21` on host JDK 25.0.2 |
| Application | JUnit / MockMvc / `@SpringBootTest` suite (`mvnw.cmd -B test`) | **Verified (PASS)** | `Tests run: 12, Failures: 0, Errors: 0, Skipped: 0` across `VictimControllerTest` (4), `SystemInfoServiceTest` (4), `VictimServiceApplicationTests` (4) |
| Application | Live JAR HTTP smoke test (`java -jar ... --server.port=18081`) | **Verified (PASS)** | HTTP 200 confirmed for `/api/info`, `/api/hello`, `/api/status`, `/actuator/health`, `/actuator/health/liveness`, `/actuator/health/readiness` |
| Manifests | Kustomize render (`kubectl kustomize k8s`) | **Verified (PASS)** | Rendered `Namespace`, `Service`, and `Deployment` YAML cleanly with `kubectl` `v1.36.1` / Kustomize `v5.8.1` |
| Scripts | PowerShell AST syntax check | **Verified (PASS)** | `setup.ps1`, `deploy.ps1`, `verify.ps1`, `cleanup.ps1` parsed with 0 errors in PowerShell 5.1 |
| Docker | Run container `victim-service:1.0.0` & verify non-root user + HTTP endpoints | **Verified (PASS)** | Container `ec67e5be93b1` ran as `uid=10001(kubepulse)` and returned HTTP 200 on all 6 endpoints (`/api/info`, `/api/hello`, `/api/status`, `/actuator/health`, `/actuator/health/liveness`, `/actuator/health/readiness`) |
| Docker | Rebuild `victim-service:1.0.0` via `docker build` | **Verified on Host (User Build); Blocked in Sandbox** | `victim-service:1.0.0` (`6d5b683fa068`) was built on the host and deployed into Minikube; fresh `docker build` inside the agent sandbox fails TLS (`auth.docker.io` `x509: certificate signed by unknown authority`) |
| Kubernetes | Minikube startup, 3-replica deploy, Service routing, `verify.ps1` | **Verified (PASS)** | Node `minikube` (`v1.37.0`) `Ready`; `deployment/victim-service` `3/3` Ready; `ClusterIP` `10.110.161.197` with 3 ready endpoints; `verify.ps1` returned `RESULT: PASS` (`13/13` checks) |
| Kubernetes | Self-healing pod deletion & continuous availability | **Verified (PASS)** | Deleted `victim-service-6c44cf5789-8c9pk`; ReplicaSet immediately scheduled replacement `victim-service-6c44cf5789-q7qts`; `3/3` Ready restored in ~34.37s with HTTP `200` on every ClusterIP poll during recovery |

---

## 2. Application Test Scenarios

### 2.1 Unit & Integration Tests

**Command:**

```powershell
cd victim-service
.\mvnw.cmd -B test
```

**Observed Output Summary:**

- `com.kubepulse.victim.controller.VictimControllerTest` — 4/4 passed (`/api/info`, `/api/hello`, `/api/status` 200 UP & 503 DOWN).
- `com.kubepulse.victim.service.SystemInfoServiceTest` — 4/4 passed (`HOSTNAME` precedence, `InetAddress` fallback, `COMPUTERNAME`/DNS error fallback, Actuator health/availability & uptime).
- `com.kubepulse.victim.VictimServiceApplicationTests` — 4/4 passed (full Spring context boot, `/api/info`, `/api/hello`, `/api/status`, `/actuator/health`, `/actuator/health/liveness`, `/actuator/health/readiness`).
- **Total:** `Tests run: 12, Failures: 0, Errors: 0, Skipped: 0` (`Exit code 0`).

### 2.2 Live Executable JAR Verification

**Observed Responses (`http://127.0.0.1:18081`):**

- `GET /api/info` -> `HTTP 200`
  `{"applicationName":"victim-service","status":"UP","hostname":"Mugi","timestamp":"2026-12-09T04:19:13.123023400Z","version":"1.0.0"}`
- `GET /api/hello` -> `HTTP 200`
  `{"message":"Hello from KubePulse victim-service!","applicationName":"victim-service","hostname":"Mugi","timestamp":"2026-12-09T04:19:13.176447Z"}`
- `GET /api/status` -> `HTTP 200`
  `{"applicationName":"victim-service","status":"UP","livenessState":"CORRECT","readinessState":"ACCEPTING_TRAFFIC","hostname":"Mugi","uptimeSeconds":1,"timestamp":"2026-12-09T04:19:13.202890700Z"}`
- `GET /actuator/health` -> `HTTP 200` (`status: "UP"`, `groups: ["liveness", "readiness"]`)
- `GET /actuator/health/liveness` -> `HTTP 200` (`{"status":"UP"}`)
- `GET /actuator/health/readiness` -> `HTTP 200` (`{"status":"UP"}`)

---

## 3. Docker Test Scenarios (Container Execution Verified; Rebuild Blocked by Registry TLS)

1. Verified against existing local image `victim-service:1.0.0` (`6d5b683fa068`, `Created=2026-12-09T05:06:21Z`):
   - **Container start:** `docker run -d --name victim-service-local -p 18082:8080 victim-service:1.0.0` -> started container `ec67e5be93b14e01423c74ed1d3c8ca0bd1c83a1baba3f18f6510de7cedf57b2`.
   - **Non-root identity:** `docker exec victim-service-local id` -> `uid=10001(kubepulse) gid=10001(kubepulse) groups=10001(kubepulse)`.
   - **Endpoints verified (`HTTP 200`):**
     - `GET /api/info` -> `{"applicationName":"victim-service","status":"UP","hostname":"ec67e5be93b1","timestamp":"2026-12-09T05:32:48.870993398Z","version":"1.0.0"}`
     - `GET /api/hello` -> `{"message":"Hello from KubePulse victim-service!","applicationName":"victim-service","hostname":"ec67e5be93b1","timestamp":"2026-12-09T05:32:48.948915169Z"}`
     - `GET /api/status` -> `{"applicationName":"victim-service","status":"UP","livenessState":"CORRECT","readinessState":"ACCEPTING_TRAFFIC","hostname":"ec67e5be93b1","uptimeSeconds":2,"timestamp":"2026-12-09T05:32:48.983364216Z"}`
     - `GET /actuator/health` -> `HTTP 200` (`status: "UP"`, `groups: ["liveness","readiness"]`)
     - `GET /actuator/health/liveness` -> `HTTP 200` (`{"status":"UP"}`)
     - `GET /actuator/health/readiness` -> `HTTP 200` (`{"status":"UP"}`)
   - **Cleanup:** `docker stop victim-service-local` and `docker rm victim-service-local` completed cleanly.
2. Rebuilding from scratch (`docker build -t victim-service:1.0.0 .\victim-service`) currently fails in this network environment at `auth.docker.io` with `x509: certificate signed by unknown authority` (use `.\scripts\deploy.ps1 -SkipDockerBuild` if deploying the pre-built image while on this network).

---

## 4. Kubernetes & Self-Healing Test Scenarios (Verified on Live Minikube Cluster)

### 4.1 Cluster Setup & Deployment Verification

- **Cluster:** Minikube `v1.39.0` running Kubernetes `v1.37.0` (`containerd://2.3.4`), node `minikube` status `Ready` (`192.168.49.2`).
- **Deployment & ReplicaSet:** `deployment.apps/victim-service` (`3/3` Ready) owning `replicaset.apps/victim-service-6c44cf5789` (`3/3` Ready), running image `victim-service:1.0.0`.
- **Service & EndpointSlice:** `service/victim-service` (`ClusterIP 10.110.161.197:80 -> 8080`) backed by 3 ready pod endpoints (`10.244.0.3`, `10.244.0.5`, `10.244.0.6`).
- **Automated `.\scripts\verify.ps1` result:** `RESULT: PASS` (`13/13` checks passed, exit code `0`, confirming `/api/info`, `/api/hello`, `/api/status`, `/actuator/health`, `/actuator/health/liveness`, and `/actuator/health/readiness` via `port-forward`).

### 4.2 Self-Healing Pod Deletion Experiment (Observed Evidence)

1. **Initial State (`kubectl get deployments,replicasets,pods -n kubepulse`):**
   - `victim-service-6c44cf5789-5gx7j` (`1/1 Running`)
   - `victim-service-6c44cf5789-8c9pk` (`1/1 Running`)
   - `victim-service-6c44cf5789-xnsgv` (`1/1 Running`)
   - Pre-deletion ClusterIP (`10.110.161.197/api/info`) requests routed across `8c9pk` and `xnsgv`.
2. **Fault Injection (`12:19:16` local / `06:49:16Z`):**
   - Executed `kubectl delete pod victim-service-6c44cf5789-8c9pk -n kubepulse --wait=false`.
3. **Observed Recovery Sequence & Continuous Availability:**
   - **Poll #1 (`12:19:17`):** `8c9pk` entered `Terminating`; ReplicaSet immediately created replacement pod `victim-service-6c44cf5789-q7qts` (`0/1 Pending`). ClusterIP returned `HTTP 200` via `5gx7j`.
   - **Polls #2–#6 (`12:19:22`–`12:19:44`):** `q7qts` ran as `0/1 Running` while passing Spring Boot startup and `readinessProbe` (`/actuator/health/readiness`, `initialDelaySeconds: 15`). Every ClusterIP poll returned `HTTP 200` via surviving pods `5gx7j` and `xnsgv`.
   - **Poll #7 (`12:19:49`, ~34.37s total):** `q7qts` reached `1/1 Ready`, entered `endpointslice.discovery.k8s.io/victim-service-qbdnr`, and served `HTTP 200` ClusterIP traffic (`"hostname":"victim-service-6c44cf5789-q7qts"`).
4. **Final State:**
   - `deployment.apps/victim-service`: `3/3` Ready (`5gx7j`, `q7qts`, `xnsgv`).
   - Post-recovery 6-request `ClusterIP` test routed across all three pods (`q7qts`, `5gx7j`, `xnsgv`).
