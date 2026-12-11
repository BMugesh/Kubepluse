# KubePulse Remediation Engine (`remediation-engine`)

Independent Node.js + TypeScript autonomous self-healing controller (`port 8083`) for KubePulse Phase 4.

## Capabilities
- Subscribes to Telemetry Hub Socket.IO (`failure:detected`, `failure:updated`, `failure:resolved`) with periodic polling fallback.
- Evaluates safety rules via `PolicyEngineService` (namespace allowlists, protected control-plane exclusions, bounded retries scoped per target + parent Deployment, cooldown anti-loop window).
- Executes real Kubernetes actions (`RECREATE_UNHEALTHY_POD`, `RESTORE_DEPLOYMENT_REPLICAS`, `ROLLOUT_RESTART_DEPLOYMENT`, `ROLLBACK_DEPLOYMENT`) with optimistic-concurrency `409 Conflict` retries.
- Independently verifies Kubernetes recovery (`RecoveryVerifierService`) before reporting `SUCCEEDED`; escalates unrecoverable faults (`IMAGE_PULL_BACKOFF`, `NODE_NOT_READY`) as `ESCALATED`.

## Commands

```powershell
npm install
npm run typecheck
npm run build
npm test
npm run dev
```
