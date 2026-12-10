import type { Request, Response } from 'express';
import { z } from 'zod';
import type { DatabaseManager } from '../config/database.js';
import type { IncidentPersistenceService } from '../services/incident-persistence.service.js';
import { okResponse } from './health.controller.js';

const eventQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  namespace: z.string().min(1).optional(),
  reason: z.string().min(1).optional(),
  eventType: z.string().min(1).optional(),
  involvedObjectUid: z.string().min(1).optional(),
  relatedIncidentId: z.string().min(1).optional()
});

export class EventController {
  constructor(
    private readonly persistenceService: IncidentPersistenceService,
    private readonly databaseManager: DatabaseManager
  ) {}

  listEvents = async (req: Request, res: Response): Promise<void> => {
    const parsed = eventQuerySchema.parse(req.query);
    if (!this.databaseManager.isConnected()) {
      res.status(200).json(
        okResponse([], {
          total: 0,
          page: parsed.page,
          limit: parsed.limit,
          totalPages: 0,
          degradedMode: true
        })
      );
      return;
    }

    const result = await this.persistenceService.queryEvents(parsed);
    res.status(200).json(
      okResponse(result.items, {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: Math.ceil(result.total / result.limit)
      })
    );
  };
}
