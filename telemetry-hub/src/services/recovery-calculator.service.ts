import type { IncidentRecord } from '../types/incident.types.js';
import type { MonitoredDeployment, MonitoredPod } from '../types/kubernetes.types.js';
import { computeNonNegativeDurationMs } from '../utils/date.utils.js';

export interface RecoveryEvaluation {
  recovered: boolean;
  recoveryTimestamp: Date | null;
  observedRecoveryTimeMs: number | null;
  reason: string;
}

export class RecoveryCalculatorService {
  /**
   * Evaluates whether recovery has genuinely completed.
   * Requires:
   * 1. Identified replacement Pod (different UID) that is NOT terminating or deleted.
   * 2. Replacement Pod has Ready condition === true (not merely Running).
   * 3. Parent Deployment reports readyReplicas >= desiredReplicas and availableReplicas >= desiredReplicas,
   *    and live Ready pod count meets desiredReplicas.
   */
  evaluateRecovery(
    incident: IncidentRecord,
    replacementPod: MonitoredPod | null,
    deployment: MonitoredDeployment | null,
    liveDeploymentPods: MonitoredPod[],
    evaluationTime = new Date()
  ): RecoveryEvaluation {
    if (incident.incidentType === 'CONTAINER_RESTART_DISRUPTION') {
      const originalPod = liveDeploymentPods.find((p) => p.podUid === incident.originalPodUid) ?? null;
      if (!originalPod || !originalPod.ready || originalPod.state !== 'Ready') {
        return {
          recovered: false,
          recoveryTimestamp: null,
          observedRecoveryTimeMs: null,
          reason: 'Waiting for restarted pod container to become Ready'
        };
      }
      if (!this.isDeploymentHealthy(deployment, liveDeploymentPods)) {
        return {
          recovered: false,
          recoveryTimestamp: null,
          observedRecoveryTimeMs: null,
          reason: 'Waiting for parent Deployment ready replicas to restore'
        };
      }
      const durationMs = computeNonNegativeDurationMs(incident.detectionTimestamp, evaluationTime);
      return {
        recovered: true,
        recoveryTimestamp: evaluationTime,
        observedRecoveryTimeMs: durationMs,
        reason: 'Restarted pod returned to Ready and Deployment capacity restored'
      };
    }

    if (!replacementPod) {
      return {
        recovered: false,
        recoveryTimestamp: null,
        observedRecoveryTimeMs: null,
        reason: 'Replacement Pod has not been identified yet'
      };
    }

    if (replacementPod.podUid === incident.originalPodUid) {
      return {
        recovered: false,
        recoveryTimestamp: null,
        observedRecoveryTimeMs: null,
        reason: 'Pod UID matches original disrupted Pod; awaiting distinct replacement Pod'
      };
    }

    if (replacementPod.state === 'Terminating' || replacementPod.state === 'Deleted') {
      return {
        recovered: false,
        recoveryTimestamp: null,
        observedRecoveryTimeMs: null,
        reason: `Replacement Pod ${replacementPod.name} is ${replacementPod.state}`
      };
    }

    if (!replacementPod.ready) {
      return {
        recovered: false,
        recoveryTimestamp: null,
        observedRecoveryTimeMs: null,
        reason: `Replacement Pod ${replacementPod.name} is ${replacementPod.state} (not Ready yet)`
      };
    }

    if (!this.isDeploymentHealthy(deployment, liveDeploymentPods)) {
      return {
        recovered: false,
        recoveryTimestamp: null,
        observedRecoveryTimeMs: null,
        reason: 'Parent Deployment has not yet restored its desired ready replica count'
      };
    }

    const durationMs = computeNonNegativeDurationMs(incident.detectionTimestamp, evaluationTime);
    return {
      recovered: true,
      recoveryTimestamp: evaluationTime,
      observedRecoveryTimeMs: durationMs,
      reason: `Replacement Pod ${replacementPod.name} is Ready and Deployment restored desired replicas`
    };
  }

  isDeploymentHealthy(deployment: MonitoredDeployment | null, liveDeploymentPods: MonitoredPod[]): boolean {
    if (!deployment || deployment.desiredReplicas <= 0) {
      return false;
    }
    const readyPodsCount = liveDeploymentPods.filter((pod) => pod.ready).length;
    return (
      deployment.readyReplicas >= deployment.desiredReplicas &&
      deployment.availableReplicas >= deployment.desiredReplicas &&
      readyPodsCount >= deployment.desiredReplicas
    );
  }

  computeMttrSummary(incidents: IncidentRecord[]): {
    averageMs: number | null;
    minMs: number | null;
    maxMs: number | null;
  } {
    const validDurations = incidents
      .filter(
        (inc) =>
          inc.status === 'RECOVERED' &&
          inc.recoveryTimestamp !== null &&
          inc.observedRecoveryTimeMs !== null &&
          inc.observedRecoveryTimeMs >= 0
      )
      .map((inc) => inc.observedRecoveryTimeMs as number);

    if (validDurations.length === 0) {
      return { averageMs: null, minMs: null, maxMs: null };
    }

    const sum = validDurations.reduce((acc, ms) => acc + ms, 0);
    return {
      averageMs: Math.round(sum / validDurations.length),
      minMs: Math.min(...validDurations),
      maxMs: Math.max(...validDurations)
    };
  }
}
