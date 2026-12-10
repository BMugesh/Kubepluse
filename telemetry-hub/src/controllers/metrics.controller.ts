import type { Request, Response } from 'express';
import type { MetricsService } from '../services/metrics.service.js';
import { okResponse } from './health.controller.js';

export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  getMetrics = async (_req: Request, res: Response): Promise<void> => {
    const metrics = await this.metricsService.getMetrics();
    res.status(200).json(okResponse(metrics));
  };
}
