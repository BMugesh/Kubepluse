import pino from 'pino';

export const logger = pino({
  name: 'remediation-engine',
  level: process.env.LOG_LEVEL ?? 'info',
  timestamp: pino.stdTimeFunctions.isoTime
});

export function createChildLogger(component: string) {
  return logger.child({ component });
}
