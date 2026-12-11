import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true });

const booleanSchema = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8083),
  HOST: z.string().min(1).default('0.0.0.0'),
  MONGODB_URI: z.string().min(1).default('mongodb://localhost:27017/kubepulse'),
  MONGODB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(5000),
  TELEMETRY_HUB_URL: z.string().min(1).default('http://telemetry-hub:8082'),
  RECONCILE_INTERVAL_MS: z.coerce.number().int().min(2000).max(120000).default(10000),
  AUTO_HEAL_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  AUTO_ROLLBACK_ENABLED: booleanSchema,
  ALLOWED_NAMESPACES: z.string().default('kubepulse,kubepulse-test'),
  PROTECTED_DEPLOYMENTS: z.string().default('chaos-engine,telemetry-hub,remediation-engine,mongodb'),
  EXPECTED_REPLICA_FLOORS: z.string().default('victim-service:3'),
  COOLDOWN_MS: z.coerce.number().int().min(1000).max(600000).default(30000),
  MAX_RETRIES_PER_RESOURCE: z.coerce.number().int().min(1).max(10).default(2),
  RETRY_WINDOW_MS: z.coerce.number().int().min(10000).max(3600000).default(300000),
  VERIFICATION_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300000).default(90000),
  VERIFICATION_POLL_MS: z.coerce.number().int().min(500).max(15000).default(2000),
  OPERATOR_AUTH_TOKEN: z.string().optional().default(''),
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:3000'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info')
});

function parseReplicaFloors(raw: string): Record<string, number> {
  const result: Record<string, number> = {};
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed.includes(':')) continue;
    const [dep, numStr] = trimmed.split(':');
    const n = Number(numStr);
    if (dep && dep.trim().length > 0 && Number.isInteger(n) && n >= 1) {
      result[dep.trim()] = n;
    }
  }
  return result;
}

export interface RemediationConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  host: string;
  mongoUri: string;
  mongoConnectTimeoutMs: number;
  telemetryHubUrl: string;
  reconcileIntervalMs: number;
  autoHealEnabled: boolean;
  autoRollbackEnabled: boolean;
  allowedNamespaces: string[];
  protectedDeployments: string[];
  expectedReplicaFloors: Record<string, number>;
  cooldownMs: number;
  maxRetriesPerResource: number;
  retryWindowMs: number;
  verificationTimeoutMs: number;
  verificationPollMs: number;
  operatorAuthToken: string;
  corsOrigins: string[];
  logLevel: string;
}

export function loadConfig(rawEnv: Record<string, string | undefined> = process.env): RemediationConfig {
  const parsed = schema.safeParse(rawEnv);
  if (!parsed.success) {
    throw new Error(
      'Invalid remediation-engine environment: ' +
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    );
  }
  const d = parsed.data;
  const corsOrigins = d.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  if (d.NODE_ENV === 'production' && corsOrigins.includes('*')) {
    throw new Error('Wildcard CORS_ORIGINS (*) is forbidden in production');
  }
  return {
    nodeEnv: d.NODE_ENV,
    port: d.PORT,
    host: d.HOST,
    mongoUri: d.MONGODB_URI,
    mongoConnectTimeoutMs: d.MONGODB_CONNECT_TIMEOUT_MS,
    telemetryHubUrl: d.TELEMETRY_HUB_URL.replace(/\/+$/, ''),
    reconcileIntervalMs: d.RECONCILE_INTERVAL_MS,
    autoHealEnabled: d.AUTO_HEAL_ENABLED,
    autoRollbackEnabled: d.AUTO_ROLLBACK_ENABLED,
    allowedNamespaces: d.ALLOWED_NAMESPACES.split(',').map((s) => s.trim()).filter(Boolean),
    protectedDeployments: d.PROTECTED_DEPLOYMENTS.split(',').map((s) => s.trim()).filter(Boolean),
    expectedReplicaFloors: parseReplicaFloors(d.EXPECTED_REPLICA_FLOORS),
    cooldownMs: d.COOLDOWN_MS,
    maxRetriesPerResource: d.MAX_RETRIES_PER_RESOURCE,
    retryWindowMs: d.RETRY_WINDOW_MS,
    verificationTimeoutMs: d.VERIFICATION_TIMEOUT_MS,
    verificationPollMs: d.VERIFICATION_POLL_MS,
    operatorAuthToken: d.OPERATOR_AUTH_TOKEN.trim(),
    corsOrigins,
    logLevel: d.LOG_LEVEL
  };
}

export const config = loadConfig();
