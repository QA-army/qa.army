// BugHuntWorkflow: orchestrates 1..50 parallel Persona-driven Hermes bug hunters (`qa-army hunt --count 50`)
// without holding idle Hermes processes:
//   Turn 1 (Plan): Hermes reads AppMap `/frontier` + Personas (`SOUL.md` / distinct system prompts) and emits 1..50 charters.
//   Parallel Fan-Out: Executes up to `maxConcurrent` DiscoveryRunWorkflow children across the elastic runner fleet.
//   Turn 2 (Triage & Repro Proof): Hermes deduplicates findings, authors `e2e` repro Tests, runs them via
//   testRunWorkflow to confirm deterministic `ASSERTION_FAILED`, and records its mandatory Memory receipt.
import {
  CancellationScope,
  ParentClosePolicy,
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
} from './shared.ts';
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

export async function BugHuntWorkflow(input: BugHuntInput): Promise<BugHuntSummary> {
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

  async function exploreSlot(): Promise<void> {
    while (nextIdx < charters.length) {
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
        timeoutMs: 360_000,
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
      };
      const handle = await startChild<typeof DiscoveryRunWorkflow>(DISCOVERY_RUN_WORKFLOW_TYPE, {
        workflowId: `hunt:${input.huntId}:explore:${charter.hunterIndex}`,
        taskQueue: CONTROL_QUEUE,
        args: [childInput],
        parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
        workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
      });
      explorations[i] = await handle.result();
    }
  }

  await CancellationScope.cancellable(async () => {
    await Promise.all(
      Array.from({ length: Math.min(maxConcurrent, charters.length) }, () => exploreSlot()),
    );
  });

  const completedExplorations = explorations.filter((e): e is DiscoveryExecutionResult => e !== undefined);
  const rawFindings = completedExplorations.reduce((sum, e) => sum + e.findings.length, 0);

  // Turn 2: Hermes deduplicates findings and optionally authors failing e2e repro Tests.
  const triaged = await acts.triageAndAuthorRepros({
    hunt: input,
    explorations: completedExplorations,
  });

  const reproResults: { candidate: ReproCandidate; assertionFailed: boolean }[] = [];
  if (input.verifyRepros && triaged.reproCandidates.length > 0) {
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
