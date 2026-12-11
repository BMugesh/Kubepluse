import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const failureSchema = new Schema(
  {
    failureId: { type: String, required: true, unique: true },
    dedupKey: { type: String, required: true, index: true },
    category: {
      type: String,
      required: true,
      enum: [
        'CRASH_LOOP_BACKOFF',
        'IMAGE_PULL_BACKOFF',
        'OOM_KILLED',
        'POD_READINESS_FAILURE',
        'RESTART_SPIKE',
        'POD_DELETED',
        'DEPLOYMENT_REPLICA_MISMATCH',
        'NODE_NOT_READY',
        'HIGH_CPU_UTILIZATION',
        'HIGH_MEMORY_UTILIZATION',
        'APP_HEALTH_CHECK_FAILURE'
      ],
      index: true
    },
    severity: {
      type: String,
      required: true,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']
    },
    resourceKind: {
      type: String,
      required: true,
      enum: ['Pod', 'Deployment', 'Node', 'Service']
    },
    resourceName: { type: String, required: true },
    resourceUid: { type: String, default: null },
    namespace: { type: String, required: true, index: true },
    deploymentName: { type: String, default: null, index: true },
    status: {
      type: String,
      required: true,
      enum: ['OPEN', 'REMEDIATING', 'RESOLVED', 'ESCALATED'],
      index: true
    },
    message: { type: String, required: true },
    occurrenceCount: { type: Number, required: true, min: 1, default: 1 },
    firstObservedAt: { type: Date, required: true, index: true },
    lastObservedAt: { type: Date, required: true },
    resolvedAt: { type: Date, default: null },
    detectionLatencyMs: { type: Number, min: 0, default: null },
    relatedExperimentId: { type: String, default: null, index: { sparse: true } },
    relatedIncidentId: { type: String, default: null, index: { sparse: true } },
    relatedRemediationId: { type: String, default: null, index: { sparse: true } },
    telemetry: { type: Schema.Types.Mixed, default: {} }
  },
  {
    collection: 'failures',
    timestamps: true
  }
);

failureSchema.index({ dedupKey: 1, status: 1 });
failureSchema.index({ namespace: 1, status: 1, firstObservedAt: -1 });

export type FailureDocument = InferSchemaType<typeof failureSchema>;
export const FailureModel =
  mongoose.models.Failure ?? mongoose.model('Failure', failureSchema);
