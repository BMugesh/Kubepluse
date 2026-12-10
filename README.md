# KubePulse — Phase 1: Local Kubernetes Infrastructure & Self-Healing Foundation

## 1. Project Introduction

**KubePulse** is a self-healing chaos engineering and live incident response platform designed to deliberately introduce controlled failures into distributed systems, observe system behaviour, measure recovery time, and verify infrastructure resilience.

**Phase 1** establishes the foundational infrastructure and target microservice (`victim-service`). It deliberately excludes the Chaos Engine, Node.js telemetry collector, MongoDB persistence, React dashboard, and Jenkins CI/CD pipeline—those build directly on top of this validated Kubernetes foundation in subsequent phases.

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

| Layer | Technology (Phase 1) |
| :--- | :--- |
| Language & Runtime | Java 21 LTS (Eclipse Temurin in Docker; compiled with `--release 21`) |
| Framework | Spring Boot 3.5.16 (`spring-boot-starter-web`, `spring-boot-starter-actuator`) |
| Build Tool | Apache Maven (`3.9.16` via included Maven Wrapper `mvnw.cmd` / `mvnw`) |
| Containerization | Docker Desktop (`victim-service:1.0.0`, multi-stage build on `eclipse-temurin:21-jre-alpine`) |
| Orchestration | Kubernetes via Minikube (Docker driver), `kubectl`, Kustomize |
| Automation | Windows PowerShell (`setup.ps1`, `deploy.ps1`, `verify.ps1`, `cleanup.ps1`) |

> **Future Phases (Not Implemented in Phase 1):** Java Chaos Engine (Fabric8 Kubernetes Client), Node.js + Socket.io telemetry, MongoDB incident store, React dashboard, and Jenkins resilience gates.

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
├── victim-service/
│   ├── .mvn/wrapper/
│   │   └── maven-wrapper.properties
│   ├── src/
│   │   ├── main/
│   │   │   ├── java/com/kubepulse/victim/
│   │   │   │   ├── VictimServiceApplication.java
│   │   │   │   ├── controller/
│   │   │   │   │   └── VictimController.java
│   │   │   │   ├── model/
│   │   │   │   │   ├── GreetingResponse.java
│   │   │   │   │   ├── ServiceInfoResponse.java
│   │   │   │   │   └── ServiceStatusResponse.java
│   │   │   │   └── service/
│   │   │   │       └── SystemInfoService.java
│   │   │   └── resources/
│   │   │       └── application.properties
│   │   └── test/java/com/kubepulse/victim/
│   │       ├── VictimServiceApplicationTests.java
│   │       ├── controller/
│   │       │   └── VictimControllerTest.java
│   │       └── service/
│   │           └── SystemInfoServiceTest.java
│   ├── .dockerignore
│   ├── Dockerfile
│   ├── mvnw
│   ├── mvnw.cmd
│   └── pom.xml
├── k8s/
│   ├── kustomization.yaml
│   ├── namespace.yaml
│   ├── victim-deployment.yaml
│   └── victim-service.yaml
├── scripts/
│   ├── cleanup.ps1
│   ├── deploy.ps1
│   ├── setup.ps1
│   └── verify.ps1
├── docs/
│   ├── architecture.md
│   └── phase-1-testing.md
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
