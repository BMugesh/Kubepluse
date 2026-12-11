import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { config } from './config/environment.js';
import type { RemediationController } from './controllers/remediation.controller.js';

export function createApp(controller: RemediationController): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(
    cors({
      origin: config.corsOrigins,
      methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'X-KubePulse-Token', 'X-KubePulse-Operator'],
      credentials: true
    })
  );
  app.use(express.json({ limit: '128kb' }));

  app.get('/api/remediation/health', controller.getHealth);
  app.get('/api/remediation/health/live', controller.getLive);
  app.get('/api/remediation/health/ready', controller.getReady);
  app.get('/api/remediation/policies', controller.getPolicies);
  app.put('/api/remediation/policies', controller.updatePolicies);
  app.get('/api/remediation/executions', controller.listExecutions);
  app.get('/api/remediation/executions/:remediationId', controller.getExecution);
  app.post('/api/remediation/trigger', controller.triggerManual);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request body',
          details: err.issues
        },
        timestamp: new Date().toISOString()
      });
      return;
    }
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : 'Internal error' },
      timestamp: new Date().toISOString()
    });
  });

  return app;
}
