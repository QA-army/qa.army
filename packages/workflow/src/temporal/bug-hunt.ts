// BugHuntWorkflow: orchestrates 1..50 parallel Persona-driven Hermes bug hunters (`qa-army hunt --count 50`)
// without holding idle Hermes processes:
//   Turn 1 (Plan): Hermes reads AppMap `/frontier` + Personas (`SOUL.md` / distinct system prompts) and emits 1..50 charters.
//   Parallel Fan-Out: Executes up to `maxConcurrent` DiscoveryRunWorkflow children across the elastic runner fleet.
//   Turn 2 (Triage & Repro Proof): Hermes deduplicates findings, authors `e2e` repro Tests, runs them via
//   testRunWorkflow to confirm deterministic `ASSERTION_FAILED`, and records its mandatory Memory receipt.
import {
  CancellationScope,
  isCancellation,
  log,
  ParentClosePolicy,
  patched,
  proxyActivities,
  startChild,
  WorkflowIdReusePolicy,
} from '@temporalio/workflow';
import {
  CONTROL_QUEUE,
  DISCOVERY_RUN_WORKFLOW_TYPE,
  RUNS_QUEUE,
  WORKFLOW_TYPE,
  type TestRunInput,
  WORK_LIFECYCLE_PATCH,
} from './shared.ts';
import { beginWork, checkWork, endWork, type WorkEnding, type WorkRef } from './work-lifecycle.ts';
import type {
  DiscoveryExecutionResult,
  DiscoveryRunInput,
  DiscoveryTargetJourney,
  ExploreFindingRecord,
} from './discovery-run.ts';
import type { DiscoveryRunWorkflow } from './discovery-run.ts';
import type { testRunWorkflow } from './workflows.ts';

export const MAX_HUNT_HUNTERS = 50;

export interface HuntPersonaSpec {
  readonly personaId: string;
  readonly name: string;
  readonly soulPrompt: string;
  readonly testAccountId?: string;
}

export interface BugHuntInput {
  readonly huntId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly targetUrl: string;
  readonly surface: 'web' | 'android' | 'ios';
  readonly count: number;
  readonly maxConcurrent: number;
  readonly personas: readonly HuntPersonaSpec[];
  readonly scopeGoal?: string;
  readonly verifyRepros: boolean;
  readonly openApiSpecUrl?: string;
  readonly dedicatedSoldier?: boolean;
  /** The improvement cycle this hunt belongs to. When the cycle stops, the hunt stops. */
  readonly cycleId?: string;
}

export interface PlannedHunterCharter {
  readonly hunterIndex: number;
  readonly personaId: string;
  readonly personaPrompt: string;
  readonly startRoute?: string;
  readonly goal: string;
  readonly testAccountId?: string;
  readonly focusRoutes?: readonly string[];
  readonly avoidRoutes?: readonly string[];
  readonly intentConstraints?: readonly string[];
  readonly memoryHints?: readonly string[];
  readonly priorFindings?: readonly string[];
  readonly targetJourney?: DiscoveryTargetJourney;
  readonly explorationRound?: number;
  readonly contextEnriched?: boolean;
}

export interface ReproCandidate {
  readonly finding: ExploreFindingRecord;
  readonly testId: string;
  readonly reproRunInput: TestRunInput;
}

export interface ConfirmedHuntBug {
  readonly finding: ExploreFindingRecord;
  readonly reproTestId: string;
  readonly reproRunId: string;
}

export interface BugHuntSummary {
  readonly huntId: string;
  readonly huntersPlanned: number;
  readonly exploreRunsCompleted: number;
  readonly rawFindings: number;
  readonly confirmedBugs: readonly ConfirmedHuntBug[];
  readonly unverifiedFindings: readonly ExploreFindingRecord[];
  readonly memoryReceiptId: string;
}

export interface BugHuntActivities {
  planBugHuntCharters(input: BugHuntInput): Promise<readonly PlannedHunterCharter[]>;
  triageAndAuthorRepros(input: {
    hunt: BugHuntInput;
    explorations: readonly DiscoveryExecutionResult[];
  }): Promise<{
    deduplicated: readonly ExploreFindingRecord[];
    reproCandidates: readonly ReproCandidate[];
  }>;
  finalizeBugHuntAndMemory(input: {
    hunt: BugHuntInput;
    deduplicated: readonly ExploreFindingRecord[];
    reproResults: readonly { candidate: ReproCandidate; assertionFailed: boolean }[];
  }): Promise<{
    confirmedBugs: readonly ConfirmedHuntBug[];
    unverifiedFindings: readonly ExploreFindingRecord[];
    memoryReceiptId: string;
  }>;
  checkReproAssertionFailed(input: { workspaceId: string; runId: string }): Promise<boolean>;
}

/** How long one hunter may explore. */
const HUNTER_MS = 360_000;

export async function BugHuntWorkflow(input: BugHuntInput): Promise<BugHuntSummary> {
  if (!patched(WORK_LIFECYCLE_PATCH)) return hunt(input);

  const work: WorkRef = {
    purpose: 'HUNT',
    sourceId: input.huntId,
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    ...(input.cycleId ? { cycleId: input.cycleId } : {}),
  };
  // Each hunter's browser is closed by its own exploration, which has ended by the time this one does.
  let ending: WorkEnding = { status: 'COMPLETED', closed: true };
  try {
    const answer = await beginWork({ ...work, reservedMs: HUNTER_MS });
    if (!answer.allowed) {
      ending = { status: 'CANCELLED', closed: true };
      return { huntId: input.huntId, huntersPlanned: 0, exploreRunsCompleted: 0, rawFindings: 0, confirmedBugs: [], unverifiedFindings: [], memoryReceiptId: '' };
    }
    return await hunt(input, work);
  } catch (error) {
    ending = { status: isCancellation(error) ? 'CANCELLED' : 'FAILED', closed: true };
    throw error;
  } finally {
    await endWork(work, ending);
  }
}

async function hunt(input: BugHuntInput, work?: WorkRef): Promise<BugHuntSummary> {
  const count = Math.max(1, Math.min(MAX_HUNT_HUNTERS, Math.floor(input.count)));
  const maxConcurrent = Math.max(1, Math.min(MAX_HUNT_HUNTERS, Math.floor(input.maxConcurrent)));

  const acts = proxyActivities<BugHuntActivities>({
    taskQueue: CONTROL_QUEUE,
    startToCloseTimeout: '5 minutes',
    retry: { maximumAttempts: 2 },
  });

  // Turn 1: Hermes partitions AppMap frontier across `count` hunters & personas.
  const charters = (await acts.planBugHuntCharters({ ...input, count })).slice(0, count);

  // Parallel Fan-Out: run up to `maxConcurrent` DiscoveryRunWorkflow children at once.
  const explorations: DiscoveryExecutionResult[] = new Array(charters.length);
  let nextIdx = 0;
  let stopped = false;
  let lastFailure: unknown;

  async function exploreSlot(): Promise<void> {
    while (nextIdx < charters.length && !stopped) {
      if (work?.cycleId && !(await checkWork(work)).allowed) {
        stopped = true;
        return;
      }
      const i = nextIdx++;
      const charter = charters[i]!;
      const exploreRunId = `${input.huntId}-exp-${charter.hunterIndex}`;
      const childInput: DiscoveryRunInput = {
        exploreRunId,
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        targetUrl: input.targetUrl,
        surface: input.surface,
        goal: charter.goal,
        ...(charter.startRoute ? { startRoute: charter.startRoute } : {}),
        mode: 'read-only',
        maxSteps: 6,
        timeoutMs: HUNTER_MS,
        personaId: charter.personaId,
        personaPrompt: charter.personaPrompt,
        ...(charter.testAccountId ? { testAccountId: charter.testAccountId } : {}),
        ...(charter.focusRoutes?.length ? { focusRoutes: charter.focusRoutes } : {}),
        ...(charter.avoidRoutes?.length ? { avoidRoutes: charter.avoidRoutes } : {}),
        ...(charter.intentConstraints?.length ? { intentConstraints: charter.intentConstraints } : {}),
        ...(charter.memoryHints?.length ? { memoryHints: charter.memoryHints } : {}),
        ...(charter.priorFindings?.length ? { priorFindings: charter.priorFindings } : {}),
        ...(charter.targetJourney ? { targetJourney: charter.targetJourney } : {}),
        ...(charter.explorationRound !== undefined ? { explorationRound: charter.explorationRound } : {}),
        contextEnriched: charter.contextEnriched ?? true,
        ...(i === 0 && input.openApiSpecUrl ? { openApiSpecUrl: input.openApiSpecUrl } : {}),
        ...(input.dedicatedSoldier ? { dedicatedSoldier: true } : {}),
        ...(work?.cycleId ? { cycleId: work.cycleId } : {}),
      };
      const handle = await startChild<typeof DiscoveryRunWorkflow>(DISCOVERY_RUN_WORKFLOW_TYPE, {
        workflowId: `hunt:${input.huntId}:explore:${charter.hunterIndex}`,
        taskQueue: CONTROL_QUEUE,
        args: [childInput],
        parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
        workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
      });
      try {
        explorations[i] = await handle.result();
      } catch (error) {
        if (!work || isCancellation(error)) throw error;
        // One hunter that broke down does not take away what the others find.
        lastFailure = error;
        log.warn('a hunter failed', { huntId: input.huntId, hunter: charter.hunterIndex, error: String(error).slice(0, 200) });
      }
    }
  }

  await CancellationScope.cancellable(async () => {
    await Promise.all(
      Array.from({ length: Math.min(maxConcurrent, charters.length) }, () => exploreSlot()),
    );
  });

  const completedExplorations = explorations.filter((e): e is DiscoveryExecutionResult => e !== undefined);
  if (work && completedExplorations.length === 0 && lastFailure !== undefined) throw lastFailure;
  const rawFindings = completedExplorations.reduce((sum, e) => sum + e.findings.length, 0);

  // Turn 2: Hermes deduplicates findings and optionally authors failing e2e repro Tests.
  const triaged = await acts.triageAndAuthorRepros({
    hunt: input,
    explorations: completedExplorations,
  });

  const reproResults: { candidate: ReproCandidate; assertionFailed: boolean }[] = [];
  if (input.verifyRepros && !stopped && triaged.reproCandidates.length > 0) {
    let reproCursor = 0;
    async function reproSlot(): Promise<void> {
      while (reproCursor < triaged.reproCandidates.length) {
        const idx = reproCursor++;
        const candidate = triaged.reproCandidates[idx]!;
        const handle = await startChild<typeof testRunWorkflow>(WORKFLOW_TYPE, {
          workflowId: `hunt:${input.huntId}:repro:${candidate.reproRunInput.runId}`,
          taskQueue: RUNS_QUEUE,
          args: [candidate.reproRunInput],
          parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
          workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
        });
        await handle.result();
        const assertionFailed = await acts.checkReproAssertionFailed({
          workspaceId: input.workspaceId,
          runId: candidate.reproRunInput.runId,
        });
        reproResults.push({ candidate, assertionFailed });
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(maxConcurrent, triaged.reproCandidates.length) }, () => reproSlot()),
    );
  }

  const finalized = await acts.finalizeBugHuntAndMemory({
    hunt: input,
    deduplicated: triaged.deduplicated,
    reproResults,
  });

  if (!finalized.memoryReceiptId || finalized.memoryReceiptId.trim().length === 0) {
    throw new Error('BugHuntWorkflow requires a non-empty session-end memoryReceiptId.');
  }

  return {
    huntId: input.huntId,
    huntersPlanned: charters.length,
    exploreRunsCompleted: completedExplorations.length,
    rawFindings,
    confirmedBugs: finalized.confirmedBugs,
    unverifiedFindings: finalized.unverifiedFindings,
    memoryReceiptId: finalized.memoryReceiptId,
  };
}
