# KubePulse Phase 4 — Testing & Live Verification Evidence

## Automated Unit & Integration Test Suites

1. `victim-service` (`.\mvnw.cmd test`): Maven JUnit suite passing (`0` failures).
2. `chaos-engine` (`.\mvnw.cmd test`): `19` tests run, `0` failures, `0` errors, `0` skipped (covering `ChaosControllerTest`, `ChaosServiceTest`, `SafetyPolicyServiceTest`, `PodDiscoveryServiceTest`, `RecoveryMonitorServiceTest`, `ScenarioOrchestratorServiceTest`, `KubernetesErrorHandlingTest`, `KubernetesIntegrationTest`).
3. `telemetry-hub` (`npm test` with local `mongod-7.0.16.exe`): `8/8` test files, `23/23` tests passed (covering unit pod discovery, recovery correlation, watch reconnect/HTTP 410, buffered persistence, failure classification + startup grace + Metrics Server fallback, Socket.IO & API integration, real MongoDB reconnect/flush).
4. `remediation-engine` (`npm test`): `2/2` test files, `7/7` tests passed (covering policy strategy selection, unrecoverable escalations, Deployment-scoped retry budgets, ready/unmanaged Pod refusal, `409 Conflict` retry loop, independent recovery verification timeout -> `FAILED`, and RBAC token/confirmation guards).
5. `dashboard` (`npm run typecheck && npm run build && npm test`): `1/1` test file, `4/4` tests passed (`KpiStrip` unavailable metrics state, offline error banner, confirmation guard + disabled `NETWORK_DISRUPTION`, and policy toggle handler).

## Live Minikube E2E Tests 1–8 (`.\scripts\run-phase4-e2e.ps1`)

Executed against live Minikube (`v1.37.0`) with Metrics Server active, `kubepulse-test` isolated namespace, and MongoDB v7.0.16:

| Step | Scenario / Verification | Result | Observed Evidence |
| :--- | :--- | :--- | :--- |
| Pre-check | `.\scripts\verify-phase4.ps1 -UseLocalStack` | PASS (`11/11`) | `kubectl kustomize k8s` valid, all RBAC invariants (`kubepulse`, `kube-system`, `default`, `secrets`), `metricsServerAvailable=true` (`namespaces=6`, `deployments=3`, `podMetrics=6`) |
| Test 1 | Healthy Baseline | PASS | `disposable-victim` Ready pods `2/2` in `kubepulse-test` |
| Test 2 | Failure Injection (`REPLICA_DISRUPTION`) | PASS | Scenario `scn-732734fa-bb1` scaled `disposable-victim` down with `autoRestore=false` |
| Test 3 | Failure Detection | PASS | Failure `fail-61ec5149-ac24-49a3-b7bf-4b9b1a78d16a` (`DEPLOYMENT_REPLICA_MISMATCH`) raised & resolved |
| Test 4 | Autonomous Remediation | PASS | Remediation `rem-4d791907-d9b` executed `RESTORE_DEPLOYMENT_REPLICAS`, `status=SUCCEEDED`, `durationMs=26873` |
| Test 5 | Recovery Verification | PASS | Live `kubectl get deployment disposable-victim -n kubepulse-test` confirmed `spec.replicas=2`, `status.readyReplicas=2` |
| Test 6 | Telemetry & Metrics | PASS | `/api/telemetry/metrics` reported `remediationSucceeded=1`, `avgRemediationDurationMs=26873`, live `clusterCpuUsagePercent=10.3%`, `clusterMemoryUsagePercent=34.6%` |
| Test 7 | Audit Trail Persistence | PASS | MongoDB persisted both failure and remediation records cleanly |
| Test 8 | Unrecoverable Failure Handling (`IMAGE_PULL_BACKOFF`) | PASS | `kubepulse.local/nonexistent-image:9.9.9` classified as `IMAGE_PULL_BACKOFF`, escalated with `status=ESCALATED`, `strategy=ESCALATE_UNRECOVERABLE`, zero false success claims |
| Extra A | Security & CNI Boundary Checks | PASS | `kube-system` chaos returned `403 Forbidden`; `NETWORK_DISRUPTION` returned `501 Not Implemented` |
| Extra B | `MEMORY_STRESS` OOM Verification | PASS | `scn-a9473de4-1e9` (`128Mi` vs `96Mi` limit) triggered real kernel `OOM_KILLED` + `RESTART_SPIKE`, `cleanupCompleted=true` |
| Extra C | Live Browser Dashboard Verification | PASS | Inspected `http://127.0.0.1:5173` across all tabs: `Stream: LIVE`, real `metrics.k8s.io` KPIs, `NETWORK_DISRUPTION (Unsupported on CNI)` disabled, `0` console errors, `0` HTTP 4xx/5xx |

## Phase 1–3 Regression Checks

Ran immediately after Phase 4 cleanup against in-cluster Minikube workloads:
- `.\scripts\verify.ps1`: **13/13 checks PASS** (`victim-service` `3/3` Ready)
- `.\scripts\verify-chaos-engine.ps1`: **10/10 checks PASS** (`chaos-engine` `1/1` Ready)
- `.\scripts\verify-telemetry-hub.ps1`: **14/14 checks PASS** (`telemetry-hub` `1/1` Ready, MongoDB `Connected`, read-only RBAC preserved, Socket.IO handshake OK)

## Running Tests Locally

```powershell
# Automated verification scripts (against running stack or in-cluster services)
.\scripts\verify-phase4.ps1 -UseLocalStack
.\scripts\run-phase4-e2e.ps1
```
