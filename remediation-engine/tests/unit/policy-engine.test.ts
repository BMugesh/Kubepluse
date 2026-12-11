import { describe, expect, it } from 'vitest';
import { PolicyEngineService } from '../../src/services/policy-engine.service.js';
import type { FailureEventInput } from '../../src/types/remediation.types.js';

function baseFailure(overrides: Partial<FailureEventInput> = {}): FailureEventInput {
  return {
    failureId: 'fail-1',
    dedupKey: 'CRASH_LOOP_BACKOFF:kubepulse-test:Pod:app-pod-1',
    category: 'CRASH_LOOP_BACKOFF',
    severity: 'CRITICAL',
    resourceKind: 'Pod',
    resourceName: 'app-pod-1',
    resourceUid: 'uid-1',
    namespace: 'kubepulse-test',
    deploymentName: 'disposable-app',
    status: 'OPEN',
    message: 'Container back-off',
    occurrenceCount: 1,
    telemetry: {},
    ...overrides
  };
}

describe('PolicyEngineService', () => {
  it('selects appropriate remediation strategies and escalates unrecoverable failures', () => {
    const policy = new PolicyEngineService({
      autoHealEnabled: true,
      autoRollbackEnabled: true,
      allowedNamespaces: ['kubepulse', 'kubepulse-test'],
      protectedDeployments: ['chaos-engine', 'telemetry-hub', 'mongodb'],
      expectedReplicaFloors: { 'victim-service': 3, 'disposable-app': 2 },
      cooldownMs: 30000,
      maxRetriesPerResource: 2,
      retryWindowMs: 300000
    });

    const crash = policy.evaluateFailure(baseFailure({ category: 'CRASH_LOOP_BACKOFF' }));
    expect(crash.allowed).toBe(true);
    expect(crash.strategy).toBe('RECREATE_UNHEALTHY_POD');

    const imgPull = policy.evaluateFailure(baseFailure({ category: 'IMAGE_PULL_BACKOFF' }));
    expect(imgPull.allowed).toBe(false);
    expect(imgPull.strategy).toBe('ESCALATE_UNRECOVERABLE');

    const nodeDown = policy.evaluateFailure(
      baseFailure({
        category: 'NODE_NOT_READY',
        resourceKind: 'Node',
        resourceName: 'minikube',
        namespace: '_cluster',
        deploymentName: null
      })
    );
    expect(nodeDown.allowed).toBe(false);
    expect(nodeDown.strategy).toBe('ESCALATE_UNRECOVERABLE');

    const scaleDown = policy.evaluateFailure(
      baseFailure({
        category: 'DEPLOYMENT_REPLICA_MISMATCH',
        resourceKind: 'Deployment',
        resourceName: 'victim-service',
        namespace: 'kubepulse',
        deploymentName: 'victim-service',
        telemetry: { desiredReplicas: 2, readyReplicas: 2 }
      })
    );
    expect(scaleDown.allowed).toBe(true);
    expect(scaleDown.strategy).toBe('RESTORE_DEPLOYMENT_REPLICAS');
    expect(scaleDown.desiredReplicas).toBe(3);

    const protectedComp = policy.evaluateFailure(
      baseFailure({ namespace: 'kubepulse', deploymentName: 'telemetry-hub', resourceName: 'telemetry-hub-1' })
    );
    expect(protectedComp.allowed).toBe(false);
    expect(protectedComp.strategy).toBe('ESCALATE_UNRECOVERABLE');
  });

  it('prevents infinite remediation loops using cooldown and bounded retry budget', () => {
    const policy = new PolicyEngineService({
      autoHealEnabled: true,
      allowedNamespaces: ['kubepulse-test'],
      cooldownMs: 10000,
      maxRetriesPerResource: 2,
      retryWindowMs: 300000
    });

    const failure = baseFailure();
    const t0 = 1_000_000;

    expect(policy.evaluateFailure(failure, { nowMs: t0 }).allowed).toBe(true);
    policy.recordAttempt('kubepulse-test', 'Pod', 'app-pod-1', t0);

    // Cooldown rejects rapid repeat at t0 + 1000ms
    const inCooldown = policy.evaluateFailure(failure, { nowMs: t0 + 1000 });
    expect(inCooldown.allowed).toBe(false);
    expect(inCooldown.loopPrevented).toBe(true);

    // Attempt #2 allowed after cooldown passes
    expect(policy.evaluateFailure(failure, { nowMs: t0 + 15000 }).allowed).toBe(true);
    policy.recordAttempt('kubepulse-test', 'Pod', 'app-pod-1', t0 + 15000);

    // Attempt #3 hits maxRetries=2 -> escalates safely
    const exhausted = policy.evaluateFailure(failure, { nowMs: t0 + 35000 });
    expect(exhausted.allowed).toBe(false);
    expect(exhausted.loopPrevented).toBe(true);
    expect(exhausted.strategy).toBe('ESCALATE_UNRECOVERABLE');
  });

  it('tracks bounded retries at the parent Deployment level across replacement pod names', () => {
    const policy = new PolicyEngineService({
      autoHealEnabled: true,
      allowedNamespaces: ['kubepulse-test'],
      cooldownMs: 5000,
      maxRetriesPerResource: 2,
      retryWindowMs: 300000
    });

    const t0 = 2_000_000;
    policy.recordAttempt('kubepulse-test', 'Pod', 'disposable-abc-1', t0, 'disposable-victim');
    policy.recordAttempt('kubepulse-test', 'Pod', 'disposable-abc-2', t0 + 10000, 'disposable-victim');

    const blockedNextPod = policy.evaluateFailure(
      baseFailure({
        resourceName: 'disposable-abc-3',
        deploymentName: 'disposable-victim'
      }),
      { nowMs: t0 + 25000 }
    );
    expect(blockedNextPod.allowed).toBe(false);
    expect(blockedNextPod.loopPrevented).toBe(true);
    expect(blockedNextPod.strategy).toBe('ESCALATE_UNRECOVERABLE');
  });
});
