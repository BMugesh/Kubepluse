import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const remediationReadSchema = new Schema(
  {
    remediationId: { type: String, required: true, unique: true },
    failureId: { type: String, required: true, index: true },
    failureCategory: { type: String, required: true },
    namespace: { type: String, required: true, index: true },
    targetKind: { type: String, required: true },
    targetName: { type: String, required: true },
    deploymentName: { type: String, default: null },
    strategy: { type: String, required: true },
    status: {
      type: String,
      required: true,
      enum: ['PENDING', 'EXECUTING', 'VERIFYING', 'SUCCEEDED', 'FAILED', 'ESCALATED', 'SKIPPED'],
      index: true
    },
    attemptNumber: { type: Number, required: true, default: 1 },
    maxAttempts: { type: Number, required: true, default: 2 },
    triggeredBy: { type: String, required: true, enum: ['AUTONOMOUS', 'MANUAL'] },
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

export type RemediationReadDocument = InferSchemaType<typeof remediationReadSchema>;
export const RemediationReadModel =
  mongoose.models.RemediationRead ?? mongoose.model('RemediationRead', remediationReadSchema);
