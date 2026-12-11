import type { DatabaseManager } from '../config/database.js';
import type { TelemetryMetrics } from '../types/incident.types.js';
import type { FailureClassifierService } from './failure-classifier.service.js';
import type { IncidentDetectionService } from './incident-detection.service.js';
import type { IncidentPersistenceService } from './incident-persistence.service.js';
import type { PodDiscoveryService } from './pod-discovery.service.js';
import type { RecoveryCalculatorService } from './recovery-calculator.service.js';
import type { ResourceMetricsService } from './resource-metrics.service.js';

export class MetricsService {
  constructor(
    private readonly podDiscovery: PodDiscoveryService,
    private readonly incidentDetection: IncidentDetectionService,
    private readonly persistenceService: IncidentPersistenceService,
    private readonly recoveryCalculator: RecoveryCalculatorService,
    private readonly databaseManager: DatabaseManager,
    private readonly failureClassifier?: FailureClassifierService,
    private readonly resourceMetrics?: ResourceMetricsService
  ) {}

  async getMetrics(): Promise<TelemetryMetrics> {
    const victimPods = this.podDiscovery.getVictimPods();
    const victimDeployment = this.podDiscovery.getVictimDeployment();

    const currentPodCount = victimPods.length;
    const readyPodCount = victimPods.filter((p) => p.ready).length;
    const containerRestartTotal = victimPods.reduce((sum, p) => sum + p.restartCount, 0);
    const desiredReplicaCount = victimDeployment?.desiredReplicas ?? 0;
    const currentReadyReplicaCount = victimDeployment?.readyReplicas ?? readyPodCount;

    const resourceSnapshot = this.resourceMetrics?.getSnapshot();
    const nodes = resourceSnapshot?.nodes ?? [];
    const nodeCount = nodes.length;
    const readyNodeCount = nodes.filter((n) => n.ready).length;
    const cpuValues = nodes.map((n) => n.cpuUsagePercent).filter((v): v is number => v !== null);
    const memValues = nodes.map((n) => n.memoryUsagePercent).filter((v): v is number => v !== null);
    const clusterCpuUsagePercent =
      cpuValues.length > 0
        ? Number((cpuValues.reduce((s, v) => s + v, 0) / cpuValues.length).toFixed(1))
        : null;
    const clusterMemoryUsagePercent =
      memValues.length > 0
        ? Number((memValues.reduce((s, v) => s + v, 0) / memValues.length).toFixed(1))
        : null;
    const openFailureCount = this.failureClassifier?.getActiveFailures().length ?? 0;

    if (this.databaseManager.isConnected()) {
      try {
        const [stats, remStats] = await Promise.all([
          this.persistenceService.getIncidentAggregateStats(),
          this.persistenceService.getRemediationAggregateStats()
        ]);
        const completed = stats.recoveredIncidents + stats.failedIncidents + stats.timedOutIncidents;
        const recoverySuccessRate =
          completed > 0 ? Number(((stats.recoveredIncidents / completed) * 100).toFixed(2)) : null;

        const remCompleted = remStats.succeeded + remStats.failed + remStats.escalated;
        const remediationSuccessRate =
          remCompleted > 0 ? Number(((remStats.succeeded / remCompleted) * 100).toFixed(2)) : null;

        return {
          totalIncidents: stats.totalIncidents,
          activeIncidents: stats.activeIncidents,
          recoveredIncidents: stats.recoveredIncidents,
          failedIncidents: stats.failedIncidents,
          timedOutIncidents: stats.timedOutIncidents,
          averageObservedRecoveryTimeMs: stats.averageObservedRecoveryTimeMs,
          minObservedRecoveryTimeMs: stats.minObservedRecoveryTimeMs,
          maxObservedRecoveryTimeMs: stats.maxObservedRecoveryTimeMs,
          mttrMs: stats.averageObservedRecoveryTimeMs,
          recoverySuccessRate,
          averageDetectionLatencyMs: remStats.averageDetectionLatencyMs,
          remediationTotal: remStats.total,
          remediationSucceeded: remStats.succeeded,
          remediationFailed: remStats.failed,
          remediationEscalated: remStats.escalated,
          remediationSuccessRate,
          averageRemediationDurationMs: remStats.averageDurationMs,
          openFailureCount,
          nodeCount,
          readyNodeCount,
          metricsServerAvailable: resourceSnapshot?.metricsServerAvailable ?? false,
          clusterCpuUsagePercent,
          clusterMemoryUsagePercent,
          currentPodCount,
          readyPodCount,
          desiredReplicaCount,
          currentReadyReplicaCount,
          containerRestartTotal,
          computedAt: new Date().toISOString()
        };
      } catch {
        // Fall through to in-memory snapshot if DB read fails transiently
      }
    }

    const inMemory = this.incidentDetection.getRecentIncidents();
    const activeIncidents = inMemory.filter((i) =>
      ['DETECTED', 'INVESTIGATING', 'RECOVERING'].includes(i.status)
    ).length;
    const recoveredIncidents = inMemory.filter((i) => i.status === 'RECOVERED').length;
    const failedIncidents = inMemory.filter((i) => i.status === 'FAILED').length;
    const timedOutIncidents = inMemory.filter((i) => i.status === 'TIMED_OUT').length;
    const completed = recoveredIncidents + failedIncidents + timedOutIncidents;
    const mttr = this.recoveryCalculator.computeMttrSummary(inMemory);

    return {
      totalIncidents: inMemory.length,
      activeIncidents,
      recoveredIncidents,
      failedIncidents,
      timedOutIncidents,
      averageObservedRecoveryTimeMs: mttr.averageMs,
      minObservedRecoveryTimeMs: mttr.minMs,
      maxObservedRecoveryTimeMs: mttr.maxMs,
      mttrMs: mttr.averageMs,
      recoverySuccessRate:
        completed > 0 ? Number(((recoveredIncidents / completed) * 100).toFixed(2)) : null,
      averageDetectionLatencyMs: null,
      remediationTotal: 0,
      remediationSucceeded: 0,
      remediationFailed: 0,
      remediationEscalated: 0,
      remediationSuccessRate: null,
      averageRemediationDurationMs: null,
      openFailureCount,
      nodeCount,
      readyNodeCount,
      metricsServerAvailable: resourceSnapshot?.metricsServerAvailable ?? false,
      clusterCpuUsagePercent,
      clusterMemoryUsagePercent,
      currentPodCount,
      readyPodCount,
      desiredReplicaCount,
      currentReadyReplicaCount,
      containerRestartTotal,
      computedAt: new Date().toISOString()
    };
  }
}
