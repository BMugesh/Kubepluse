# KubePulse Phase 4 — Intelligent Failure Detection, Self-Healing & Security

## 11-Category Failure Classifier (`FailureClassifierService`)

Failures are deduplicated per `(category, namespace, resourceKind, resourceName)` key so repeated Kubernetes watches increment `occurrenceCount` cleanly without alert storms:

| Category | Trigger Signal | Startup Protection |
| :--- | :--- | :--- |
| `CRASH_LOOP_BACKOFF` | Container `waiting.reason === 'CrashLoopBackOff'` | Immediate (real crash signal) |
| `IMAGE_PULL_BACKOFF` | `ImagePullBackOff`, `ErrImagePull`, or `ErrImageNeverPull` | Immediate |
| `OOM_KILLED` | Container termination reason `OOMKilled` or exit code `137` | Immediate |
| `RESTART_SPIKE` | Container restart delta >= threshold | Evaluated per state transition |
| `POD_DELETED` | Pod entering `Terminating` (outside non-victim cleanup) | Tracks controller deletions |
| `POD_READINESS_FAILURE` | Pod `Not Ready` or kubelet `Unhealthy` event | `60s` startup grace (`podStartupGraceMs`) for booting Pods unless previously `Ready` |
| `DEPLOYMENT_REPLICA_MISMATCH` | `readyReplicas < desiredReplicas` or scale below observed healthy baseline | `60s` grace for brand-new `0/N` rollouts unless previously healthy or scaled down |
| `NODE_NOT_READY` | Node `!Ready` or Memory/Disk/PID pressure | Immediate |
| `HIGH_CPU_UTILIZATION` | Pod CPU vs limit >= `CPU_ALERT_THRESHOLD_PERCENT` | Skipped honestly if Metrics Server unavailable |
| `HIGH_MEMORY_UTILIZATION` | Pod memory vs limit >= `MEMORY_ALERT_THRESHOLD_PERCENT` | Skipped honestly if Metrics Server unavailable |
| `APP_HEALTH_CHECK_FAILURE` | HTTP probe to `VICTIM_HEALTH_CHECK_URL` failing or non-2xx | Requires configured probe URL |

## Autonomous Self-Healing Workflow (`remediation-engine`)

```
Failure Detected (Socket.IO / Poll)
   │
   ▼
PolicyEngineService
   ├─ Protected component / system NS / IMAGE_PULL_BACKOFF / NODE_NOT_READY /
   │  Resource threshold / Cooldown active / Deployment retries >= MaxRetries?
   │     └─ YES ─► MONITOR_ONLY or ESCALATE_UNRECOVERABLE (No K8s mutation)
   │
   ▼ (Authorized & bounded)
KubernetesRemediatorService
   ├─ Capture beforeState snapshot
   ├─ Execute K8s operation (with up to 4 retries on HTTP 409 Conflict):
   │     • RESTORE_DEPLOYMENT_REPLICAS
   │     • RECREATE_UNHEALTHY_POD (refuses bare Pods without controller owner & Ready Pods)
   │     • ROLLOUT_RESTART_DEPLOYMENT
   │     • ROLLBACK_DEPLOYMENT (requires >= 2 ReplicaSet revisions)
   │
   ▼
RecoveryVerifierService (Independent K8s Verification)
   ├─ Polls live Kubernetes Pods + Deployment until Ready or timeout (VERIFICATION_TIMEOUT_MS)
   ├─ Verified Ready ─► SUCCEEDED + resetHistory(target & parent Deployment)
   └─ Still Unhealthy / Timeout ─► FAILED or ESCALATED (never reports fake success)
```

## Kubernetes RBAC Least-Privilege Matrix

Validated live against Minikube via `kubectl auth can-i`:

| ServiceAccount | Allowed Scope | Explicitly Denied (`no`) |
| :--- | :--- | :--- |
| `telemetry-hub` | Read (`get/list/watch`) `pods`, `events`, `deployments`, `replicasets` in `kubepulse` & `kubepulse-test`; cluster-scoped read `nodes`, `namespaces`, `metrics.k8s.io/{nodes,pods}` | `delete pods`, `get secrets`, `list pods -n default` |
| `chaos-engine` | `kubepulse` & `kubepulse-test`: `pods` (`get/list/watch/create/delete`), `deployments`/`scale` (`get/list/watch/patch/update`), `events` | `delete pods -n kube-system`, `delete pods -n default`, `get secrets` |
| `remediation-engine` | `kubepulse` & `kubepulse-test`: `pods` (`delete` etc.), `deployments`/`scale` (`patch/update` etc.), `events` | `patch deployments -n kube-system`, `get secrets` |
| `kubepulse-dashboard` | None (`automountServiceAccountToken: false`) | All Kubernetes API access |

## Honest Known Limitations

1. **Network Disruption Chaos (`NETWORK_DISRUPTION`):** Minikube runs `kindnet` CNI without Cilium/Calico/ Chaos Mesh CNI enforcement, so `POST /api/chaos/scenarios` with `type: NETWORK_DISRUPTION` returns `501 NOT_IMPLEMENTED` rather than simulating fake packet loss.
2. **Sandbox TLS Proxy Docker Builds:** Inside this sandbox environment, external `auth.docker.io` TLS fails with `x509: certificate signed by unknown authority`, preventing `docker build` for base images not already pulled locally. Container rebuilds for updated `chaos-engine:1.0.0`, `telemetry-hub:1.0.0`, `remediation-engine:1.0.0`, and `kubepulse-dashboard:1.0.0` are run via `.\scripts\deploy-phase4.ps1` from the Windows host terminal.
3. **Node Failure Injection:** Single-node Minikube (`minikube`) control plane health is preserved; node failures (`NODE_NOT_READY`) are classified and escalated (`ESCALATE_UNRECOVERABLE`), not injected destructively.
