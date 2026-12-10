import cors from 'cors';
import express, { type Express } from 'express';
import { config } from './config/environment.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.middleware.js';
import { requestLoggerMiddleware } from './middleware/request-logger.middleware.js';
import { createTelemetryRouter, type TelemetryControllers } from './routes/telemetry.routes.js';

export function createApp(controllers: TelemetryControllers): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(
    cors({
      origin: config.corsOrigins,
      methods: ['GET'],
      credentials: true
    })
  );
  app.use(express.json({ limit: '256kb' }));
  app.use(requestLoggerMiddleware);

  app.use('/api/telemetry', createTelemetryRouter(controllers));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
