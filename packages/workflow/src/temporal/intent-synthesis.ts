// IntentScreengraphSynthesisWorkflow: durable background synthesis connecting
// Screengraph <-> Memory <-> Business/Product/User Intent <-> User Journeys -> Insights, Recommendations, and Bugs.
// Runs on CONTROL_QUEUE (`qa-army-control`) with debounced `intent-synth:${projectId}` workflow ID via `signalWithStart`.
// Workflow sandbox rules: no Node built-ins, no I/O, no clocks; activities are imported as types only.
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/common';
import {
  ActivityFailure,
  defineSignal,
  getExternalWorkflowHandle,
  isCancellation,
  log,
  ParentClosePolicy,
  patched,
  proxyActivities,
  setHandler,
  sleep,
  startChild,
  WorkflowIdReusePolicy,
} from '@temporalio/workflow';
import { CONTROL_QUEUE, INTENT_SYNTHESIS_SIGNAL_PATCH } from './shared.ts';

export const INTENT_SYNTHESIS_WORKFLOW_TYPE = 'IntentScreengraphSynthesisWorkflow';
export const INTENT_SYNTHESIS_SIGNAL_NAME = 'triggerSynthesis';

export function intentSynthesisWorkflowId(projectId: string): string {
  return `intent-synth:${projectId}`;
}

export type IntentSynthesisTriggerKind =
  | 'RUN_TERMINAL'
  | 'SITE_CONTEXT_UPDATED'
  | 'PR_CHECK_COMPLETED'
  | 'POSTHOG_SIGNAL'
  | 'MEMORY_UPDATED'
  | 'SCREENGRAPH_UPDATED'
  | 'DISCOVERY_COMPLETED'
  | 'MANUAL_SYNTHESIZE';

export interface IntentSynthesisTriggerInput {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly trigger: IntentSynthesisTriggerKind;
  readonly sourceRef?: Readonly<Record<string, unknown>>;
  readonly debounceMs?: number;
}

export interface SyncScreengraphStageResult {
  readonly syncedScreens: number;
  readonly syncedMoves: number;
  readonly linkedMemoryEdges: number;
}

export interface DeriveIntentHierarchyStageResult {
  readonly businessCount: number;
  readonly productCount: number;
  readonly userCount: number;
  readonly edgesWritten: number;
  readonly usedDecisionModel: boolean;
  readonly fallbackReason?: string;
}

export interface AlignUserJourneysStageResult {
  readonly journeysTotal: number;
  readonly coveredCount: number;
  readonly partialCount: number;
  readonly uncoveredCount: number;
  readonly driftingCount: number;
  readonly edgesWritten: number;
}

export interface SynthesizeInsightsStageResult {
  readonly insightsCount: number;
  readonly recommendationsCount: number;
  readonly bugsPromoted: number;
  readonly edgesWritten: number;
  readonly intentDocRefreshed: boolean;
  readonly usedDecisionModel: boolean;
  readonly fallbackReason?: string;
}

export interface IntentSynthesisResult {
  readonly status: 'COMPLETED' | 'DEGRADED_DETERMINISTIC';
  readonly workspaceId: string;
  readonly projectId: string;
  readonly lastTrigger: IntentSynthesisTriggerKind;
  readonly passesExecuted: number;
  readonly syncedScreens: number;
  readonly syncedMoves: number;
  readonly businessIntents: number;
  readonly productIntents: number;
  readonly userIntents: number;
  readonly journeysAligned: number;
  readonly insightsCount: number;
  readonly recommendationsCount: number;
  readonly bugsPromoted: number;
  readonly usedDecisionModel: boolean;
  readonly issues: readonly string[];
}

export interface IntentSynthesisActivities {
  syncScreengraphNodesAndEdges(input: IntentSynthesisTriggerInput): Promise<SyncScreengraphStageResult>;
  deriveIntentHierarchy(input: IntentSynthesisTriggerInput): Promise<DeriveIntentHierarchyStageResult>;
  alignUserJourneysAndCoverage(input: IntentSynthesisTriggerInput): Promise<AlignUserJourneysStageResult>;
  synthesizeInsightsRecommendationsAndBugs(input: IntentSynthesisTriggerInput): Promise<SynthesizeInsightsStageResult>;
}

export const triggerSynthesisSignal = defineSignal<[IntentSynthesisTriggerInput]>(INTENT_SYNTHESIS_SIGNAL_NAME);

/**
 * Asks for a synthesis of the Project from another workflow: starts one, or tells the one already running that there
 * is something new. Never fails its caller, except when the caller is cancelled.
 */
export async function requestSynthesis(input: IntentSynthesisTriggerInput): Promise<void> {
  const workflowId = intentSynthesisWorkflowId(input.projectId);
  const start = () =>
    startChild(INTENT_SYNTHESIS_WORKFLOW_TYPE, {
      workflowId,
      taskQueue: CONTROL_QUEUE,
      args: [input],
      parentClosePolicy: ParentClosePolicy.ABANDON,
      workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
    });
  try {
    await start();
  } catch (error) {
    if (isCancellation(error)) throw error;
    if (!(error instanceof WorkflowExecutionAlreadyStartedError) || !patched(INTENT_SYNTHESIS_SIGNAL_PATCH)) return;
    try {
      // It may end between the two calls. Then nothing is running and a new one can start.
      await getExternalWorkflowHandle(workflowId).signal(triggerSynthesisSignal, input).catch(async (gone: unknown) => {
        if (isCancellation(gone)) throw gone;
        await start();
      });
    } catch (again) {
      if (isCancellation(again)) throw again;
      log.warn('synthesis could not be requested', { projectId: input.projectId, error: String(again).slice(0, 200) });
    }
  }
}

const synthesisActs = proxyActivities<IntentSynthesisActivities>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '2 minutes',
  retry: {
    maximumAttempts: 2,
    initialInterval: '2 seconds',
    maximumInterval: '15 seconds',
  },
});

function stageErrorMessage(error: unknown, fallback: string): string {
  const cause = error instanceof ActivityFailure ? error.cause : error;
  if (cause instanceof Error && cause.message) {
    return cause.message.slice(0, 200);
  }
  return error instanceof Error && error.message ? error.message.slice(0, 200) : fallback;
}

export function deterministicIntentSynthesisFallback(
  input: IntentSynthesisTriggerInput,
  partial: Partial<IntentSynthesisResult> = {},
  issues: readonly string[] = [],
): IntentSynthesisResult {
  return {
    status: issues.length > 0 ? 'DEGRADED_DETERMINISTIC' : 'COMPLETED',
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    lastTrigger: input.trigger,
    passesExecuted: partial.passesExecuted ?? 1,
    syncedScreens: partial.syncedScreens ?? 0,
    syncedMoves: partial.syncedMoves ?? 0,
    businessIntents: partial.businessIntents ?? 0,
    productIntents: partial.productIntents ?? 0,
    userIntents: partial.userIntents ?? 0,
    journeysAligned: partial.journeysAligned ?? 0,
    insightsCount: partial.insightsCount ?? 0,
    recommendationsCount: partial.recommendationsCount ?? 0,
    bugsPromoted: partial.bugsPromoted ?? 0,
    usedDecisionModel: false,
    issues,
  };
}

const MAX_DEBOUNCED_PASSES = 3;

export async function IntentScreengraphSynthesisWorkflow(
  initialInput: IntentSynthesisTriggerInput,
): Promise<IntentSynthesisResult> {
  let latestInput = initialInput;
  let pendingPass = true;

  setHandler(triggerSynthesisSignal, (signalInput) => {
    latestInput = signalInput;
    pendingPass = true;
  });

  const requestedDebounce =
    initialInput.trigger === 'MANUAL_SYNTHESIZE'
      ? 0
      : Math.min(30_000, Math.max(0, initialInput.debounceMs ?? 500));
  if (requestedDebounce > 0) {
    await sleep(requestedDebounce);
  }

  let passesExecuted = 0;
  let lastResult = deterministicIntentSynthesisFallback(latestInput);

  while (pendingPass && passesExecuted < MAX_DEBOUNCED_PASSES) {
    pendingPass = false;
    passesExecuted += 1;
    const current = latestInput;
    const issues: string[] = [];

    let syncRes: SyncScreengraphStageResult = { syncedScreens: 0, syncedMoves: 0, linkedMemoryEdges: 0 };
    try {
      syncRes = await synthesisActs.syncScreengraphNodesAndEdges(current);
    } catch (error) {
      if (isCancellation(error)) throw error;
      const msg = stageErrorMessage(error, 'Screengraph sync fallback');
      issues.push(msg);
      log.warn('IntentScreengraphSynthesisWorkflow stage 1 degraded', { projectId: current.projectId, msg });
    }

    let intentRes: DeriveIntentHierarchyStageResult = {
      businessCount: 0,
      productCount: 0,
      userCount: 0,
      edgesWritten: 0,
      usedDecisionModel: false,
    };
    try {
      intentRes = await synthesisActs.deriveIntentHierarchy(current);
      if (intentRes.fallbackReason) issues.push(intentRes.fallbackReason);
    } catch (error) {
      if (isCancellation(error)) throw error;
      const msg = stageErrorMessage(error, 'Intent hierarchy derivation fallback');
      issues.push(msg);
      log.warn('IntentScreengraphSynthesisWorkflow stage 2 degraded', { projectId: current.projectId, msg });
    }

    let journeyRes: AlignUserJourneysStageResult = {
      journeysTotal: 0,
      coveredCount: 0,
      partialCount: 0,
      uncoveredCount: 0,
      driftingCount: 0,
      edgesWritten: 0,
    };
    try {
      journeyRes = await synthesisActs.alignUserJourneysAndCoverage(current);
    } catch (error) {
      if (isCancellation(error)) throw error;
      const msg = stageErrorMessage(error, 'User journey alignment fallback');
      issues.push(msg);
      log.warn('IntentScreengraphSynthesisWorkflow stage 3 degraded', { projectId: current.projectId, msg });
    }

    let insightsRes: SynthesizeInsightsStageResult = {
      insightsCount: 0,
      recommendationsCount: 0,
      bugsPromoted: 0,
      edgesWritten: 0,
      intentDocRefreshed: false,
      usedDecisionModel: false,
    };
    try {
      insightsRes = await synthesisActs.synthesizeInsightsRecommendationsAndBugs(current);
      if (insightsRes.fallbackReason) issues.push(insightsRes.fallbackReason);
    } catch (error) {
      if (isCancellation(error)) throw error;
      const msg = stageErrorMessage(error, 'Insights synthesis fallback');
      issues.push(msg);
      log.warn('IntentScreengraphSynthesisWorkflow stage 4 degraded', { projectId: current.projectId, msg });
    }

    lastResult = {
      status: issues.length > 0 ? 'DEGRADED_DETERMINISTIC' : 'COMPLETED',
      workspaceId: current.workspaceId,
      projectId: current.projectId,
      lastTrigger: current.trigger,
      passesExecuted,
      syncedScreens: syncRes.syncedScreens,
      syncedMoves: syncRes.syncedMoves,
      businessIntents: intentRes.businessCount,
      productIntents: intentRes.productCount,
      userIntents: intentRes.userCount,
      journeysAligned: journeyRes.journeysTotal,
      insightsCount: insightsRes.insightsCount,
      recommendationsCount: insightsRes.recommendationsCount,
      bugsPromoted: insightsRes.bugsPromoted,
      usedDecisionModel: intentRes.usedDecisionModel || insightsRes.usedDecisionModel,
      issues,
    };
  }

  return lastResult;
}
