import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const workloadStateSchema = new Schema(
  {
    capturedAt: { type: String, required: true },
    exists: { type: Boolean, required: true },
    ready: { type: Boolean, required: true },
    phase: { type: String, default: undefined },
    desiredReplicas: { type: Number, default: null },
    readyReplicas: { type: Number, default: null },
    availableReplicas: { type: Number, default: null },
    restartCount: { type: Number, default: null },
    detail: { type: String, required: true }
  },
  { _id: false }
);

const remediationSchema = new Schema(
  {
    remediationId: { type: String, required: true, unique: true },
    failureId: { type: String, required: true, index: true },
    failureCategory: { type: String, required: true, index: true },
    namespace: { type: String, required: true, index: true },
    targetKind: { type: String, required: true, enum: ['Pod', 'Deployment', 'Node'] },
    targetName: { type: String, required: true },
    deploymentName: { type: String, default: null },
    strategy: {
      type: String,
      required: true,
      enum: [
        'RECREATE_UNHEALTHY_POD',
        'RESTORE_DEPLOYMENT_REPLICAS',
        'ROLLOUT_RESTART_DEPLOYMENT',
        'ROLLBACK_DEPLOYMENT',
        'ESCALATE_UNRECOVERABLE',
        'MONITOR_ONLY'
      ]
    },
    status: {
      type: String,
      required: true,
      enum: ['PENDING', 'EXECUTING', 'VERIFYING', 'SUCCEEDED', 'FAILED', 'ESCALATED', 'SKIPPED'],
      index: true
    },
    attemptNumber: { type: Number, required: true, min: 1 },
    maxAttempts: { type: Number, required: true, min: 1 },
    triggeredBy: { type: String, required: true, enum: ['AUTONOMOUS', 'MANUAL'] },
    loopPrevented: { type: Boolean, required: true, default: false },
    beforeState: { type: workloadStateSchema, default: null },
    afterState: { type: workloadStateSchema, default: null },
    startedAt: { type: Date, required: true, index: true },
    completedAt: { type: Date, default: null },
    durationMs: { type: Number, min: 0, default: null },
    message: { type: String, required: true },
    verificationSummary: { type: String, default: null }
  },
  {
    collection: 'remediations',
    timestamps: true
  }
);

remediationSchema.index({ namespace: 1, targetName: 1, startedAt: -1 });

export type RemediationDocument = InferSchemaType<typeof remediationSchema>;
export const RemediationModel: mongoose.Model<RemediationDocument> =
  (mongoose.models.Remediation as mongoose.Model<RemediationDocument> | undefined) ??
  mongoose.model<RemediationDocument>('Remediation', remediationSchema);
