import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const timelineEntrySchema = new Schema(
  {
    status: {
      type: String,
      required: true,
      enum: ['DETECTED', 'INVESTIGATING', 'RECOVERING', 'RECOVERED', 'FAILED', 'TIMED_OUT']
    },
    timestamp: { type: String, required: true },
    note: { type: String, required: true }
  },
  { _id: false }
);

const incidentSchema = new Schema(
  {
    incidentId: { type: String, required: true, unique: true },
    incidentType: {
      type: String,
      required: true,
      enum: ['POD_DELETED', 'POD_UNAVAILABLE', 'CONTAINER_RESTART_DISRUPTION']
    },
    namespace: { type: String, required: true, index: true },
    deploymentName: { type: String, required: true, index: true },
    replicaSetName: { type: String, default: null },
    originalPodName: { type: String, required: true },
    originalPodUid: { type: String, required: true },
    replacementPodName: { type: String, default: null },
    replacementPodUid: { type: String, default: null },
    status: {
      type: String,
      required: true,
      enum: ['DETECTED', 'INVESTIGATING', 'RECOVERING', 'RECOVERED', 'FAILED', 'TIMED_OUT'],
      index: true
    },
    severity: {
      type: String,
      required: true,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']
    },
    description: { type: String, required: true },
    detectionTimestamp: { type: Date, required: true, index: true },
    sourceEventTimestamp: { type: Date, default: null },
    observationTimestamp: { type: Date, required: true },
    recoveryTimestamp: { type: Date, default: null },
    observedRecoveryTimeMs: { type: Number, min: 0, default: null },
    relatedExperimentId: { type: String, default: null, index: { sparse: true } },
    relatedKubernetesEventIds: { type: [String], default: [] },
    timeline: { type: [timelineEntrySchema], default: [] }
  },
  {
    collection: 'incidents',
    timestamps: true
  }
);

incidentSchema.index({ namespace: 1, deploymentName: 1, status: 1, detectionTimestamp: -1 });
incidentSchema.index({ originalPodUid: 1, status: 1 });

export type IncidentDocument = InferSchemaType<typeof incidentSchema>;
export const IncidentModel =
  mongoose.models.Incident ?? mongoose.model('Incident', incidentSchema);
