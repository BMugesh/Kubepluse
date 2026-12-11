# KubePulse Operational Dashboard (`dashboard`)

React 19 + TypeScript + Three.js (`0.169.0`) Mission Control UI (`port 5173` dev / `port 8080` Nginx container).

## Features
- **10 Operational Views** with collapsible smoked-glass left sidebar, breadcrumb topbar, namespace selector, global resource search, active notifications popover, and session-memory operator token modal:
  1. **Overview**: 6 KPI mosaic cards, lazy-loaded Three.js `0.169.0` 3D Cluster Topology Hero (with automatic interactive SVG fallback & `prefers-reduced-motion` support), live CPU/Memory area chart (`metrics.k8s.io`), Namespace Health, Self-Healing Workflow preview, Recent Activity feed, Incidents latency chart, and Chaos summary.
  2. **Self-Healing Center**: Interactive 6-stage `DETECT → UNDERSTAND → DECIDE → FIX → VERIFY → LEARN` operational command center correlating Failures, Incidents, Remediations, Chaos Scenarios, and Kubernetes Events with Before/After state diffs and manual remediation controls.
  3. **Cluster Monitoring**: `Cluster → Namespace → Workload → Pod` drill-down explorer with live Node conditions/capacities and Pod Inspector drawer.
  4. **Workloads**: Deployment replica matrix, Pod readiness donut, and target application HTTP health probe status.
  5. **Chaos Experiments**: Controlled multi-scenario Chaos Deck (`POD_TERMINATION`, `REPLICA_DISRUPTION`, `CONTAINER_FAILURE`, `POD_RESTART`, `CPU_STRESS`, `MEMORY_STRESS`, `AVAILABILITY_DISRUPTION`, plus honest `NETWORK_DISRUPTION` disabled CNI guard), protected deployment checks, confirmation guard, and Phase 2 pod-kill controls.
  6. **Incidents**: Filterable incident management table with Kubernetes event timeline inspection.
  7. **Recovery History**: Verified vs failed vs escalated remediation audit metrics, strategy distribution, and Before/After verification proof.
  8. **Telemetry & Analytics**: Real-time observed metric charts, documented formulas, and searchable Kubernetes Event stream.
  9. **Settings**: Live Auto-Heal / Auto-Rollback policy toggles, operator token configuration, backend diagnostics, and display preferences.
  10. **Documentation**: Architecture, 11-category failure matrix, RBAC boundaries, and API reference.

## Commands

```powershell
npm install
npm run typecheck
npm run build
npm test
npm run dev
```
