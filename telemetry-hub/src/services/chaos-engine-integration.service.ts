import { config } from '../config/environment.js';
import type {
  ChaosEngineIntegrationStatus,
  ChaosExperimentCorrelation
} from '../types/telemetry.types.js';
import { createChildLogger } from '../utils/logger.js';

const log = createChildLogger('ChaosEngineIntegration');

interface RawChaosExperiment {
  experimentId?: string;
  status?: string;
  terminatedPod?: string | null;
  replacementPod?: string | null;
  recoveryTimeMs?: number | null;
  recoverySuccessful?: boolean;
  startTime?: string | null;
  endTime?: string | null;
}

export class ChaosEngineIntegrationService {
  private lastCheckedAt: string | null = null;
  private lastError: string | null = null;
  private available = false;

  constructor(
    private readonly baseUrl = config.chaosEngineUrl,
    private readonly timeoutMs = config.chaosEngineTimeoutMs
  ) {}

  async checkHealth(): Promise<ChaosEngineIntegrationStatus> {
    if (!this.baseUrl) {
      return {
        configured: false,
        available: false,
        status: 'DISABLED',
        url: null,
        lastCheckedAt: null,
        lastError: null
      };
    }

    this.lastCheckedAt = new Date().toISOString();
    try {
      const response = await fetch(`${this.baseUrl}/api/chaos/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      this.available = true;
      this.lastError = null;
      return {
        configured: true,
        available: true,
        status: 'UP',
        url: this.baseUrl,
        lastCheckedAt: this.lastCheckedAt,
        lastError: null
      };
    } catch (err) {
      this.available = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      log.debug({ err: this.lastError }, 'Optional Chaos Engine health check failed; continuing independently');
      return {
        configured: true,
        available: false,
        status: 'DEGRADED',
        url: this.baseUrl,
        lastCheckedAt: this.lastCheckedAt,
        lastError: this.lastError
      };
    }
  }

  getCachedStatus(): ChaosEngineIntegrationStatus {
    if (!this.baseUrl) {
      return {
        configured: false,
        available: false,
        status: 'DISABLED',
        url: null,
        lastCheckedAt: null,
        lastError: null
      };
    }
    return {
      configured: true,
      available: this.available,
      status: this.available ? 'UP' : 'DEGRADED',
      url: this.baseUrl,
      lastCheckedAt: this.lastCheckedAt,
      lastError: this.lastError
    };
  }

  async findExperimentForPod(
    podName: string,
    detectionTimestamp: Date,
    windowMs: number
  ): Promise<ChaosExperimentCorrelation | null> {
    if (!this.baseUrl) {
      return null;
    }

    this.lastCheckedAt = new Date().toISOString();
    try {
      const response = await fetch(`${this.baseUrl}/api/chaos/experiments`, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs)
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      this.available = true;
      this.lastError = null;

      const experiments = (await response.json()) as RawChaosExperiment[];
      if (!Array.isArray(experiments)) {
        return null;
      }

      const targetMs = detectionTimestamp.getTime();
      const matched = experiments.find((exp) => {
        if (!exp.experimentId || exp.terminatedPod !== podName) {
          return false;
        }
        if (!exp.startTime) {
          return true;
        }
        const expStartMs = new Date(exp.startTime).getTime();
        if (Number.isNaN(expStartMs)) {
          return false;
        }
        return Math.abs(targetMs - expStartMs) <= windowMs;
      });

      if (!matched || !matched.experimentId) {
        return null;
      }

      return {
        experimentId: matched.experimentId,
        status: matched.status ?? 'UNKNOWN',
        terminatedPod: matched.terminatedPod ?? null,
        replacementPod: matched.replacementPod ?? null,
        recoveryTimeMs: matched.recoveryTimeMs ?? null,
        recoverySuccessful: Boolean(matched.recoverySuccessful),
        startTime: matched.startTime ?? null,
        endTime: matched.endTime ?? null
      };
    } catch (err) {
      this.available = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      log.debug(
        { podName, err: this.lastError },
        'Chaos Engine correlation unavailable; skipping optional correlation'
      );
      return null;
    }
  }
}
