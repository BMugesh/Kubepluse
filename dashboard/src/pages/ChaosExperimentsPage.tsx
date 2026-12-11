import type {
  ChaosCapability,
  ChaosHealthData,
  ChaosScenarioRecord,
  FailureRecord,
  IncidentRecord,
  MonitoredDeployment,
  MonitoredPod,
  NavPageId,
  Phase2ExperimentResult,
  PolicyConfigView,
  SelfHealingCase
} from '../types/kubepulse';
import { ChaosControlPanel } from '../components/ChaosControlPanel';

interface ChaosExperimentsPageProps {
  capabilities: ChaosCapability[];
  scenarios: ChaosScenarioRecord[];
  experiments: Phase2ExperimentResult[];
  chaosOnline: boolean;
  chaosHealth: ChaosHealthData | null;
  operatorToken: string;
  deployments: MonitoredDeployment[];
  pods: MonitoredPod[];
  failures: FailureRecord[];
  incidents: IncidentRecord[];
  healingCases: SelfHealingCase[];
  policy: PolicyConfigView | null;
  busyActionId: string | null;
  onLaunchScenario: (payload: {
    type: string;
    targetNamespace: string;
    targetDeployment: string;
    targetPodName?: string;
    durationSeconds: number;
    memoryMb?: number;
    autoRestore: boolean;
    confirmDestructive: boolean;
    reason: string;
  }) => Promise<void>;
  onCancelOrCleanup: (scenarioId: string, action: 'cancel' | 'cleanup') => Promise<void>;
  onPhase2KillPod: () => Promise<void>;
  onCancelPhase2: (experimentId: string) => Promise<void>;
  onNavigate: (page: NavPageId, caseId?: string) => void;
}

export function ChaosExperimentsPage(props: ChaosExperimentsPageProps) {
  return (
    <ChaosControlPanel
      capabilities={props.capabilities}
      scenarios={props.scenarios}
      experiments={props.experiments}
      chaosOnline={props.chaosOnline}
      chaosHealth={props.chaosHealth}
      operatorToken={props.operatorToken}
      deployments={props.deployments}
      pods={props.pods}
      failures={props.failures}
      incidents={props.incidents}
      healingCases={props.healingCases}
      protectedDeployments={props.policy?.protectedDeployments}
      busyActionId={props.busyActionId}
      onLaunchScenario={props.onLaunchScenario}
      onCancelOrCleanup={props.onCancelOrCleanup}
      onPhase2KillPod={props.onPhase2KillPod}
      onCancelPhase2={props.onCancelPhase2}
      onNavigate={props.onNavigate}
    />
  );
}
