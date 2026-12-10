import mongoose, { Schema, type InferSchemaType } from 'mongoose';
import { config } from '../config/environment.js';

const podSnapshotSchema = new Schema(
  {
    podUid: { type: String, required: true, index: true },
    podName: { type: String, required: true },
    namespace: { type: String, required: true, index: true },
    deploymentName: { type: String, required: true, index: true },
    phase: { type: String, required: true },
    ready: { type: Boolean, required: true },
    state: { type: String, required: true },
    restartCount: { type: Number, required: true, min: 0 },
    observedAt: { type: Date, required: true }
  },
  {
    collection: 'pod_snapshots',
    timestamps: false
  }
);

podSnapshotSchema.index({ podUid: 1, observedAt: -1 });
podSnapshotSchema.index({ namespace: 1, deploymentName: 1, observedAt: -1 });
podSnapshotSchema.index(
  { observedAt: 1 },
  { expireAfterSeconds: config.snapshotRetentionDays * 86400 }
);

export type PodSnapshotDocument = InferSchemaType<typeof podSnapshotSchema>;
export const PodSnapshotModel =
  mongoose.models.PodSnapshot ?? mongoose.model('PodSnapshot', podSnapshotSchema);
