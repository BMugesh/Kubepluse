import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true });

const booleanStringSchema = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8082),
  HOST: z.string().min(1).default('0.0.0.0'),

  MONGODB_URI: z.string().min(1).default('mongodb://localhost:27017/kubepulse'),
  MONGODB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(5000),
  MONGODB_BUFFER_MAX_SIZE: z.coerce.number().int().min(10).max(10000).default(500),
  MONGODB_RETRY_INTERVAL_MS: z.coerce.number().int().min(500).max(120000).default(5000),
  MONGODB_REQUIRE_FOR_READINESS: booleanStringSchema,

  KUBERNETES_NAMESPACE: z.string().min(1).default('kubepulse'),
  ADDITIONAL_NAMESPACES: z.string().default('kubepulse-test'),
  VICTIM_SERVICE_SELECTOR: z.string().min(3).default('app=victim-service'),
  CHAOS_ENGINE_SELECTOR: z.string().min(3).default('app=chaos-engine'),
  MANAGED_WORKLOAD_SELECTOR: z.string().default('app.kubernetes.io/part-of=kubepulse'),
  VICTIM_DEPLOYMENT_NAME: z.string().min(1).default('victim-service'),
  CHAOS_ENGINE_DEPLOYMENT_NAME: z.string().min(1).default('chaos-engine'),

  KUBERNETES_WATCH_RECONNECT_BASE_MS: z.coerce.number().int().min(100).max(60000).default(1000),
  KUBERNETES_WATCH_RECONNECT_MAX_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
  KUBERNETES_RECONCILIATION_INTERVAL_MS: z.coerce.number().int().min(5000).max(600000).default(60000),
  METRICS_POLL_INTERVAL_MS: z.coerce.number().int().min(3000).max(300000).default(15000),
  CPU_ALERT_THRESHOLD_PERCENT: z.coerce.number().min(10).max(100).default(85),
  MEMORY_ALERT_THRESHOLD_PERCENT: z.coerce.number().min(10).max(100).default(85),
  VICTIM_HEALTH_CHECK_URL: z.string().optional().default(''),
  HEALTH_PROBE_INTERVAL_MS: z.coerce.number().int().min(5000).max(300000).default(15000),

  INCIDENT_RECOVERY_TIMEOUT_MS: z.coerce.number().int().min(5000).max(900000).default(120000),
  INCIDENT_DETECTION_WINDOW_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
  INCIDENT_RESTART_DELTA_THRESHOLD: z.coerce.number().int().min(1).max(50).default(1),

  SNAPSHOT_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  EVENT_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(7),

  CHAOS_ENGINE_URL: z.string().optional().default('http://chaos-engine:8081'),
  CHAOS_ENGINE_TIMEOUT_MS: z.coerce.number().int().min(200).max(30000).default(2000),
  REMEDIATION_ENGINE_URL: z.string().optional().default('http://remediation-engine:8083'),
  REMEDIATION_ENGINE_TIMEOUT_MS: z.coerce.number().int().min(200).max(30000).default(2000),

  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:3000'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info')
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  host: string;
  mongoUri: string;
  mongoConnectTimeoutMs: number;
  mongoBufferMaxSize: number;
  mongoRetryIntervalMs: number;
  mongoRequireForReadiness: boolean;
  kubernetesNamespace: string;
  additionalNamespaces: string[];
  monitoredNamespaces: string[];
  victimServiceSelector: string;
  chaosEngineSelector: string;
  managedWorkloadSelector: string;
  victimDeploymentName: string;
  chaosEngineDeploymentName: string;
  watchReconnectBaseMs: number;
  watchReconnectMaxMs: number;
  reconciliationIntervalMs: number;
  metricsPollIntervalMs: number;
  cpuAlertThresholdPercent: number;
  memoryAlertThresholdPercent: number;
  victimHealthCheckUrl: string | null;
  healthProbeIntervalMs: number;
  incidentRecoveryTimeoutMs: number;
  incidentDetectionWindowMs: number;
  incidentRestartDeltaThreshold: number;
  snapshotRetentionDays: number;
  eventRetentionDays: number;
  chaosEngineUrl: string | null;
  chaosEngineTimeoutMs: number;
  remediationEngineUrl: string | null;
  remediationEngineTimeoutMs: number;
  corsOrigins: string[];
  logLevel: string;
}

export function loadEnvironmentConfig(rawEnv: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = environmentSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const data = parsed.data;
  const corsOrigins = data.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  if (data.NODE_ENV === 'production' && corsOrigins.includes('*')) {
    throw new Error('Invalid environment configuration: wildcard CORS_ORIGINS (*) is forbidden in production');
  }

  const trimmedChaosUrl = data.CHAOS_ENGINE_URL.trim();
  const trimmedRemediationUrl = data.REMEDIATION_ENGINE_URL.trim();
  const trimmedHealthUrl = data.VICTIM_HEALTH_CHECK_URL.trim();
  const additionalNamespaces = data.ADDITIONAL_NAMESPACES.split(',')
    .map((ns) => ns.trim())
    .filter((ns) => ns.length > 0 && ns !== data.KUBERNETES_NAMESPACE);
  const monitoredNamespaces = [data.KUBERNETES_NAMESPACE, ...additionalNamespaces];

  return {
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    host: data.HOST,
    mongoUri: data.MONGODB_URI,
    mongoConnectTimeoutMs: data.MONGODB_CONNECT_TIMEOUT_MS,
    mongoBufferMaxSize: data.MONGODB_BUFFER_MAX_SIZE,
    mongoRetryIntervalMs: data.MONGODB_RETRY_INTERVAL_MS,
    mongoRequireForReadiness: data.MONGODB_REQUIRE_FOR_READINESS,
    kubernetesNamespace: data.KUBERNETES_NAMESPACE,
    additionalNamespaces,
    monitoredNamespaces,
    victimServiceSelector: data.VICTIM_SERVICE_SELECTOR,
    chaosEngineSelector: data.CHAOS_ENGINE_SELECTOR,
    managedWorkloadSelector: data.MANAGED_WORKLOAD_SELECTOR,
    victimDeploymentName: data.VICTIM_DEPLOYMENT_NAME,
    chaosEngineDeploymentName: data.CHAOS_ENGINE_DEPLOYMENT_NAME,
    watchReconnectBaseMs: data.KUBERNETES_WATCH_RECONNECT_BASE_MS,
    watchReconnectMaxMs: data.KUBERNETES_WATCH_RECONNECT_MAX_MS,
    reconciliationIntervalMs: data.KUBERNETES_RECONCILIATION_INTERVAL_MS,
    metricsPollIntervalMs: data.METRICS_POLL_INTERVAL_MS,
    cpuAlertThresholdPercent: data.CPU_ALERT_THRESHOLD_PERCENT,
    memoryAlertThresholdPercent: data.MEMORY_ALERT_THRESHOLD_PERCENT,
    victimHealthCheckUrl: trimmedHealthUrl.length > 0 ? trimmedHealthUrl.replace(/\/+$/, '') : null,
    healthProbeIntervalMs: data.HEALTH_PROBE_INTERVAL_MS,
    incidentRecoveryTimeoutMs: data.INCIDENT_RECOVERY_TIMEOUT_MS,
    incidentDetectionWindowMs: data.INCIDENT_DETECTION_WINDOW_MS,
    incidentRestartDeltaThreshold: data.INCIDENT_RESTART_DELTA_THRESHOLD,
    snapshotRetentionDays: data.SNAPSHOT_RETENTION_DAYS,
    eventRetentionDays: data.EVENT_RETENTION_DAYS,
    chaosEngineUrl: trimmedChaosUrl.length > 0 ? trimmedChaosUrl.replace(/\/+$/, '') : null,
    chaosEngineTimeoutMs: data.CHAOS_ENGINE_TIMEOUT_MS,
    remediationEngineUrl: trimmedRemediationUrl.length > 0 ? trimmedRemediationUrl.replace(/\/+$/, '') : null,
    remediationEngineTimeoutMs: data.REMEDIATION_ENGINE_TIMEOUT_MS,
    corsOrigins,
    logLevel: data.LOG_LEVEL
  };
}

export const config = loadEnvironmentConfig();
