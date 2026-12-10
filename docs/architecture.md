# KubePulse Phase 1 Architecture

## 1. Purpose of Phase 1

Phase 1 establishes a minimal, production-oriented target workload (`victim-service`) running across three replicas inside a local Kubernetes cluster (`kubepulse` namespace). This creates a deterministic baseline for validating Kubernetes self-healing before introducing fault-injection engines, telemetry pipelines, or CI/CD chaos gates in later phases.

---

## 2. System Topology

```mermaid
flowchart LR
    Client["Client / Port-Forward"] -->|HTTP :80| Svc["ClusterIP Service: victim-service (:80 -> :8080)"]
    Svc --> Pod1["Pod: victim-service-xxxx (:8080)"]
    Svc --> Pod2["Pod: victim-service-yyyy (:8080)"]
    Svc --> Pod3["Pod: victim-service-zzzz (:8080)"]

    Dep["Deployment: victim-service (replicas=3)"] -->|owns| RS["ReplicaSet"]
    RS -->|maintains 3 ready pods| Pod1
    RS -->|maintains 3 ready pods| Pod2
    RS -->|maintains 3 ready pods| Pod3
```

---

## 3. Component Interactions

### 3.1 `victim-service` (Spring Boot 3 + Java 21)

- **`VictimController` (`@RestController`):** Exposes `/api/info`, `/api/hello`, and `/api/status`.
- **`SystemInfoService` (`@Service`):** Dynamically resolves the runtime identity (`HOSTNAME` env var set by Kubernetes/Docker, with `InetAddress` and OS fallbacks), queries Spring Boot Actuator `HealthEndpoint` and `ApplicationAvailability`, and tracks uptime.
- **Spring Boot Actuator:** Exposes `/actuator/health`, `/actuator/health/liveness`, and `/actuator/health/readiness` backed by Spring Boot's internal `LivenessState` and `ReadinessState`.
- **Graceful Shutdown:** `server.shutdown=graceful` with a 20s timeout ensures in-flight HTTP requests finish cleanly when Kubernetes sends `SIGTERM` during pod termination or rolling updates.

### 3.2 Multi-Stage Docker Image (`victim-service:1.0.0`)

1. **Builder stage (`maven:3.9-eclipse-temurin-21`):** Downloads dependencies, runs unit/integration tests, and compiles the executable Spring Boot fat JAR.
2. **Runtime stage (`eclipse-temurin:21-jre-alpine`):** Copies only the executable JAR, configures non-root numeric UID/GID `10001:10001`, sets container-aware JVM memory bounds (`-XX:MaxRAMPercentage=75.0 -XX:InitialRAMPercentage=50.0`), and starts Java directly as PID 1 (`ENTRYPOINT ["java", ...]`) so `SIGTERM` propagates without shell wrapper interference.

### 3.3 Kubernetes Objects (`k8s/`)

- **Namespace (`kubepulse`):** Isolates KubePulse resources from `default` and system namespaces.
- **Deployment (`victim-service`):** Declares `replicas: 3`, CPU/memory requests (`100m`/`128Mi`) and limits (`500m`/`256Mi`), hardened non-root pod/container `securityContext` (`runAsNonRoot: true`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`), and HTTP probes:
  - **Readiness probe (`GET /actuator/health/readiness`):** Controls whether the Service routes traffic to a pod (`initialDelaySeconds: 15`, `periodSeconds: 5`).
  - **Liveness probe (`GET /actuator/health/liveness`):** Allows Kubelet to restart a wedged container (`initialDelaySeconds: 25`, `periodSeconds: 10`).
- **ClusterIP Service (`victim-service`):** Maps port `80` -> container port `8080` across pods matching `app: victim-service` whose readiness probe currently passes.
- **Kustomize (`kustomization.yaml`):** Provides single-command declarative deployment (`kubectl apply -k k8s`) and teardown (`kubectl delete -k k8s`).

---

## 4. Self-Healing Control Loop

When a pod is deleted:

1. Kubernetes marks the targeted pod `Terminating`, removes its IP from the `victim-service` `Endpoints`/`EndpointSlice`, and sends `SIGTERM` to PID 1.
2. Surviving pods continue serving traffic via the `ClusterIP` Service without interruption.
3. The **ReplicaSet controller** immediately observes `active pods (2) < desired replicas (3)` and creates a new Pod object with a new generated name and UID.
4. The **Scheduler** assigns the new Pod to the Minikube node; **Kubelet** starts the `victim-service:1.0.0` container.
5. Once `/actuator/health/readiness` returns HTTP 200, Kubernetes marks the replacement Pod `Ready` and adds its IP to the `victim-service` Service endpoints, restoring 3/3 capacity.

---

## 5. Readiness for Future KubePulse Phases

Although Phase 1 intentionally excludes later components, this structure supports them cleanly without refactoring:

- **Chaos Engine (Java / Fabric8):** Targets pods in namespace `kubepulse` using label selector `app=victim-service`.
- **Telemetry & Observability (Node.js / Socket.io / MongoDB):** Queries `/api/info` and `/api/status` (or Kubernetes watch events) to distinguish pod identities via dynamic `hostname` and record failure-to-ready MTTR timestamps.
- **CI/CD Gate (Jenkins):** Runs `scripts/deploy.ps1` and `scripts/verify.ps1` (or automated chaos experiments) using non-zero exit codes to pass/fail resilience checks.
