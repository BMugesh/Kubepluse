import type { Request, Response } from 'express';
import { z } from 'zod';
import type { DatabaseManager } from '../config/database.js';
import { HttpError } from '../middleware/error-handler.middleware.js';
import type { IncidentDetectionService } from '../services/incident-detection.service.js';
import type { IncidentPersistenceService } from '../services/incident-persistence.service.js';
import type { IncidentSeverity, IncidentStatus } from '../types/incident.types.js';
import { parseUtcDate } from '../utils/date.utils.js';
import { okResponse } from './health.controller.js';

const incidentQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum(['DETECTED', 'INVESTIGATING', 'RECOVERING', 'RECOVERED', 'FAILED', 'TIMED_OUT'])
    .optional(),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  namespace: z.string().min(1).optional(),
  deployment: z.string().min(1).optional(),
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional()
});

export class IncidentController {
  constructor(
    private readonly persistenceService: IncidentPersistenceService,
    private readonly incidentDetection: IncidentDetectionService,
    private readonly databaseManager: DatabaseManager
  ) {}

  listIncidents = async (req: Request, res: Response): Promise<void> => {
    const parsed = incidentQuerySchema.parse(req.query);
    const fromDate = parsed.from ? parseUtcDate(parsed.from) : undefined;
    const toDate = parsed.to ? parseUtcDate(parsed.to) : undefined;

    if (parsed.from && !fromDate) {
      throw new HttpError(400, 'INVALID_DATE', "Query parameter 'from' must be a valid ISO-8601 date");
    }
    if (parsed.to && !toDate) {
      throw new HttpError(400, 'INVALID_DATE', "Query parameter 'to' must be a valid ISO-8601 date");
    }
    if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
      throw new HttpError(400, 'INVALID_DATE_RANGE', "'from' timestamp must be before or equal to 'to'");
    }

    if (this.databaseManager.isConnected()) {
      const result = await this.persistenceService.queryIncidents({
        page: parsed.page,
        limit: parsed.limit,
        status: parsed.status as IncidentStatus | undefined,
        severity: parsed.severity as IncidentSeverity | undefined,
        namespace: parsed.namespace,
        deployment: parsed.deployment,
        from: fromDate ?? undefined,
        to: toDate ?? undefined
      });
      res.status(200).json(
        okResponse(result.items, {
          total: result.total,
          page: result.page,
          limit: result.limit,
          totalPages: Math.ceil(result.total / result.limit),
          source: 'mongodb'
        })
      );
      return;
    }

    // Degraded fallback when MongoDB is temporarily offline
    const filtered = this.incidentDetection
      .getRecentIncidents()
      .filter((inc) => (parsed.status ? inc.status === parsed.status : true))
      .filter((inc) => (parsed.severity ? inc.severity === parsed.severity : true))
      .filter((inc) => (parsed.namespace ? inc.namespace === parsed.namespace : true))
      .filter((inc) => (parsed.deployment ? inc.deploymentName === parsed.deployment : true))
      .filter((inc) => (fromDate ? inc.detectionTimestamp >= fromDate : true))
      .filter((inc) => (toDate ? inc.detectionTimestamp <= toDate : true));

    const start = (parsed.page - 1) * parsed.limit;
    const items = filtered.slice(start, start + parsed.limit);

    res.status(200).json(
      okResponse(items, {
        total: filtered.length,
        page: parsed.page,
        limit: parsed.limit,
        totalPages: Math.ceil(filtered.length / parsed.limit),
        source: 'memory-degraded'
      })
    );
  };

  getActiveIncidents = async (_req: Request, res: Response): Promise<void> => {
    const liveActive = this.incidentDetection.getActiveIncidents();
    if (!this.databaseManager.isConnected()) {
      res.status(200).json(okResponse(liveActive, { total: liveActive.length, source: 'memory-degraded' }));
      return;
    }

    const dbActive = await this.persistenceService.getActiveIncidentsFromDb();
    const byId = new Map(dbActive.map((inc) => [inc.incidentId, inc]));
    for (const inc of liveActive) {
      byId.set(inc.incidentId, inc);
    }
    const merged = Array.from(byId.values()).sort(
      (a, b) => b.detectionTimestamp.getTime() - a.detectionTimestamp.getTime()
    );
    res.status(200).json(okResponse(merged, { total: merged.length, source: 'mongodb' }));
  };

  getIncidentById = async (req: Request, res: Response): Promise<void> => {
    const incidentId = String(req.params.incidentId ?? '');
    const inMemory = this.incidentDetection
      .getRecentIncidents()
      .find((inc) => inc.incidentId === incidentId);

    if (this.databaseManager.isConnected()) {
      const fromDb = await this.persistenceService.getIncidentById(incidentId);
      if (fromDb) {
        res.status(200).json(okResponse(fromDb));
        return;
      }
    }

    if (inMemory) {
      res.status(200).json(okResponse(inMemory));
      return;
    }

    throw new HttpError(404, 'INCIDENT_NOT_FOUND', `Incident '${incidentId}' was not found`);
  };

  getIncidentEvents = async (req: Request, res: Response): Promise<void> => {
    const incidentId = String(req.params.incidentId ?? '');
    if (!this.databaseManager.isConnected()) {
      const inMemory = this.incidentDetection
        .getRecentIncidents()
        .find((inc) => inc.incidentId === incidentId);
      if (!inMemory) {
        throw new HttpError(404, 'INCIDENT_NOT_FOUND', `Incident '${incidentId}' was not found`);
      }
      res.status(200).json(okResponse([], { total: 0, degradedMode: true }));
      return;
    }

    const existing = await this.persistenceService.getIncidentById(incidentId);
    if (!existing) {
      throw new HttpError(404, 'INCIDENT_NOT_FOUND', `Incident '${incidentId}' was not found`);
    }
    const events = await this.persistenceService.getEventsByIncidentId(incidentId);
    res.status(200).json(okResponse(events, { total: events.length }));
  };
}
