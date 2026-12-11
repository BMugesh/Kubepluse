import { Router } from 'express';
import type { ClusterController } from '../controllers/cluster.controller.js';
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
  cluster?: ClusterController;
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

  if (controllers.cluster) {
    router.get('/nodes', controllers.cluster.listNodes);
    router.get('/namespaces', controllers.cluster.listNamespaces);
    router.get('/deployments', controllers.cluster.listDeployments);
    router.get('/resources', controllers.cluster.getResources);
    router.get('/failures/active', controllers.cluster.getActiveFailures);
    router.get('/failures', controllers.cluster.listFailures);
    router.get('/failures/:failureId', controllers.cluster.getFailureById);
    router.get('/remediations', controllers.cluster.listRemediations);
  }

  router.get('/metrics', controllers.metrics.getMetrics);
  router.get('/events', controllers.events.listEvents);

  return router;
}
