export const TELEMETRY_SOCKET_EVENTS = {
  CLUSTER_SNAPSHOT: 'cluster:snapshot',
  POD_ADDED: 'pod:added',
  POD_UPDATED: 'pod:updated',
  POD_DELETED: 'pod:deleted',
  INCIDENT_CREATED: 'incident:created',
  INCIDENT_UPDATED: 'incident:updated',
  INCIDENT_RECOVERED: 'incident:recovered',
  INCIDENT_FAILED: 'incident:failed',
  FAILURE_DETECTED: 'failure:detected',
  FAILURE_UPDATED: 'failure:updated',
  FAILURE_RESOLVED: 'failure:resolved',
  RESOURCES_UPDATED: 'resources:updated',
  REMEDIATION_UPDATED: 'remediation:updated',
  METRICS_UPDATED: 'metrics:updated',
  TELEMETRY_STATUS: 'telemetry:status',
  TELEMETRY_ERROR: 'telemetry:error'
} as const;

export type TelemetrySocketEventName =
  (typeof TELEMETRY_SOCKET_EVENTS)[keyof typeof TELEMETRY_SOCKET_EVENTS];
