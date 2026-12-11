import { FacetBackShard } from './FacetBackShard';

interface DefinitionTerm {
  term: string;
  body: string;
}

const KUBEPULSE_TERMS: DefinitionTerm[] = [
  {
    term: 'Detect',
    body: 'Telemetry Hub continuously watches Kubernetes Pods, Deployments, ReplicaSets, CoreV1 events, metrics.k8s.io, and HTTP probes, classifying 11 distinct failure categories with startup grace protection.'
  },
  {
    term: 'Understand',
    body: 'Correlates container waiting reasons, OOM exit codes, replica baselines, and active chaos experiments into an auditable root-cause signal without synthetic confidence scores.'
  },
  {
    term: 'Decide',
    body: 'PolicyEngine evaluates namespace allowlists, protected control-plane deployments, anti-loop cooldowns, and bounded retry budgets before authorizing a remediation strategy or safe escalation.'
  },
  {
    term: 'Fix',
    body: 'Remediation Engine captures a pre-action workload snapshot and executes scoped Kubernetes mutations—pod recreation, replica restoration, rollout restart, or revision rollback—with 409 conflict retries.'
  },
  {
    term: 'Verify',
    body: 'RecoveryVerifier independently polls live Kubernetes Pods and Deployments until replacement readiness and desired replica floors hold simultaneously, refusing to claim success prematurely.'
  },
  {
    term: 'Learn',
    body: 'Every outcome, duration, and before-and-after state snapshot is persisted to MongoDB to audit recovery effectiveness and prevent infinite restart loops.'
  }
];

export function FacetGlassDefinitionsView({
  open,
  reducedMotion,
  prefer2D,
  onBack
}: {
  open: boolean;
  reducedMotion: boolean;
  prefer2D: boolean;
  onBack: () => void;
}) {
  if (!open) return null;

  return (
    <div className="facet-paper-overlay" role="region" aria-label="Self-healing architecture paper">
      <FacetBackShard
        visible={open}
        label="← Back"
        reducedMotion={reducedMotion}
        prefer2D={prefer2D}
        onClick={onBack}
      />

      <div className="facet-paper-column">
        <h2 className="facet-paper-title">Self-healing Kubernetes, in six stages.</h2>
        <div className="facet-paper-terms">
          {KUBEPULSE_TERMS.map((item) => (
            <p key={item.term} className="facet-paper-p">
              <strong>{item.term}</strong> — {item.body}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}
