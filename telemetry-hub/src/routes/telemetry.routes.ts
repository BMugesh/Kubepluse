import { Router } from 'express';
import type { EventController } from '../controllers/event.controller.js';
import type { HealthController } from '../controllers/health.controller.js';
import type { IncidentController } from '../controllers/incident.controller.js';
import type { MetricsController } from '../controllers/metrics.controller.js';
import type { PodController } from '../controllers/pod.controller.js';

export interface TelemetryControllers {
  health: HealthController;
  pods: PodController;
  incidents: IncidentController;
  metrics: MetricsController;
  events: EventController;
}

export function createTelemetryRouter(controllers: TelemetryControllers): Router {
  const router = Router();

  router.get('/health', controllers.health.getHealth);
  router.get('/health/live', controllers.health.getLiveness);
  router.get('/health/ready', controllers.health.getReadiness);

  router.get('/pods', controllers.pods.listPods);
  router.get('/pods/:podUid', controllers.pods.getPodByUid);

  // Register /incidents/active before /incidents/:incidentId
  router.get('/incidents/active', controllers.incidents.getActiveIncidents);
  router.get('/incidents', controllers.incidents.listIncidents);
  router.get('/incidents/:incidentId', controllers.incidents.getIncidentById);
  router.get('/incidents/:incidentId/events', controllers.incidents.getIncidentEvents);

  router.get('/metrics', controllers.metrics.getMetrics);
  router.get('/events', controllers.events.listEvents);

  return router;
}
