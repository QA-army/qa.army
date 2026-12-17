// ScoutCoordinatorWorkflow & RunScoutWorkflow (ADR-003 / ADR-005 / ADR-007).
// Governs 24/7 live signal & persona schedule scouts with per-workspace `maxRunsPerTick`,
// `maxRunsPerDay`, and consecutive-failure circuit breakers so background scouts never starve CI/PR gates.
import type { BugEvidencePacket } from '@qa-army-platform/contracts/posthog';
import { isCancellation, ParentClosePolicy, patched, proxyActivities, startChild, WorkflowIdReusePolicy } from '@temporalio/workflow';
import {
  INTENT_SYNTHESIS_WORKFLOW_TYPE,
  intentSynthesisWorkflowId,
  type IntentSynthesisTriggerInput,
} from './intent-synthesis.ts';
import { CONTROL_QUEUE, DISCOVERY_RUN_WORKFLOW_TYPE, RUN_SCOUT_WORKFLOW_TYPE } from './shared.ts';
import type { DiscoveryExecutionResult, DiscoveryRunInput } from './discovery-run.ts';
import type { DiscoveryRunWorkflow } from './discovery-run.ts';

export interface ScoutSignalItem {
  readonly signalId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly targetUrl: string;
  readonly surface: 'web' | 'android' | 'ios';
  readonly message: string;
  readonly startRoute?: string;
  readonly routePath?: string;
  readonly signalKind?: string;
  readonly fingerprint?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly personaId?: string;
  readonly personaPrompt?: string;
  readonly dedicatedSoldier?: boolean;
}

export interface ScoutCoordinatorInput {
  readonly tickId: string;
  readonly workspaceId: string;
  readonly maxRunsPerTick: number;
  readonly maxRunsPerDay: number;
  readonly maxFailureStreak: number;
}

export interface ScoutCoordinatorActivities {
  claimDueScoutSignals(input: ScoutCoordinatorInput): Promise<{
    allowed: boolean;
    reason?: 'daily-cap' | 'circuit-open' | 'empty';
    signals: readonly ScoutSignalItem[];
  }>;
  recordScoutOutcome(input: {
    workspaceId: string;
    signalId: string;
    succeeded: boolean;
    findingsCount: number;
    exploreRunId?: string;
    bugCandidates?: readonly BugEvidencePacket[];
  }): Promise<void>;
}

export async function RunScoutWorkflow(signal: ScoutSignalItem): Promise<DiscoveryExecutionResult> {
  const exploreInput: DiscoveryRunInput = {
    exploreRunId: `scout-${signal.signalId}`,
    workspaceId: signal.workspaceId,
    projectId: signal.projectId,
    targetUrl: signal.targetUrl,
    surface: signal.surface,
    goal: `Reproduce and investigate live signal: ${signal.message.slice(0, 1000)}`,
    ...(signal.startRoute || signal.routePath ? { startRoute: signal.startRoute ?? signal.routePath } : {}),
    mode: 'read-only',
    maxSteps: 6,
    timeoutMs: 300_000,
    ...(signal.personaId ? { personaId: signal.personaId } : {}),
    ...(signal.personaPrompt ? { personaPrompt: signal.personaPrompt } : {}),
    ...(signal.dedicatedSoldier ? { dedicatedSoldier: true } : {}),
  };
  const child = await startChild<typeof DiscoveryRunWorkflow>(DISCOVERY_RUN_WORKFLOW_TYPE, {
    workflowId: `scout:explore:${signal.signalId}`,
    taskQueue: CONTROL_QUEUE,
    args: [exploreInput],
    parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
    workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
  });
  return await child.result();
}

export async function ScoutCoordinatorWorkflow(
  input: ScoutCoordinatorInput,
): Promise<{ dispatched: number; succeeded: number; blockedReason?: string }> {
  const acts = proxyActivities<ScoutCoordinatorActivities>({
    taskQueue: CONTROL_QUEUE,
    startToCloseTimeout: '1 minute',
    retry: { maximumAttempts: 2 },
  });

  const claimed = await acts.claimDueScoutSignals(input);
  if (!claimed.allowed || claimed.signals.length === 0) {
    return { dispatched: 0, succeeded: 0, ...(claimed.reason ? { blockedReason: claimed.reason } : {}) };
  }

  const bounded = claimed.signals.slice(0, Math.max(1, input.maxRunsPerTick));
  let succeeded = 0;
  const synthesisProjects = new Map<string, IntentSynthesisTriggerInput>();

  for (const sig of bounded) {
    try {
      const handle = await startChild<typeof RunScoutWorkflow>(RUN_SCOUT_WORKFLOW_TYPE, {
        workflowId: `scout:run:${sig.signalId}`,
        taskQueue: CONTROL_QUEUE,
        args: [sig],
        parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
        workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
      });
      const res = await handle.result();
      succeeded += 1;
      const bugCandidates = res.bugCandidates ?? [];
      await acts.recordScoutOutcome({
        workspaceId: input.workspaceId,
        signalId: sig.signalId,
        succeeded: true,
        findingsCount: Math.max(res.findings.length, bugCandidates.length),
        exploreRunId: `scout-${sig.signalId}`,
        ...(bugCandidates.length > 0 ? { bugCandidates } : {}),
      });
      synthesisProjects.set(sig.projectId, {
        workspaceId: sig.workspaceId,
        projectId: sig.projectId,
        trigger: 'POSTHOG_SIGNAL',
        sourceRef: {
          signalId: sig.signalId,
          findingsCount: Math.max(res.findings.length, bugCandidates.length),
        },
      });
    } catch {
      await acts.recordScoutOutcome({
        workspaceId: input.workspaceId,
        signalId: sig.signalId,
        succeeded: false,
        findingsCount: 0,
      });
    }
  }

  if (synthesisProjects.size > 0 && patched('intent-synthesis-trigger-v1')) {
    for (const [projectId, synthInput] of synthesisProjects) {
      try {
        await startChild(INTENT_SYNTHESIS_WORKFLOW_TYPE, {
          workflowId: intentSynthesisWorkflowId(projectId),
          taskQueue: CONTROL_QUEUE,
          args: [synthInput],
          parentClosePolicy: ParentClosePolicy.ABANDON,
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
        });
      } catch (err) {
        if (isCancellation(err)) throw err;
        // Fail open: synthesis is debounced per project and must never fail scout coordination.
      }
    }
  }

  return { dispatched: bounded.length, succeeded };
}
