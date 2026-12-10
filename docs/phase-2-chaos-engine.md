# KubePulse Phase 2 — Java Chaos Engine Architecture & Design

## 1. Overview

`chaos-engine` is a standalone Spring Boot 3.5 microservice (`port: 8081`) that connects programmatically to the Kubernetes API using the **Fabric8 Kubernetes Client (`7.9.0`)**. It discovers running `victim-service` pods, enforces safety policies, terminates a single eligible pod through the Kubernetes API, monitors replacement scheduling and readiness, and measures actual recovery time.

---

## 2. Why Fabric8 Kubernetes Client Is Used

Rather than shelling out to `kubectl` from Java, `chaos-engine` uses the official Fabric8 Kubernetes Client because:

- **Typed Kubernetes API operations:** Pods, Deployments, conditions, labels, and `StatusDetails` are accessed through strongly typed Java models without fragile stdout text parsing.
- **Seamless auth switching (`KubernetesConfig`):** `Config.autoConfigure(null)` supports both:
  - **Local development:** Connects via the workstation's active `~/.kube/config` context (e.g., `minikube`) when running `.\mvnw.cmd spring-boot:run`.
  - **In-cluster deployment:** Uses the pod's mounted `ServiceAccount` token and cluster CA at `/var/run/secrets/kubernetes.io/serviceaccount/` without hardcoding API server URLs, certificates, or credentials.
- **Built-in mock testing:** `io.fabric8:kubernetes-server-mock` (`@EnableKubernetesMockClient(crud = true)`) spins up an in-memory Kubernetes API server for fast, cluster-independent integration tests.

---

## 3. How Java Communicates With Kubernetes

1. On startup, `KubernetesConfig` configures `Config.autoConfigure(null)` with explicit connection (`10s`) and request (`15s`) timeouts.
2. `PodDiscoveryService` queries pods in `target.namespace` (`kubepulse`) matching `target.label` (`app=victim-service`) and reads `apps/v1` Deployment `victim-service`.
3. `PodTerminationService` issues a graceful delete request (`withGracePeriod(...)`) directly against `/api/v1/namespaces/kubepulse/pods/{podName}`.
4. `KubernetesClientException` errors are caught and mapped to structured `ChaosException` (`503 Service Unavailable`) JSON responses via `GlobalExceptionHandler` so cluster credentials and internal endpoints are never exposed.

---

## 4. Least-Privilege Kubernetes RBAC

Defined in [k8s/chaos-engine-rbac.yaml](../k8s/chaos-engine-rbac.yaml):

- **ServiceAccount:** `chaos-engine` in namespace `kubepulse`.
- **Role (`chaos-engine-role`):** Namespace-scoped inside `kubepulse` only:
  - `pods` (`""` API group): `get`, `list`, `watch`, `delete`
  - `deployments`, `replicasets` (`apps` API group): `get`, `list`, `watch`
  - `events` (`""` API group): `get`, `list`, `watch`
- **RoleBinding (`chaos-engine-rolebinding`):** Binds `ServiceAccount/chaos-engine` to `Role/chaos-engine-role`.

`chaos-engine` has **no** `cluster-admin` role, **no** wildcard (`*`) verbs or resources, **no** `secrets` read access, and **no** permissions in `default` or system namespaces.

---

## 5. Safety Policy Architecture (`SafetyPolicyService`)

No destructive operation runs unless every safety invariant passes:

1. **Workload isolation:** Only targets pods inside `target.namespace` (`kubepulse`) carrying all labels in `target.label` (`app=victim-service`).
2. **Pod eligibility:** Requires `status.phase == Running`, `Ready == True`, and `metadata.deletionTimestamp == null` (terminating pods are excluded).
3. **Minimum healthy replicas (`chaos.minimum-healthy-replicas: 2`):** Queries live pods and Deployment status (`readyReplicas >= 2`, `availableReplicas >= 2`, and not paused); rejects if fewer than 2 healthy eligible replicas exist.
4. **Blast-radius cap (`chaos.maximum-disruptions: 1`):** Terminates at most 1 pod per experiment.
5. **Single active experiment lock:** `ChaosService` uses an `AtomicReference<String>` lock (`compareAndSet`) so overlapping `POST /api/chaos/kill-pod` requests fail immediately with `409 Conflict`.
6. **Fail-closed cluster checks:** If the Deployment is missing, paused, or the Kubernetes API cannot be reached, the experiment is rejected (`409` or `503`).
7. **Pre-deletion revalidation & cancellation:** Immediately before calling `delete()`, `SafetyPolicyService.validatePodBeforeTermination` checks `experiment.isCancelled()` and re-queries the live pod and healthy replica count from Kubernetes.

---

## 6. Controlled Pod Termination & Cancellation

1. `POST /api/chaos/kill-pod` creates an experiment (`CREATED` → `VALIDATING`), validates safety, randomly selects one eligible pod, and captures the baseline set of existing pod UIDs.
2. `PodTerminationService` revalidates the selected pod, transitions to `TERMINATING`, records `startTime` (`Instant`) and `startNanos` (`System.nanoTime()`), and invokes Fabric8 `delete()` with `terminationGracePeriodSeconds` (`30s`).
3. If `POST /api/chaos/experiments/{id}/cancel` is called **before** `delete()` executes, the experiment transitions to `CANCELLED` and skips deletion. Once deletion has been confirmed, cancellation returns `409 Conflict` rather than falsely claiming Kubernetes recovery can be reversed.

---

## 7. Replacement Detection & Recovery Time Calculation

`RecoveryMonitorService` runs asynchronously after `POST /api/chaos/kill-pod` returns `202 Accepted`:

```text
CREATED -> VALIDATING -> TERMINATING -> WAITING_FOR_REPLACEMENT -> RECOVERING -> RECOVERED
              |               |                    |                    |
          REJECTED         FAILED              TIMED_OUT            TIMED_OUT
```

1. **Pod deleted (`WAITING_FOR_REPLACEMENT`):** Observes the targeted pod entering `Terminating` or disappearing from `kubepulse`.
2. **Replacement pod created (`RECOVERING`):** Detects a new non-terminating `victim-service` pod whose UID was not in the pre-deletion baseline UID set.
3. **Replacement running & ready:** Tracks when the new pod reaches `Running` and passes its readiness probe (`Ready == True`).
4. **Full Deployment recovery (`RECOVERED`):** Marked **only** when:
   - The replacement pod is `Running`, `Ready`, and not terminating, **and**
   - `deployment.status.readyReplicas >= desiredReplicas`, `availableReplicas >= desiredReplicas`, and live non-terminating ready pod count `>= desiredReplicas`.
5. **Monotonic timing:** `recoveryTimeMs` is measured using `System.nanoTime()` (`TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos)`), immune to wall-clock adjustments.

---

## 8. Failure, Transient Error, and Timeout Handling

- **Transient Kubernetes API errors during polling:** `RecoveryMonitorService` logs a warning on transient `ChaosException`s and retries on the next polling interval (`1000ms` default) until recovery or timeout.
- **Timeout expiration (`TIMED_OUT`):** If recovery has not completed within `timeoutSeconds` (`60s` default), monitoring stops cleanly, records `recoverySuccessful = false` and elapsed `recoveryTimeMs`, and releases the active-experiment lock so subsequent experiments can run.
- **Bounded history:** Completed experiments are kept in an in-memory bounded `LinkedHashMap` (`maxHistorySize: 50`), ready for Phase 3 persistent telemetry integration without premature MongoDB coupling.

---

## 9. Verification Status & Evidence

| Layer | Check | Status | Observed Evidence |
| :--- | :--- | :--- | :--- |
| Build & Tests | `.\mvnw.cmd -B clean test package` | **Verified (PASS)** | `Tests run: 17, Failures: 0, Errors: 0, Skipped: 0` across `ChaosControllerTest` (3), `SafetyPolicyServiceTest` (5), `PodDiscoveryServiceTest` (2), `RecoveryMonitorServiceTest` (2), `ChaosServiceTest` (2), `KubernetesIntegrationTest` (2), `KubernetesErrorHandlingTest` (1) |
| RBAC | `kubectl apply -f k8s\chaos-engine-rbac.yaml` & `kubectl auth can-i` | **Verified (PASS)** | `delete pods` (`kubepulse`) = `yes`, `get deployments` = `yes`, `watch replicasets` = `yes`, `get events` = `yes`; `delete pods` (`default`) = `no`, `get secrets` (`kubepulse`) = `no`, `cluster-admin` = `no` |
| Live E2E (Local -> Minikube) | `chaos-engine-1.0.0.jar` + `run-chaos-experiment.ps1 -LocalPort 18085 -UseLocalEngine` | **Verified (PASS)** | Experiment `af5ea9cc-6cf1-4062-878b-1b40df4ec056` deleted `victim-service-6c44cf5789-xnsgv`, detected replacement `victim-service-6c44cf5789-vwhgg`, confirmed `3/3` Ready (`RECOVERED`, `recoveryTimeMs: 27748`, `recoverySuccessful: true`) |
| Validation Rejection | `POST /api/chaos/kill-pod` (`timeoutSeconds: 1`) | **Verified (PASS)** | Returned `HTTP 400 Bad Request` with structured JSON error payload |
| Phase 1 Regression | `.\scripts\verify.ps1` | **Verified (PASS)** | `13/13` checks passed (`RESULT: PASS`) after Phase 2 experiment completed |
| In-Cluster Deployment | `.\scripts\deploy-chaos-engine.ps1` & `.\scripts\verify-chaos-engine.ps1` | **Verified (PASS)** | Built `chaos-engine:1.0.0`, deployed pod `chaos-engine-59dccd447d-zvk9j` (`ServiceAccount: chaos-engine`), `verify-chaos-engine.ps1` passed `10/10` checks (`RESULT: PASS`, `ClusterIP 10.107.94.200`) |
| Live E2E (In-Cluster Engine) | `.\scripts\run-chaos-experiment.ps1` | **Verified (PASS)** | In-cluster experiment `1de7b8c9-3823-4d1a-abbc-5cb362cda32e` deleted `victim-service-6c44cf5789-r2rfb`, detected `victim-service-6c44cf5789-7gnjq`, restored `3/3` Ready (`RECOVERED`, `recoveryTimeMs: 27662`, `recoverySuccessful: true`) |
