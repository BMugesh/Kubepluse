import type { Request, Response } from 'express';
import { z } from 'zod';
import { HttpError } from '../middleware/error-handler.middleware.js';
import type { PodDiscoveryService } from '../services/pod-discovery.service.js';
import { okResponse } from './health.controller.js';

const podQuerySchema = z.object({
  namespace: z.string().min(1).optional(),
  deployment: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  ready: z.enum(['true', 'false']).optional()
});

export class PodController {
  constructor(private readonly podDiscovery: PodDiscoveryService) {}

  listPods = (req: Request, res: Response): void => {
    const parsed = podQuerySchema.parse(req.query);
    const pods = this.podDiscovery.getPods({
      namespace: parsed.namespace,
      deployment: parsed.deployment,
      status: parsed.status,
      ready: parsed.ready !== undefined ? parsed.ready === 'true' : undefined
    });

    res.status(200).json(
      okResponse(pods, {
        total: pods.length,
        readyCount: pods.filter((p) => p.ready).length
      })
    );
  };

  getPodByUid = (req: Request, res: Response): void => {
    const podUid = String(req.params.podUid ?? '');
    const pod = this.podDiscovery.getPodByUid(podUid);
    if (!pod) {
      throw new HttpError(404, 'POD_NOT_FOUND', `Monitored Pod with UID '${podUid}' was not found`);
    }
    res.status(200).json(okResponse(pod));
  };
}
