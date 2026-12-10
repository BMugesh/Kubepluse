import type { NextFunction, Request, Response } from 'express';
import { createChildLogger } from '../utils/logger.js';

const log = createChildLogger('Http');

export function requestLoggerMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - start;
    log.info(
      {
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        durationMs
      },
      'HTTP request completed'
    );
  });
  next();
}
