import mongoose, { Schema, type InferSchemaType } from 'mongoose';
import { config } from '../config/environment.js';

const kubernetesEventSchema = new Schema(
  {
    eventId: { type: String, required: true, unique: true },
    namespace: { type: String, required: true, index: true },
    involvedObjectKind: { type: String, required: true },
    involvedObjectName: { type: String, required: true },
    involvedObjectUid: { type: String, default: null, index: true },
    reason: { type: String, required: true, index: true },
    message: { type: String, required: true },
    eventType: { type: String, required: true },
    sourceTimestamp: { type: Date, default: null },
    observedTimestamp: { type: Date, required: true },
    relatedIncidentId: { type: String, default: null, index: true },
    rawMetadata: { type: Schema.Types.Mixed, default: {} }
  },
  {
    collection: 'kubernetes_events',
    timestamps: false
  }
);

kubernetesEventSchema.index({ namespace: 1, observedTimestamp: -1 });
kubernetesEventSchema.index(
  { observedTimestamp: 1 },
  { expireAfterSeconds: config.eventRetentionDays * 86400 }
);

export type KubernetesEventDocument = InferSchemaType<typeof kubernetesEventSchema>;
export const KubernetesEventModel =
  mongoose.models.KubernetesEvent ?? mongoose.model('KubernetesEvent', kubernetesEventSchema);
