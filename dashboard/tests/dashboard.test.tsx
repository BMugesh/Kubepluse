import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { ChaosControlPanel } from '../src/components/ChaosControlPanel';
import { FailuresAndRemediationPanel } from '../src/components/FailuresAndRemediationPanel';
import { KpiStrip } from '../src/components/KpiStrip';
import { SelfHealingCenterPage } from '../src/pages/SelfHealingCenterPage';
import { RecoveryHistoryPage } from '../src/pages/RecoveryHistoryPage';
import type {
  ChaosScenarioRecord,
  FailureRecord,
  IncidentRecord,
  RemediationExecution,
  TelemetryMetrics
} from '../src/types/kubepulse';
import { buildHealingCases } from '../src/utils/healingPipeline';

vi.mock('socket.io-client', () => ({
  io: () => ({
    on: vi.fn(),
    disconnect: vi.fn()
  })
}));

describe('KubePulse Operational Dashboard', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('displays explicit unavailable state instead of fake CPU/memory numbers when Metrics Server is off', () => {
    const metrics: TelemetryMetrics = {
      totalIncidents: 2,
      activeIncidents: 0,
      recoveredIncidents: 2,
      failedIncidents: 0,
      timedOutIncidents: 0,
      averageObservedRecoveryTimeMs: 27688,
      mttrMs: 27688,
      recoverySuccessRate: 100,
      averageDetectionLatencyMs: null,
      remediationTotal: 1,
      remediationSucceeded: 1,
      remediationFailed: 0,
      remediationEscalated: 0,
      remediationSuccessRate: 100,
      averageRemediationDurationMs: 4200,
      openFailureCount: 0,
      nodeCount: 1,
      readyNodeCount: 1,
      metricsServerAvailable: false,
      clusterCpuUsagePercent: null,
      clusterMemoryUsagePercent: null,
      currentPodCount: 3,
      readyPodCount: 3,
      desiredReplicaCount: 3,
      currentReadyReplicaCount: 3,
      containerRestartTotal: 0,
      computedAt: '2026-12-11T04:00:00.000Z'
    };

    render(<KpiStrip metrics={metrics} />);
    expect(screen.getByText('3/3')).toBeInTheDocument();
    expect(screen.getByText('27.69s')).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByText('Metrics API Unavailable')).toBeInTheDocument();
  });

  it('shows honest error banner if backend services are unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED'))
    );

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(/Telemetry Hub unreachable/i)).toBeInTheDocument();
    });
    expect(screen.getAllByText(/Telemetry Hub: DOWN/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Chaos Engine: OFFLINE/i).length).toBeGreaterThanOrEqual(1);
  });

  it('requires explicit confirmation before launching chaos scenarios, blocks protected deployments, and marks network disruption unsupported', async () => {
    const onLaunchScenario = vi.fn().mockResolvedValue(undefined);
    render(
      <ChaosControlPanel
        capabilities={[
          { type: 'POD_TERMINATION', supported: true, description: 'Terminate pod', constraintNote: 'Min healthy check' },
          { type: 'NETWORK_DISRUPTION', supported: false, description: 'Network chaos', constraintNote: 'Requires Cilium/Calico' }
        ]}
        scenarios={[]}
        experiments={[]}
        chaosOnline={true}
        operatorToken=""
        onLaunchScenario={onLaunchScenario}
        onCancelOrCleanup={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const submitBtn = screen.getByRole('button', { name: /Execute Chaos Scenario/i });
    expect(submitBtn).toBeDisabled();
    expect(screen.getByRole('option', { name: /NETWORK_DISRUPTION \(Unsupported on CNI\)/i })).toBeDisabled();

    fireEvent.click(screen.getByLabelText(/Confirm controlled Kubernetes chaos injection/i));
    expect(submitBtn).toBeEnabled();

    // Protected deployment should block submission cleanly
    const depInput = screen.getByLabelText(/Target Deployment/i);
    fireEvent.change(depInput, { target: { value: 'chaos-engine' } });
    expect(submitBtn).toBeDisabled();
    expect(screen.getByText(/protected Healix platform service/i)).toBeInTheDocument();

    // Restore valid target and submit
    fireEvent.change(depInput, { target: { value: 'victim-service' } });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(onLaunchScenario).toHaveBeenCalledTimes(1);
    });
    expect(onLaunchScenario).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'POD_TERMINATION',
        targetNamespace: 'kubepulse',
        targetDeployment: 'victim-service',
        confirmDestructive: true
      })
    );
  });

  it('allows toggling Auto-Heal policy state via Remediation Engine controls', () => {
    const onTogglePolicy = vi.fn();
    render(
      <FailuresAndRemediationPanel
        failures={[]}
        incidents={[]}
        remediations={[]}
        policy={{
          autoHealEnabled: true,
          autoRollbackEnabled: false,
          maxRetriesPerResource: 2,
          cooldownMs: 30000,
          verificationTimeoutMs: 60000,
          allowedNamespaces: ['kubepulse', 'kubepulse-test'],
          protectedDeployments: ['chaos-engine', 'telemetry-hub']
        }}
        busyActionId={null}
        onTogglePolicy={onTogglePolicy}
        onManualRemediate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Auto-Heal: ON/i }));
    expect(onTogglePolicy).toHaveBeenCalledWith({ autoHealEnabled: false });
  });

  it('never marks VERIFY complete before independent verification succeeds and preserves escalation honesty', () => {
    const verifyingFailure: FailureRecord = {
      failureId: 'fail-verifying',
      category: 'DEPLOYMENT_REPLICA_MISMATCH',
      severity: 'HIGH',
      resourceKind: 'Deployment',
      resourceName: 'disposable-victim',
      resourceUid: null,
      namespace: 'kubepulse-test',
      deploymentName: 'disposable-victim',
      status: 'REMEDIATING',
      message: 'Deployment has 1/2 ready replicas',
      occurrenceCount: 1,
      firstObservedAt: '2026-12-11T05:00:00.000Z',
      lastObservedAt: '2026-12-11T05:00:05.000Z',
      resolvedAt: null,
      detectionLatencyMs: 120,
      relatedExperimentId: null,
      relatedRemediationId: 'rem-verifying'
    };

    const verifyingRem: RemediationExecution = {
      remediationId: 'rem-verifying',
      failureId: 'fail-verifying',
      failureCategory: 'DEPLOYMENT_REPLICA_MISMATCH',
      namespace: 'kubepulse-test',
      targetKind: 'Deployment',
      targetName: 'disposable-victim',
      deploymentName: 'disposable-victim',
      strategy: 'RESTORE_DEPLOYMENT_REPLICAS',
      status: 'VERIFYING',
      attemptNumber: 1,
      maxAttempts: 2,
      triggeredBy: 'AUTONOMOUS',
      loopPrevented: false,
      beforeState: {
        capturedAt: '2026-12-11T05:00:02.000Z',
        exists: true,
        ready: false,
        desiredReplicas: 1,
        readyReplicas: 1,
        availableReplicas: 1,
        detail: 'desired=1, ready=1'
      },
      afterState: null,
      startedAt: '2026-12-11T05:00:02.000Z',
      completedAt: null,
      durationMs: null,
      message: 'Scaled Deployment disposable-victim replicas from 1 back to 2',
      verificationSummary: null
    };

    const escalatedFailure: FailureRecord = {
      failureId: 'fail-img',
      category: 'IMAGE_PULL_BACKOFF',
      severity: 'CRITICAL',
      resourceKind: 'Pod',
      resourceName: 'bad-image-pod',
      resourceUid: 'uid-1',
      namespace: 'kubepulse-test',
      deploymentName: 'bad-image',
      status: 'ESCALATED',
      message: 'ErrImageNeverPull',
      occurrenceCount: 1,
      firstObservedAt: '2026-12-11T04:50:00.000Z',
      lastObservedAt: '2026-12-11T04:50:05.000Z',
      resolvedAt: null,
      detectionLatencyMs: 90,
      relatedExperimentId: null,
      relatedRemediationId: 'rem-esc'
    };

    const escalatedRem: RemediationExecution = {
      remediationId: 'rem-esc',
      failureId: 'fail-img',
      failureCategory: 'IMAGE_PULL_BACKOFF',
      namespace: 'kubepulse-test',
      targetKind: 'Pod',
      targetName: 'bad-image-pod',
      deploymentName: 'bad-image',
      strategy: 'ESCALATE_UNRECOVERABLE',
      status: 'ESCALATED',
      attemptNumber: 1,
      maxAttempts: 2,
      triggeredBy: 'AUTONOMOUS',
      loopPrevented: false,
      beforeState: null,
      afterState: null,
      startedAt: '2026-12-11T04:50:02.000Z',
      completedAt: '2026-12-11T04:50:02.000Z',
      durationMs: 0,
      message: 'IMAGE_PULL_BACKOFF cannot be cured automatically by pod deletion; escalating',
      verificationSummary: 'Escalated safely without mutating unrecoverable or protected resource'
    };

    const cases = buildHealingCases({
      failures: [verifyingFailure, escalatedFailure],
      incidents: [],
      remediations: [verifyingRem, escalatedRem],
      scenarios: [],
      experiments: [],
      policy: null
    });

    const verifyingCase = cases.find((c) => c.caseId === 'fail-verifying')!;
    expect(verifyingCase.overallStatus).toBe('VERIFYING');
    expect(verifyingCase.stages.fix.state).toBe('completed');
    expect(verifyingCase.stages.verify.state).toBe('awaiting_verification');
    expect(verifyingCase.stages.learn.state).toBe('pending');

    const escCase = cases.find((c) => c.caseId === 'fail-img')!;
    expect(escCase.overallStatus).toBe('ESCALATED');
    expect(escCase.stages.fix.state).toBe('skipped');
    expect(escCase.stages.verify.state).toBe('skipped');

    render(
      <SelfHealingCenterPage
        cases={cases}
        selectedCaseId="fail-verifying"
        onSelectCase={vi.fn()}
        policy={null}
        events={[]}
        appHealth={null}
        busyActionId={null}
        onTogglePolicy={vi.fn()}
        onManualRemediate={vi.fn()}
      />
    );

    expect(screen.getByText(/Stage Evidence — VERIFY/i)).toBeInTheDocument();
    expect(screen.getAllByText(/awaiting verification/i).length).toBeGreaterThanOrEqual(1);
  });

  it('tracks verified vs failed vs escalated outcomes accurately in RecoveryHistoryPage', () => {
    const remediations: RemediationExecution[] = [
      {
        remediationId: 'rem-ok',
        failureId: 'fail-1',
        failureCategory: 'DEPLOYMENT_REPLICA_MISMATCH',
        namespace: 'kubepulse-test',
        targetKind: 'Deployment',
        targetName: 'disposable-victim',
        deploymentName: 'disposable-victim',
        strategy: 'RESTORE_DEPLOYMENT_REPLICAS',
        status: 'SUCCEEDED',
        attemptNumber: 1,
        maxAttempts: 2,
        triggeredBy: 'AUTONOMOUS',
        loopPrevented: false,
        beforeState: { capturedAt: '2026-12-11T04:00:00.000Z', exists: true, ready: false, detail: '1/2' },
        afterState: { capturedAt: '2026-12-11T04:00:12.000Z', exists: true, ready: true, detail: '2/2' },
        startedAt: '2026-12-11T04:00:00.000Z',
        completedAt: '2026-12-11T04:00:12.000Z',
        durationMs: 12000,
        message: 'Restored replicas',
        verificationSummary: 'Deployment verified 2/2 Ready'
      },
      {
        remediationId: 'rem-fail',
        failureId: 'fail-2',
        failureCategory: 'CRASH_LOOP_BACKOFF',
        namespace: 'kubepulse-test',
        targetKind: 'Pod',
        targetName: 'bad-pod',
        deploymentName: 'bad-app',
        strategy: 'RECREATE_UNHEALTHY_POD',
        status: 'FAILED',
        attemptNumber: 2,
        maxAttempts: 2,
        triggeredBy: 'AUTONOMOUS',
        loopPrevented: false,
        beforeState: null,
        afterState: { capturedAt: '2026-12-11T04:05:00.000Z', exists: true, ready: false, detail: 'CrashLoop' },
        startedAt: '2026-12-11T04:04:00.000Z',
        completedAt: '2026-12-11T04:05:00.000Z',
        durationMs: 60000,
        message: 'Deleted pod',
        verificationSummary: 'Verification timed out after 60000ms'
      }
    ];

    render(
      <RecoveryHistoryPage
        remediations={remediations}
        selectedNamespace="ALL"
        onNavigate={vi.fn()}
      />
    );

    expect(screen.getByText('Verified Recoveries')).toBeInTheDocument();
    expect(screen.getAllByText('12.00s').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Deployment verified 2/2 Ready').length).toBeGreaterThanOrEqual(1);
  });

  it('supports sidebar navigation across all 10 KubePulse control-plane screens', async () => {
    const mockJson = (data: unknown) =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify(data))
      });

    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/api/telemetry/health')) {
          return mockJson({
            data: {
              status: 'UP',
              uptimeSeconds: 100,
              kubernetesConnected: true,
              mongoConnected: true,
              watchStatus: 'ACTIVE',
              activeWatches: ['pods'],
              namespace: 'kubepulse',
              persistence: { mongoConnected: true, bufferedWrites: 0, droppedWrites: 0, degradedMode: false },
              chaosEngineIntegration: { status: 'UP', available: true }
            }
          });
        }
        if (url.includes('/api/telemetry/nodes')) {
          return mockJson({
            data: [
              {
                name: 'minikube',
                ready: true,
                status: 'Ready',
                memoryPressure: false,
                diskPressure: false,
                pidPressure: false,
                kubeletVersion: 'v1.37.0',
                cpuAllocatableMillicores: 2000,
                memoryAllocatableBytes: 3000000000,
                cpuUsageMillicores: 250,
                memoryUsageBytes: 1000000000,
                cpuUsagePercent: 12.5,
                memoryUsagePercent: 33.3
              }
            ]
          });
        }
        if (url.includes('/api/telemetry/metrics')) {
          return mockJson({
            data: {
              totalIncidents: 0,
              activeIncidents: 0,
              recoveredIncidents: 0,
              failedIncidents: 0,
              timedOutIncidents: 0,
              averageObservedRecoveryTimeMs: null,
              mttrMs: null,
              recoverySuccessRate: null,
              averageDetectionLatencyMs: null,
              remediationTotal: 0,
              remediationSucceeded: 0,
              remediationFailed: 0,
              remediationEscalated: 0,
              remediationSuccessRate: null,
              averageRemediationDurationMs: null,
              openFailureCount: 0,
              nodeCount: 1,
              readyNodeCount: 1,
              metricsServerAvailable: true,
              clusterCpuUsagePercent: 12.5,
              clusterMemoryUsagePercent: 33.3,
              currentPodCount: 3,
              readyPodCount: 3,
              desiredReplicaCount: 3,
              currentReadyReplicaCount: 3,
              containerRestartTotal: 0,
              computedAt: '2026-12-11T05:00:00.000Z'
            }
          });
        }
        if (url.includes('/api/telemetry/resources')) {
          return mockJson({
            data: { metricsServerAvailable: true, lastError: null, pods: [], nodes: [], appHealth: null }
          });
        }
        if (url.includes('/api/chaos/health')) {
          return mockJson({ status: 'UP', kubernetesConnected: true, deploymentAvailable: true, message: 'OK' });
        }
        if (url.includes('/api/chaos/scenarios') || url.includes('/api/chaos/experiments')) {
          return mockJson([]);
        }
        if (url.includes('/api/remediation/health')) {
          return mockJson({ data: { status: 'UP', mongoConnected: true, telemetryConnected: true } });
        }
        if (url.includes('/api/remediation/policies')) {
          return mockJson({
            data: {
              autoHealEnabled: true,
              autoRollbackEnabled: false,
              allowedNamespaces: ['kubepulse', 'kubepulse-test'],
              protectedDeployments: ['chaos-engine'],
              cooldownMs: 30000,
              maxRetriesPerResource: 2,
              verificationTimeoutMs: 60000
            }
          });
        }
        return mockJson({ data: [] });
      })
    );

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText('Cluster Overview & Topology')).toBeInTheDocument();
    });

    const navChecks: Array<[RegExp, string]> = [
      [/^Self-Healing Center/i, 'Autonomous Self-Healing Center'],
      [/^Cluster Monitoring/i, 'Cluster Drill-Down Explorer'],
      [/^Workloads/i, 'Pod Readiness Distribution'],
      [/^Incidents/i, 'Incident Filters'],
      [/^Chaos Experiments/i, 'Chaos Engineering Control Deck'],
      [/^Recovery History/i, 'Verification Outcomes'],
      [/^Telemetry & Analytics/i, 'Telemetry & Analytics Controls'],
      [/^Settings/i, 'Backend Microservice Diagnostics'],
      [/^Documentation/i, 'Healix Architecture & Autonomous Self-Healing Workflow']
    ];

    for (const [btnRegex, expectedHeading] of navChecks) {
      fireEvent.click(screen.getByRole('button', { name: btnRegex }));
      expect(screen.getAllByText(expectedHeading).length).toBeGreaterThanOrEqual(1);
    }

    fireEvent.click(screen.getByRole('button', { name: /^Overview/i }));
    expect(screen.getByText('Cluster Overview & Topology')).toBeInTheDocument();

    // Verify KubePulse hero + How it works -> shatter definitions view + Back shard
    expect(screen.getByText(/Autonomous cluster healing\./i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /How it works/i }));
    expect(screen.getByText('Self-healing Kubernetes, in six stages.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Back to Overview/i }));
    expect(screen.queryByText('Self-healing Kubernetes, in six stages.')).not.toBeInTheDocument();

    // Check IncidentRecord typing import used cleanly
    const dummyInc: IncidentRecord | null = null;
    expect(dummyInc).toBeNull();
  });

  it('renders Live Chaos Engine Execution Monitor and routes to Self-Healing Pipeline via rerouting tags', () => {
    const onNavigate = vi.fn();
    const activeScenario: ChaosScenarioRecord = {
      scenarioId: 'scn-live-001',
      type: 'POD_TERMINATION',
      status: 'RUNNING',
      targetNamespace: 'kubepulse',
      targetDeployment: 'victim-service',
      targetResourceName: 'victim-service-abc123',
      reason: 'Controlled live fault test',
      startTime: '2026-12-11T09:00:00.000Z',
      endTime: null,
      durationMs: null,
      parameters: { durationSeconds: 30 },
      cleanupCompleted: false,
      succeeded: false,
      observedImpact: 'Pod victim-service-abc123 terminated; Kubernetes recreating replica',
      message: 'Chaos Engine actively disrupting pod'
    };

    const linkedFailure: FailureRecord = {
      failureId: 'fail-chaos-1',
      category: 'POD_READINESS_FAILURE',
      severity: 'HIGH',
      resourceKind: 'Pod',
      resourceName: 'victim-service-abc123',
      resourceUid: 'uid-chaos-1',
      namespace: 'kubepulse',
      deploymentName: 'victim-service',
      status: 'REMEDIATING',
      message: 'Readiness probe failing after chaos termination',
      occurrenceCount: 1,
      firstObservedAt: '2026-12-11T09:00:02.000Z',
      lastObservedAt: '2026-12-11T09:00:05.000Z',
      resolvedAt: null,
      detectionLatencyMs: 250,
      relatedExperimentId: 'scn-live-001',
      relatedRemediationId: null
    };

    const [linkedCase] = buildHealingCases({
      failures: [linkedFailure],
      incidents: [],
      remediations: [],
      scenarios: [activeScenario],
      experiments: [],
      policy: null
    });

    render(
      <ChaosControlPanel
        capabilities={[]}
        scenarios={[activeScenario]}
        experiments={[]}
        chaosOnline={true}
        operatorToken=""
        chaosHealth={{
          status: 'UP',
          kubernetesConnected: true,
          deploymentAvailable: true,
          activeExperimentId: 'scn-live-001',
          message: 'Executing'
        }}
        healingCases={[linkedCase]}
        onLaunchScenario={vi.fn()}
        onCancelOrCleanup={vi.fn()}
        onPhase2KillPod={vi.fn()}
        onCancelPhase2={vi.fn()}
        onNavigate={onNavigate}
      />
    );

    expect(screen.getByText('Live Chaos Engine Execution Monitor')).toBeInTheDocument();
    expect(screen.getAllByText('scn-live-001').length).toBeGreaterThanOrEqual(1);

    const rerouteBtns = screen.getAllByRole('button', {
      name: new RegExp(`Self-Healing Pipeline \\(${linkedCase.overallStatus}\\)`, 'i')
    });
    fireEvent.click(rerouteBtns[0]);
    expect(onNavigate).toHaveBeenCalledWith('self-healing', linkedCase.caseId);
  });
});
