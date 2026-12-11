import type {
  ActivityItem,
  ChaosScenarioRecord,
  FailureRecord,
  HealingStageInfo,
  HealingStageKey,
  HealingStageState,
  IncidentRecord,
  NormalizedK8sEvent,
  Phase2ExperimentResult,
  PolicyConfigView,
  RemediationExecution,
  SelfHealingCase
} from '../types/kubepulse';

export const REMEDIATION_STRATEGIES = [
  'RECREATE_UNHEALTHY_POD',
  'RESTORE_DEPLOYMENT_REPLICAS',
  'ROLLOUT_RESTART_DEPLOYMENT',
  'ROLLBACK_DEPLOYMENT',
  'ESCALATE_UNRECOVERABLE'
] as const;

export function previewPolicyDecision(
  failure: FailureRecord | null,
  incident: IncidentRecord | null,
  policy: PolicyConfigView | null
): {
  strategy: string;
  reason: string;
  alternatives: string[];
  safetyChecks: Array<{ label: string; passed: boolean; detail: string }>;
} {
  const ns = failure?.namespace ?? incident?.namespace ?? 'kubepulse';
  const dep = failure?.deploymentName ?? incident?.deploymentName ?? null;
  const cat = failure?.category ?? incident?.incidentType ?? 'UNKNOWN';

  const allowedNs = policy ? policy.allowedNamespaces.includes(ns) : ns === 'kubepulse' || ns === 'kubepulse-test';
  const isSystemNs = ['kube-system', 'kube-public', 'kube-node-lease', 'default'].includes(ns.toLowerCase());
  const isProtected = Boolean(dep && policy?.protectedDeployments.includes(dep));

  const safetyChecks = [
    {
      label: 'Namespace Allowlist',
      passed: allowedNs && !isSystemNs,
      detail: isSystemNs
        ? `Blocked: '${ns}' is a protected system namespace`
        : allowedNs
          ? `'${ns}' is permitted by Remediation Engine policy`
          : `'${ns}' is outside allowedNamespaces`
    },
    {
      label: 'Control-Plane Protection',
      passed: !isProtected,
      detail: isProtected
        ? `Protected platform deployment '${dep}' requires manual review`
        : dep
          ? `Workload '${dep}' is eligible for bounded remediation`
          : 'Resource evaluated directly'
    },
    {
      label: 'Auto-Heal Policy Gate',
      passed: policy ? policy.autoHealEnabled : true,
      detail: policy
        ? policy.autoHealEnabled
          ? `Auto-Heal ON (max ${policy.maxRetriesPerResource} retries / ${Math.round(policy.cooldownMs / 1000)}s cooldown)`
          : 'Auto-Heal OFF (manual operator trigger required)'
        : 'Remediation Engine offline — awaiting policy config'
    }
  ];

  if (!allowedNs || isSystemNs || isProtected) {
    return {
      strategy: isProtected || isSystemNs ? 'ESCALATE_UNRECOVERABLE' : 'MONITOR_ONLY',
      reason: isProtected
        ? `Protected component '${dep}' cannot be mutated autonomously`
        : `Namespace '${ns}' is outside autonomous remediation boundaries`,
      alternatives: ['Manual operator review'],
      safetyChecks
    };
  }

  switch (cat) {
    case 'IMAGE_PULL_BACKOFF':
    case 'NODE_NOT_READY':
    case 'HIGH_CPU_UTILIZATION':
    case 'HIGH_MEMORY_UTILIZATION':
      return {
        strategy: 'ESCALATE_UNRECOVERABLE',
        reason: `${cat} cannot be resolved safely by pod deletion; escalates to operator`,
        alternatives: ['Inspect container image / node capacity / resource limits'],
        safetyChecks
      };
    case 'DEPLOYMENT_REPLICA_MISMATCH':
      return {
        strategy: 'RESTORE_DEPLOYMENT_REPLICAS',
        reason: 'Compares desired replicas against baseline floor and restores spec.replicas if scaled down',
        alternatives: ['ROLLBACK_DEPLOYMENT', 'ROLLOUT_RESTART_DEPLOYMENT'],
        safetyChecks
      };
    case 'POD_DELETED':
      return {
        strategy: 'MONITOR_ONLY',
        reason: 'Kubernetes ReplicaSet controller natively reconciles deleted pods unless stalled',
        alternatives: ['RESTORE_DEPLOYMENT_REPLICAS'],
        safetyChecks
      };
    case 'CRASH_LOOP_BACKOFF':
    case 'OOM_KILLED':
    case 'RESTART_SPIKE':
    case 'POD_READINESS_FAILURE':
      return {
        strategy:
          cat === 'POD_READINESS_FAILURE' && policy?.autoRollbackEnabled && (failure?.occurrenceCount ?? 0) >= 3
            ? 'ROLLBACK_DEPLOYMENT'
            : 'RECREATE_UNHEALTHY_POD',
        reason:
          cat === 'POD_READINESS_FAILURE'
            ? 'Unready controller-managed pod scheduled for safe replacement (or rollback if persistent)'
            : `Controller-managed unhealthy pod (${cat}) eligible for safe deletion and replacement`,
        alternatives: ['ROLLOUT_RESTART_DEPLOYMENT', 'ROLLBACK_DEPLOYMENT'],
        safetyChecks
      };
    case 'APP_HEALTH_CHECK_FAILURE':
      return {
        strategy: 'ROLLOUT_RESTART_DEPLOYMENT',
        reason: 'Application health endpoint failing; triggers controlled rolling restart on parent Deployment',
        alternatives: ['ROLLBACK_DEPLOYMENT', 'RECREATE_UNHEALTHY_POD'],
        safetyChecks
      };
    default:
      return {
        strategy: 'MONITOR_ONLY',
        reason: 'Telemetry observed; monitoring controller state',
        alternatives: ['RECREATE_UNHEALTHY_POD', 'ROLLOUT_RESTART_DEPLOYMENT'],
        safetyChecks
      };
  }
}

export function buildFailureAnalysisNotes(
  failure: FailureRecord | null,
  incident: IncidentRecord | null
): {
  summary: string;
  signals: Array<{ label: string; value: string }>;
  recommendation: string;
} {
  const cat = failure?.category ?? incident?.incidentType ?? 'INCIDENT';
  const signals: Array<{ label: string; value: string }> = [];

  if (failure?.telemetry) {
    for (const [k, v] of Object.entries(failure.telemetry)) {
      if (v !== null && v !== undefined && typeof v !== 'object') {
        signals.push({ label: k, value: String(v) });
      }
    }
  }
  if (incident) {
    signals.push({ label: 'incidentType', value: incident.incidentType });
    signals.push({ label: 'originalPod', value: incident.originalPodName });
    if (incident.replacementPodName) {
      signals.push({ label: 'replacementPod', value: incident.replacementPodName });
    }
  }

  switch (cat) {
    case 'DEPLOYMENT_REPLICA_MISMATCH':
      return {
        summary:
          'Deployment available/ready replica count dropped below desired specification or observed healthy baseline.',
        signals,
        recommendation:
          'Verify HPA/manual scale events and restore Deployment spec.replicas to policy baseline floor.'
      };
    case 'CRASH_LOOP_BACKOFF':
    case 'CONTAINER_RESTART_DISRUPTION':
      return {
        summary:
          'Container exited abnormally with non-zero exit code and entered kubelet CrashLoopBackOff backoff cycles.',
        signals,
        recommendation:
          'Inspect container logs for runtime crash cause; recreate pod only if transient or roll back broken revision.'
      };
    case 'OOM_KILLED':
      return {
        summary:
          'Linux kernel OOM killer terminated container (exit code 137) after exceeding cgroup memory limit.',
        signals,
        recommendation:
          'Review container resources.limits.memory vs workload heap/allocation patterns before increasing limits.'
      };
    case 'IMAGE_PULL_BACKOFF':
      return {
        summary:
          'Kubelet failed to pull or locate container image. Pod deletion cannot cure a missing registry artifact.',
        signals,
        recommendation:
          'Escalate to operator: verify container image tag, registry secret, and imagePullPolicy.'
      };
    case 'POD_READINESS_FAILURE':
    case 'POD_UNAVAILABLE':
      return {
        summary:
          'Pod is Running but failing Kubernetes HTTP readinessProbe checks, preventing Service endpoint traffic.',
        signals,
        recommendation:
          'Recreate unhealthy pod or roll back recent Deployment revision if readiness probes persistently fail.'
      };
    case 'POD_DELETED':
      return {
        summary:
          'Pod received deletionTimestamp or disappeared from Kubernetes Watch stream; ReplicaSet reconciliation expected.',
        signals,
        recommendation:
          'Observe ReplicaSet scheduling replacement pod and verify full Deployment readyReplicas restoration.'
      };
    case 'APP_HEALTH_CHECK_FAILURE':
      return {
        summary:
          'Direct HTTP health probe to target application service returned non-2xx status or connection failure.',
        signals,
        recommendation:
          'Execute controlled Deployment rollout restart and verify HTTP 200 readiness across endpoints.'
      };
    default:
      return {
        summary: failure?.message ?? incident?.description ?? 'Kubernetes state anomaly observed by Telemetry Hub.',
        signals,
        recommendation:
          'Inspect correlated Kubernetes events and pod conditions before triggering manual actions.'
      };
  }
}

export function buildHealingCases(params: {
  failures: FailureRecord[];
  incidents: IncidentRecord[];
  remediations: RemediationExecution[];
  scenarios: ChaosScenarioRecord[];
  experiments: Phase2ExperimentResult[];
  policy: PolicyConfigView | null;
}): SelfHealingCase[] {
  const { failures, incidents, remediations, scenarios, experiments, policy } = params;

  const remByFailureId = new Map<string, RemediationExecution[]>();
  for (const r of remediations) {
    const list = remByFailureId.get(r.failureId) ?? [];
    list.push(r);
    remByFailureId.set(r.failureId, list);
  }

  const incById = new Map(incidents.map((i) => [i.incidentId, i]));
  const expById = new Map(experiments.map((e) => [e.experimentId, e]));
  const usedIncidentIds = new Set<string>();
  const usedRemediationIds = new Set<string>();
  const cases: SelfHealingCase[] = [];

  const findScenarioFor = (ns: string, resName: string, depName: string | null, expId: string | null) => {
    if (expId) {
      const byId = scenarios.find((s) => s.scenarioId === expId);
      if (byId) return byId;
    }
    return (
      scenarios.find(
        (s) =>
          s.targetNamespace === ns &&
          (s.targetResourceName === resName || (depName && s.targetDeployment === depName))
      ) ?? null
    );
  };

  for (const failure of failures) {
    const matchingRems = (remByFailureId.get(failure.failureId) ?? []).sort(
      (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
    );
    const remediation =
      (failure.relatedRemediationId
        ? remediations.find((r) => r.remediationId === failure.relatedRemediationId)
        : undefined) ??
      matchingRems[0] ??
      null;
    if (remediation) usedRemediationIds.add(remediation.remediationId);

    let incident = failure.relatedIncidentId ? incById.get(failure.relatedIncidentId) ?? null : null;
    if (!incident) {
      incident =
        incidents.find(
          (i) =>
            i.namespace === failure.namespace &&
            (i.originalPodName === failure.resourceName ||
              (failure.relatedExperimentId && i.relatedExperimentId === failure.relatedExperimentId))
        ) ?? null;
    }
    if (incident) usedIncidentIds.add(incident.incidentId);

    const scenario = findScenarioFor(
      failure.namespace,
      failure.resourceName,
      failure.deploymentName,
      failure.relatedExperimentId ?? incident?.relatedExperimentId ?? null
    );
    const experiment = failure.relatedExperimentId
      ? expById.get(failure.relatedExperimentId) ?? null
      : incident?.relatedExperimentId
        ? expById.get(incident.relatedExperimentId) ?? null
        : null;

    cases.push(
      assembleCase({
        caseId: failure.failureId,
        failure,
        incident,
        remediation,
        scenario,
        experiment,
        policy
      })
    );
  }

  for (const incident of incidents) {
    if (usedIncidentIds.has(incident.incidentId)) continue;
    const scenario = findScenarioFor(
      incident.namespace,
      incident.originalPodName,
      incident.deploymentName,
      incident.relatedExperimentId
    );
    const experiment = incident.relatedExperimentId
      ? expById.get(incident.relatedExperimentId) ?? null
      : null;

    cases.push(
      assembleCase({
        caseId: incident.incidentId,
        failure: null,
        incident,
        remediation: null,
        scenario,
        experiment,
        policy
      })
    );
  }

  for (const rem of remediations) {
    if (usedRemediationIds.has(rem.remediationId)) continue;
    const scenario = findScenarioFor(rem.namespace, rem.targetName, rem.deploymentName, null);
    cases.push(
      assembleCase({
        caseId: rem.remediationId,
        failure: null,
        incident: null,
        remediation: rem,
        scenario,
        experiment: null,
        policy
      })
    );
  }

  return cases.sort((a, b) => new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime());
}

function assembleCase(args: {
  caseId: string;
  failure: FailureRecord | null;
  incident: IncidentRecord | null;
  remediation: RemediationExecution | null;
  scenario: ChaosScenarioRecord | null;
  experiment: Phase2ExperimentResult | null;
  policy: PolicyConfigView | null;
}): SelfHealingCase {
  const { caseId, failure, incident, remediation, scenario, experiment, policy } = args;

  const category = failure?.category ?? remediation?.failureCategory ?? incident?.incidentType ?? 'INCIDENT';
  const severity = (failure?.severity ?? (incident?.severity as SelfHealingCase['severity']) ?? 'HIGH') as SelfHealingCase['severity'];
  const namespace = failure?.namespace ?? remediation?.namespace ?? incident?.namespace ?? 'kubepulse';
  const resourceKind = failure?.resourceKind ?? remediation?.targetKind ?? 'Pod';
  const resourceName = failure?.resourceName ?? remediation?.targetName ?? incident?.originalPodName ?? 'unknown';
  const deploymentName = failure?.deploymentName ?? remediation?.deploymentName ?? incident?.deploymentName ?? null;
  const detectedAt = failure?.firstObservedAt ?? incident?.detectionTimestamp ?? remediation?.startedAt ?? new Date().toISOString();

  const remStatus = remediation?.status ?? null;
  const incStatus = incident?.status ?? null;
  const failStatus = failure?.status ?? null;

  const verifiedRecovered =
    remStatus === 'SUCCEEDED' ||
    incStatus === 'RECOVERED' ||
    (failStatus === 'RESOLVED' && remStatus !== 'FAILED' && remStatus !== 'ESCALATED');

  const isEscalated = remStatus === 'ESCALATED' || failStatus === 'ESCALATED';
  const isFailed =
    remStatus === 'FAILED' || incStatus === 'FAILED' || incStatus === 'TIMED_OUT';
  const isVerifying =
    !verifiedRecovered &&
    !isEscalated &&
    !isFailed &&
    (remStatus === 'VERIFYING' || incStatus === 'RECOVERING');

  const overallStatus: SelfHealingCase['overallStatus'] = verifiedRecovered
    ? 'RECOVERED'
    : isEscalated
      ? 'ESCALATED'
      : isFailed
        ? 'FAILED'
        : isVerifying
          ? 'VERIFYING'
          : 'ACTIVE';

  const policyPreview = previewPolicyDecision(failure, incident, policy);

  // Stage 1: DETECT
  const detectStage: HealingStageInfo = {
    key: 'detect',
    title: 'Detect',
    subtitle: 'Failure & Signal Capture',
    state: 'completed',
    summary: failure?.message ?? incident?.description ?? remediation?.message ?? `${category} detected on ${resourceName}`,
    timestamp: detectedAt
  };

  // Stage 2: UNDERSTAND
  const understandState: HealingStageState =
    remediation || incident || failure?.telemetry || verifiedRecovered || isEscalated
      ? 'completed'
      : 'in_progress';
  const understandStage: HealingStageInfo = {
    key: 'understand',
    title: 'Understand',
    subtitle: 'Classification & Context',
    state: understandState,
    summary: buildFailureAnalysisNotes(failure, incident).summary,
    timestamp: failure?.lastObservedAt ?? incident?.observationTimestamp ?? detectedAt
  };

  // Stage 3: DECIDE
  let decideState: HealingStageState = 'pending';
  let decideSummary = `Policy preview: ${policyPreview.strategy}`;
  if (remediation) {
    decideState = 'completed';
    decideSummary = `${remediation.strategy} (${remediation.triggeredBy}) — ${remediation.message}`;
  } else if (incStatus === 'RECOVERED' || incStatus === 'RECOVERING') {
    decideState = 'completed';
    decideSummary = 'Kubernetes controller reconciliation monitored without destructive mutation';
  } else if (failStatus === 'OPEN') {
    decideState = 'in_progress';
  }
  const decideStage: HealingStageInfo = {
    key: 'decide',
    title: 'Decide',
    subtitle: 'Policy & Strategy Gate',
    state: decideState,
    summary: decideSummary,
    timestamp: remediation?.startedAt ?? null
  };

  // Stage 4: FIX
  let fixState: HealingStageState = 'pending';
  let fixSummary = 'Awaiting remediation execution';
  if (remediation) {
    if (remStatus === 'EXECUTING' || remStatus === 'PENDING') {
      fixState = 'in_progress';
      fixSummary = `Executing ${remediation.strategy} on ${remediation.targetKind}/${remediation.targetName}`;
    } else if (remStatus === 'ESCALATED' || remStatus === 'SKIPPED') {
      fixState = 'skipped';
      fixSummary = remediation.message;
    } else if (remStatus === 'FAILED' && !remediation.afterState) {
      fixState = 'failed';
      fixSummary = remediation.message;
    } else {
      fixState = 'completed';
      fixSummary = remediation.message;
    }
  } else if (incStatus === 'RECOVERED' || incStatus === 'RECOVERING') {
    fixState = incStatus === 'RECOVERED' ? 'completed' : 'in_progress';
    fixSummary = incident?.replacementPodName
      ? `ReplicaSet scheduled replacement Pod ${incident.replacementPodName}`
      : 'Kubernetes controller reconciling target workload';
  } else if (isEscalated) {
    fixState = 'skipped';
    fixSummary = 'Skipped unsafe mutation; escalated to operator';
  }
  const fixStage: HealingStageInfo = {
    key: 'fix',
    title: 'Fix',
    subtitle: 'Controlled Remediation',
    state: fixState,
    summary: fixSummary,
    timestamp: remediation?.startedAt ?? null
  };

  // Stage 5: VERIFY (NEVER completed until verified!)
  let verifyState: HealingStageState = 'pending';
  let verifySummary = 'Awaiting independent Kubernetes verification';
  if (verifiedRecovered) {
    verifyState = 'completed';
    verifySummary =
      remediation?.verificationSummary ??
      (incident?.replacementPodName
        ? `Replacement Pod ${incident.replacementPodName} verified Ready & Deployment capacity restored`
        : 'Kubernetes resources verified healthy and Ready');
  } else if (isFailed) {
    verifyState = 'failed';
    verifySummary =
      remediation?.verificationSummary ??
      `Verification failed or timed out (${incStatus ?? remStatus})`;
  } else if (isEscalated) {
    verifyState = 'skipped';
    verifySummary = remediation?.verificationSummary ?? 'Verification skipped: escalation required';
  } else if (isVerifying) {
    verifyState = 'awaiting_verification';
    verifySummary = 'Polling live Kubernetes API for Pod readiness and Deployment availableReplicas';
  }
  const verifyStage: HealingStageInfo = {
    key: 'verify',
    title: 'Verify',
    subtitle: 'Independent K8s Proof',
    state: verifyState,
    summary: verifySummary,
    timestamp: remediation?.completedAt ?? incident?.recoveryTimestamp ?? null
  };

  // Stage 6: LEARN
  let learnState: HealingStageState = 'pending';
  let learnSummary = 'Pending terminal outcome before recording audit lessons';
  if (verifiedRecovered || isEscalated || isFailed) {
    learnState = verifiedRecovered ? 'completed' : isFailed ? 'failed' : 'completed';
    const dur = remediation?.durationMs ?? incident?.observedRecoveryTimeMs;
    learnSummary = verifiedRecovered
      ? `Outcome recorded: RECOVERED${dur !== null && dur !== undefined ? ` in ${(dur / 1000).toFixed(2)}s` : ''}`
      : isEscalated
        ? 'Outcome recorded: ESCALATED for manual root-cause resolution'
        : 'Outcome recorded: FAILED verification (auto-retry / escalation enforced)';
  }
  const learnStage: HealingStageInfo = {
    key: 'learn',
    title: 'Learn',
    subtitle: 'Audit & Recurrence Guard',
    state: learnState,
    summary: learnSummary,
    timestamp: remediation?.completedAt ?? incident?.recoveryTimestamp ?? failure?.resolvedAt ?? null
  };

  const stages: Record<HealingStageKey, HealingStageInfo> = {
    detect: detectStage,
    understand: understandStage,
    decide: decideStage,
    fix: fixStage,
    verify: verifyStage,
    learn: learnStage
  };

  const activeStage: HealingStageKey =
    overallStatus === 'RECOVERED'
      ? 'learn'
      : overallStatus === 'ESCALATED'
        ? 'learn'
        : overallStatus === 'FAILED'
          ? 'verify'
          : overallStatus === 'VERIFYING'
            ? 'verify'
            : fixState === 'in_progress'
              ? 'fix'
              : decideState === 'in_progress'
                ? 'decide'
                : 'understand';

  const resolvedAt =
    remediation?.completedAt ?? incident?.recoveryTimestamp ?? failure?.resolvedAt ?? null;
  const durationMs =
    remediation?.durationMs ?? incident?.observedRecoveryTimeMs ?? null;

  return {
    caseId,
    title: `${category} on ${resourceName}`,
    category,
    severity,
    namespace,
    resourceKind,
    resourceName,
    deploymentName,
    overallStatus,
    detectedAt,
    resolvedAt,
    durationMs,
    failure,
    incident,
    remediation,
    relatedScenario: scenario,
    relatedExperiment: experiment,
    stages,
    activeStage
  };
}

export function buildActivityFeed(params: {
  failures: FailureRecord[];
  incidents: IncidentRecord[];
  remediations: RemediationExecution[];
  scenarios: ChaosScenarioRecord[];
  events: NormalizedK8sEvent[];
}): ActivityItem[] {
  const items: ActivityItem[] = [];

  for (const f of params.failures.slice(0, 15)) {
    items.push({
      id: `act-f-${f.failureId}`,
      timestamp: f.lastObservedAt || f.firstObservedAt,
      kind: 'failure',
      tone: f.status === 'RESOLVED' ? 'ok' : f.status === 'ESCALATED' ? 'err' : 'warn',
      title: f.status === 'RESOLVED' ? `Resolved: ${f.category}` : `Failure Detected: ${f.category}`,
      detail: `${f.namespace}/${f.resourceName} — ${f.message}`,
      namespace: f.namespace,
      targetPage: 'self-healing',
      targetCaseId: f.failureId
    });
  }

  for (const r of params.remediations.slice(0, 15)) {
    items.push({
      id: `act-r-${r.remediationId}`,
      timestamp: r.completedAt ?? r.startedAt,
      kind: 'remediation',
      tone: r.status === 'SUCCEEDED' ? 'ok' : r.status === 'FAILED' || r.status === 'ESCALATED' ? 'err' : 'info',
      title: `Remediation ${r.status}: ${r.strategy}`,
      detail: `${r.namespace}/${r.targetName} — ${r.verificationSummary ?? r.message}`,
      namespace: r.namespace,
      targetPage: 'self-healing',
      targetCaseId: r.failureId
    });
  }

  for (const inc of params.incidents.slice(0, 12)) {
    items.push({
      id: `act-i-${inc.incidentId}`,
      timestamp: inc.recoveryTimestamp ?? inc.detectionTimestamp,
      kind: 'incident',
      tone: inc.status === 'RECOVERED' ? 'ok' : inc.status === 'FAILED' || inc.status === 'TIMED_OUT' ? 'err' : 'warn',
      title: `Incident ${inc.status}: ${inc.incidentType}`,
      detail: `${inc.namespace}/${inc.originalPodName}${inc.replacementPodName ? ` -> ${inc.replacementPodName}` : ''}`,
      namespace: inc.namespace,
      targetPage: 'incidents',
      targetCaseId: inc.incidentId
    });
  }

  for (const s of params.scenarios.slice(0, 10)) {
    items.push({
      id: `act-s-${s.scenarioId}`,
      timestamp: s.endTime ?? s.startTime,
      kind: 'chaos',
      tone: s.status === 'COMPLETED' ? 'info' : s.status === 'FAILED' ? 'err' : 'warn',
      title: `Chaos ${s.status}: ${s.type}`,
      detail: `${s.targetNamespace}/${s.targetResourceName ?? s.targetDeployment} — ${s.observedImpact}`,
      namespace: s.targetNamespace,
      targetPage: 'chaos'
    });
  }

  for (const ev of params.events.slice(0, 10)) {
    items.push({
      id: `act-e-${ev.eventId}`,
      timestamp: ev.sourceTimestamp ?? ev.observedTimestamp,
      kind: 'k8s-event',
      tone: ev.eventType === 'Warning' ? 'warn' : 'info',
      title: `K8s Event: ${ev.reason}`,
      detail: `${ev.namespace}/${ev.involvedObjectName} — ${ev.message}`,
      namespace: ev.namespace,
      targetPage: 'telemetry'
    });
  }

  return items
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, 25);
}
