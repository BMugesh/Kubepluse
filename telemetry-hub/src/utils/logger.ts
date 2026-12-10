import pino from 'pino';

const level = process.env.LOG_LEVEL ?? 'info';

export const logger = pino({
  name: 'telemetry-hub',
  level,
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      '*.token',
      '*.oauthToken',
      '*.password',
      '*.kubeconfig',
      '*.clientKey',
      '*.clientCertificate',
      'headers.authorization',
      'req.headers.authorization'
    ],
    censor: '[REDACTED]'
  }
});

export function createChildLogger(component: string, context: Record<string, unknown> = {}) {
  return logger.child({ component, ...context });
}
