// One PR check, as one Temporal workflow: the parent of one reference testRunWorkflow per selected
// saved Test (workflows.ts, unchanged). It binds the exact PR head and preview (resolvePrTarget),
// admits a canonical Run per Test (admitPrCheckRun, keyed by verification, Test and attempt), starts
// each Run's testRunWorkflow as a child with a deterministic workflow ID, awaits them, reads each
// child's terminal Run record (readPrCheckRun) and publishes the typed aggregate (publishPrCheck).
// Children own execution, assertions, evidence, settlement and cleanup; the parent never judges.
//
// Rules it enforces:
// - Every child keeps its own outcome: PASSED, FAILED, ERROR and CANCELLED stay distinct per Test.
// - A Test whose required assertion was not evaluated is ERROR, never green.
// - The aggregate is the reference's worst-first rule (status/run-status.ts aggregateStatus), and
//   only PASSED passes the gate (checkConclusion).
// Workflow sandbox rules, as workflows.ts: no Node, no I/O, no clocks; activities are types only.
// Child workflows, IDs and parent close policy: https://docs.temporal.io/child-workflows ,
// https://docs.temporal.io/parent-close-policy , https://docs.temporal.io/workflow-execution/workflowid-runid
import { ApplicationFailure, CancellationScope, defineSignal, getExternalWorkflowHandle, isCancellation, log, ParentClosePolicy, patched, proxyActivities, setHandler, sleep, startChild, TemporalFailure, WorkflowIdReusePolicy, workflowInfo } from '@temporalio/workflow';
import type { RunError } from '../runs/lifecycle.ts';
import { aggregateStatus, checkConclusion, type RunStatus } from '../status/run-status.ts';
import type { DiscoveryExecutionResult, DiscoveryRunInput, DiscoveryRunWorkflow, ExploreFindingRecord, ObservedExploreStep } from './discovery-run.ts';
import { baseVerificationId, type DynamicSubject, type DynamicValidation, validateDynamic } from './dynamic-validation.ts';
import type { PrCheckActivities } from './pr-check-activities.ts';
import type { PrCheckSelectionInput, PrCheckSelectionResult, PrCheckSelectionWorkflow } from './pr-check-selection.ts';
import { INTENT_SYNTHESIS_WORKFLOW_TYPE, intentSynthesisWorkflowId, type IntentScreengraphSynthesisWorkflow, type IntentSynthesisTriggerInput } from './intent-synthesis.ts';
import { CONTROL_QUEUE, DISCOVERY_RUN_WORKFLOW_TYPE, PRIORITY, PRCHECK_DYNAMIC_EXPLORE_PATCH, PRCHECK_HERMES_CONTROL_QUEUE_PATCH, PRCHECK_HERMES_PLAN_FALLBACK_PATCH, PRCHECK_HERMES_PLAN_PATCH, PRCHECK_SELECTION_WORKFLOW_PATCH, PR_CHECK_SELECTION_WORKFLOW_TYPE, type PrCheckSelectionConfig, RUNS_QUEUE, type TestRunInput, WORKFLOW_TYPE } from './shared.ts';
import { type PrCheckFixLink, requestVerifiedFixes, type VerifiedFixOptIn } from './verified-fix-trigger.ts';
import type { testRunWorkflow } from './workflows.ts';

export const PR_CHECK_WORKFLOW_TYPE = 'prCheckWorkflow';
const PRCHECK_INTENT_SYNTHESIS_PATCH = 'prcheck-intent-synthesis-v1';

/** The most children one check may start in this release (50 regression + 10 dynamic + 10 differential base + 5 explore). */
export const PR_CHECK_MAX_TESTS = 75;

export type Coverage = 'regression' | 'dynamic';

/** One selected saved Test, pinned to the revision the plan accepted. */
export interface PrCheckTest {
  testId: string;
  /** The saved Test's revision (its updatedAt in the reference store): a Test changed since is not run. */
  revision: string;
  coverage: Coverage;
}

/** A bounded goal-directed `e2e explore` charter planned for Dynamic PR verification. */
export interface PrCheckExploreGoal {
  id: string;
  goal: string;
  startRoute?: string;
  acceptanceCriteria: string[];
  maxSteps?: number;
  mode?: 'read-only' | 'guarded';
  changeEvidence?: { file: string; why: string }[];
}

export interface PrCheckPlannerSkipped {
  reason: string;
}

/** The parent's only argument. Its workflow ID is the verification's (prCheckWorkflowId). */
export interface PrCheckInput {
  /** Who the check acts for (the GitHub App event's actor); carried into every published summary. */
  actorId: string;
  /** The signed delivery that started this check; repeat deliveries arrive as prEvent signals and are de-duplicated by it. */
  deliveryHash: string;
  /** The Workspace (the reference's team) and Project that own the Tests and Runs. */
  teamId: string;
  projectId: string;
  repo: string;
  prNumber: number;
  headSha: string;
  previewUrl: string;
  verificationId: string;
  /** 1-based; an explicit rerun is a new attempt of the same verification. */
  attempt: number;
  /**
   * Every selected Test, Regression and Dynamic alike (coverage says which). This parent is the only
   * place that admits and runs them for an enrolled Project. More than PR_CHECK_MAX_TESTS is refused
   * up front, never cut. No secret here or anywhere in history: a Vercel bypass is fetched by the
   * child's activities at attempt time.
   */
  tests: PrCheckTest[];
  /**
   * Differential acceptance of Dynamic coverage (dynamic-validation.ts, behind DYNAMIC_DIFFERENTIAL_PATCH).
   * Optional, so L0/L1 starts still decode. With a base, each subject's saved Test (a Dynamic Test in
   * `tests`) runs again on the base preview after every head child has ended. Those base Runs are not
   * charged, and head plus base count against PR_CHECK_MAX_TESTS.
   */
  baseSha?: string;
  basePreviewUrl?: string | null;
  /** planPrCheck's dynamicSubjects, plus each saved toAuthor Test with its distinguishingAssertion. */
  dynamicSubjects?: DynamicSubject[];
  /**
   * The Workspace's Verified Fix consent (verified-fix-trigger.ts, behind VERIFIED_FIX_PATCH). Optional,
   * so earlier starts still decode. Opted in: after the children end, each FAILED child with a judged
   * FAILED assertion gets one fix job; the check's conclusion does not change.
   */
  verifiedFix?: VerifiedFixOptIn;
  /**
   * Open parents of the same PR this check replaces (an older head's prCheck workflow IDs). Behind
   * SUPERSESSION_PATCH the parent signals each prSuperseded before its first publication; one that
   * already closed is recorded and left alone.
   */
  supersedes?: string[];
  /**
   * ADR-007: when true (behind PRCHECK_HERMES_PLAN_PATCH), the parent invokes `selectPrCheckTests`
   * (Hermes `planPrCheck` over API projection) to select Regression + Dynamic coverage and return
   * `dynamicSubjects` or bounded `exploreGoals` directly inside the workflow.
   */
  planInWorkflow?: boolean;
  /** Optional pre-supplied goal-directed explore charters (behind PRCHECK_DYNAMIC_EXPLORE_PATCH). */
  exploreGoals?: PrCheckExploreGoal[];
  /** Intelligent regression + dynamic selection config for PrCheckSelectionWorkflow. */
  selectionConfig?: PrCheckSelectionConfig;
}

/** A repeat delivery of the event that started the check (Signal-With-Start). */
export interface PrEvent {
  deliveryHash: string;
  headSha: string;
}
export const prEventSignal = defineSignal<[PrEvent]>('prEvent');

/**
 * A newer head replaced this check's head. Sent by the new head's parent (input.supersedes), or implied
 * by a prEvent whose headSha is not the head this check is bound to. The open parent winds down: its
 * children are asked to cancel, each runs its own cleanup (Test Account release, device sweep), and the
 * parent publishes CANCELLED to its own head only.
 */
export interface PrSuperseded {
  headSha: string;
  /** The verification and parent that replaced this one, when it was a parent's signal. */
  verificationId: string | null;
  workflowId: string | null;
  /** The delivery, when it was a prEvent. */
  deliveryHash: string | null;
}
export const prSupersededSignal = defineSignal<[PrSuperseded]>('prSuperseded');

/** Which publication this is: before any child, after each child ends, and the verdict. */
export type PrCheckPhase = 'STARTED' | 'PROGRESS' | 'TERMINAL';

/** The exact head and preview the check is bound to (resolvePrTarget). */
export interface PrTarget {
  repo: string;
  prNumber: number;
  headSha: string;
  previewUrl: string;
  /** Who bound it: the signed event's resolver, or the start input in a port stub. */
  resolvedBy: string;
}

export interface AdmitPrCheckRunInput {
  check: PrCheckInput;
  target: PrTarget;
  test: PrCheckTest;
  /** false for a differential base Run: it is a Run, but the wallet is not charged for it. Absent means chargeable. */
  chargeable?: boolean;
}

/** The admission port's idempotency key: one canonical Run per verification, Test and attempt. */
export function prCheckAdmissionKey(verificationId: string, testId: string, attempt: number): string {
  return `pr:${verificationId}:${testId}:${attempt}`;
}

/** A canonical Run ready for its child, or the reason the Test can't run on this check. */
export type AdmittedRun =
  | { admitted: true; runId: string; childInput: TestRunInput }
  | { admitted: false; runId: null; error: RunError };

/** The engine that actually ran, from the Run's own receipt (its e2e report), never from config. */
export interface EngineReceipt {
  runner: { name: string; version: string } | null;
  engine: { name: string; version: string } | null;
  target: string | null;
  browser: string | null;
  /** The device the farm recorded on the Run (input.device). */
  provider: string | null;
  /** evidenceFacts.modelCalls as the engine stamped it. */
  modelCalls: number | null;
  /** The sum of the report's per-step metrics.modelCalls, a cross-check on modelCalls. */
  reportModelCalls: number | null;
  /** Each model the report's steps name, as "<provider>/<model>". */
  models: string[];
}

/** One assertion of the saved Test as the Run judged it. */
export interface AssertionResult {
  title: string;
  /** PASSED or FAILED when judged; anything else is unevaluated. */
  status: string;
  evaluated: boolean;
  /** The evidence name of the frame the judge was sent. */
  judgedFrame: string | null;
  /**
   * The saved Test step this assertion is: `position:{position}`, the Verified Fix job's assertion_step_id.
   * The saved Test has no step IDs, so the position names the step. Unset in items read before L2.
   */
  stepId?: string;
  /** 0-based index of the step in the saved Test revision's steps (the fix job's assertion_position). */
  position?: number;
}

export interface PrCheckItem {
  testId: string;
  revision: string;
  coverage: Coverage;
  childWorkflowId: string;
  runId: string | null;
  /** The child's terminal status (status/run-status.ts), kept distinct: PASSED, FAILED, ERROR, CANCELLED (and MOCKED, FLAKY). */
  status: RunStatus;
  /** The engine's verdict (output.result) when it gave one. */
  verdict: string | null;
  reason: string | null;
  assertions: AssertionResult[];
  /** Evidence names of the Run's replay: the MP4 and the engine's original recording. */
  replay: { video: string | null; original: string | null; sha256: string | null };
  engine: EngineReceipt | null;
  /** True once the child ended and its Run was read (or the Test was refused); false while it runs. */
  ended?: boolean;
  /** The Verified Fix job this FAILED item requested, when the Workspace opted in (verified-fix-trigger.ts). */
  fix?: PrCheckFixLink;
  /** Observed exploration steps on a clean `e2e explore` pass, for promotion into a saved Regression Test. */
  observedSteps?: readonly ObservedExploreStep[];
  /** Candidate explorer issues that did not reproduce in a clean-session replay (advisory, never blocking). */
  unconfirmedFindings?: readonly ExploreFindingRecord[];
}

export interface PrCheckSummary {
  /** STARTED, PROGRESS (after each child) or TERMINAL. publishPrCheck is idempotent on (verificationId, attempt, phase, ended). */
  phase?: PrCheckPhase;
  /** How many items have ended: PROGRESS publications are told apart by it. */
  ended?: number;
  actorId?: string;
  workflowId: string;
  verificationId: string;
  attempt: number;
  repo: string;
  prNumber: number;
  headSha: string;
  previewUrl: string;
  /** Worst first (FAILED > ERROR > CANCELLED > MOCKED > FLAKY > PASSED); empty is ERROR. Over ended items only before TERMINAL. */
  aggregate: RunStatus;
  /** The gate's conclusion; null before TERMINAL, so no publication claims a verdict early. */
  conclusion: 'success' | 'failure' | 'action_required' | 'cancelled' | null;
  counts: Partial<Record<RunStatus, number>>;
  byCoverage: Record<Coverage, Partial<Record<RunStatus, number>>>;
  items: PrCheckItem[];
  /** The differential base Runs (one per Dynamic subject), never part of aggregate, counts or conclusion. */
  baseItems?: PrCheckItem[];
  /** Differential acceptance of the Dynamic items, at TERMINAL. dynamicValidated false turns success into action_required. */
  dynamicValidation?: DynamicValidation;
  /** Set when a newer head replaced this check's head while it ran. headSha above stays this check's own. */
  supersededBy?: PrSuperseded;
  /** The older parents this check signalled (input.supersedes): signalled false when one had already closed. */
  superseded?: { workflowId: string; signalled: boolean; detail: string | null }[];
  /** Present when Hermes skipped Dynamic testing because the PR made no customer-facing UI change. */
  plannerSkipped?: PrCheckPlannerSkipped;
}

/** What publishPrCheck reports back: Seat 2's GitHub check run, or the stub's refusal to claim one. */
export interface PublishedCheck {
  published: boolean;
  checkRunId: string | null;
  detail: string;
}

/** The parent's workflow ID: one verification attempt, one parent; a duplicate start reuses it. */
export function prCheckWorkflowId(verificationId: string, attempt: number): string {
  return `prcheck/${verificationId}/${attempt}`;
}

/** A child's workflow ID: deterministic in verification, Test and attempt. */
export function childWorkflowId(verificationId: string, testId: string, attempt: number): string {
  return `${verificationId}/${testId}/${attempt}`;
}

/** The child that replays one explore finding. The finding is in the ID: two findings can be saved as one Test. */
export function findingWorkflowId(verificationId: string, testId: string, attempt: number, findingId: string): string {
  return `${childWorkflowId(verificationId, testId, attempt)}/finding-${findingId.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80)}`;
}

const control = proxyActivities<PrCheckActivities>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: '1 minute',
  retry: { maximumAttempts: 5 },
});

/** How long one Test waits for a free Run slot in a full Workspace, and the pause between tries. */
const ADMISSION_WAIT_MS = 30 * 60_000;
const ADMISSION_POLL_MS = 15_000;
/** Waiting for a Run slot, in place of failing the check. Recorded only by a check that has to wait. */
export const ADMISSION_WAIT_PATCH = 'prcheck-admission-wait';

/** The hosted admission's "no free Run slot yet" (its port throws it), told apart from a real fault. */
function isAdmissionWaiting(error: unknown): boolean {
  for (let e = error as Error | undefined; e instanceof Error; e = e.cause as Error | undefined) if (e.message.includes('ADMISSION_WAITING')) return true;
  return false;
}

/**
 * Admits one Test, waiting while the Workspace has no free Run slot. The slots are often held by this
 * check's own Runs, so failing here would cancel the Runs that are about to free one. A Test still
 * waiting at the limit is refused by itself and the other Tests keep their results.
 */
async function admitRun(input: AdmitPrCheckRunInput): Promise<AdmittedRun> {
  const deadline = Date.now() + ADMISSION_WAIT_MS;
  for (;;) {
    try {
      return await control.admitPrCheckRun(input);
    } catch (error) {
      if (isCancellation(error) || !isAdmissionWaiting(error) || !patched(ADMISSION_WAIT_PATCH)) throw error;
      if (Date.now() >= deadline) {
        return { admitted: false, runId: null, error: { code: 'ADMISSION_WAITING', message: 'No Run slot became free in this Workspace within 30 minutes', stage: 'plan', retryable: true } };
      }
      await sleep(ADMISSION_POLL_MS);
    }
  }
}

/**
 * ADR-007 2-queue separation: Hermes `planPrCheck` runs exclusively on `qa-army-control` (CONTROL_QUEUE),
 * isolated from browser binaries and repository credentials.
 */
const hermesPlanControl = proxyActivities<Pick<PrCheckActivities, 'selectPrCheckTests'>>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '5 minutes',
  retry: { maximumAttempts: 3 },
});

/**
 * The L1 contract (actorId, phased publication, refusal over the cap, cancellation publication) is
 * behind this patch, so an L0 history (one publish at the end, a silent cap) still replays
 * (https://docs.temporal.io/develop/typescript/versioning#patching).
 */
export const PR_CHECK_CONTRACT_PATCH = 'prcheck-l1-contract';

/** Differential acceptance (base children, wallet-free base Runs, head plus base under the cap, dynamicValidated). */
export const DYNAMIC_DIFFERENTIAL_PATCH = 'prcheck-dynamic-differential';
/** The Verified Fix trigger at the check's normal end (only a check that carries verifiedFix records it). */
export const VERIFIED_FIX_PATCH = 'prcheck-verified-fix';
/** Supersession by a newer head (prSuperseded, or a prEvent on another head). Every new check records it. */
export const SUPERSESSION_PATCH = 'prcheck-supersession';
/** Most severe finding first, and the next one when a finding does not reproduce. Before it, one finding was replayed. */
export const NEXT_FINDING_PATCH = 'prcheck-next-finding';
/** A child that cannot start is an ERROR item, and a check that fails still publishes a final result. */
export const FINAL_RESULT_PATCH = 'prcheck-final-result';

/** How long a failed check waits for its children to clean up before it publishes. */
const FAILED_CHECK_CLEANUP_MS = 5 * 60_000;

/** The innermost message: a Temporal failure's own message only says which activity or child failed. */
function rootMessage(error: unknown): string {
  let e = error;
  while (e instanceof Error && e.cause instanceof Error) e = e.cause;
  return (e instanceof Error ? e.message : String(e)).slice(0, 300);
}

/** Starts a child, or says why it could not start: one child must not end the whole check. */
async function tryStart<T>(start: () => Promise<T>): Promise<{ child: T; refused?: undefined } | { child?: undefined; refused: string }> {
  try {
    return { child: await start() };
  } catch (error) {
    if (isCancellation(error) || !patched(FINAL_RESULT_PATCH)) throw error;
    return { refused: `CHILD_START_FAILED: ${rootMessage(error)}` };
  }
}

/** What a check that fails needs to publish its final result. */
interface OpenCheck {
  /** Cancels the children and waits for their cleanup. */
  stop?: () => Promise<void>;
  /** Every item that has not ended gets this status and reason; the result is the final summary. */
  close?: (status: RunStatus, reason: string) => PrCheckSummary;
  /** The final summary, once the check has one. */
  final?: PrCheckSummary;
  published?: boolean;
}

const emptyItem = (base: Pick<PrCheckItem, 'testId' | 'revision' | 'coverage' | 'childWorkflowId'>, rest: Partial<PrCheckItem> = {}): PrCheckItem => ({
  ...base,
  runId: null,
  status: 'ERROR',
  verdict: null,
  reason: null,
  assertions: [],
  replay: { video: null, original: null, sha256: null },
  engine: null,
  ...rest,
});

export async function prCheckWorkflow(input: PrCheckInput): Promise<PrCheckSummary> {
  const check: OpenCheck = {};
  try {
    return await runPrCheck(input, check);
  } catch (error) {
    if (check.published || !patched(FINAL_RESULT_PATCH)) throw error;
    await CancellationScope.nonCancellable(() => publishFailedCheck(input, check, error));
    // A plain Error would only retry the workflow task, with the check open for as long as it fails.
    throw error instanceof TemporalFailure ? error : ApplicationFailure.nonRetryable(rootMessage(error), 'PR_CHECK_FAILED');
  }
}

/** The final result of a check that failed or was cancelled before it could publish one. */
async function publishFailedCheck(input: PrCheckInput, check: OpenCheck, error: unknown): Promise<void> {
  const cancelled = isCancellation(error);
  const status: RunStatus = cancelled ? 'CANCELLED' : 'ERROR';
  const reason = cancelled ? 'CANCELLED: the check was cancelled before this Test ended' : `CHECK_FAILED: ${rootMessage(error)}`;
  try {
    await check.stop?.();
    const summary = check.final ?? check.close?.(status, reason) ?? unstartedSummary(input, status, reason);
    // The check did not finish, so what did pass does not make it green.
    await control.publishPrCheck(check.final || summary.conclusion !== 'success' ? summary : { ...summary, conclusion: 'action_required' });
  } catch (publishError) {
    log.error('The failed PR check could not publish its final result', { verificationId: input.verificationId, error: rootMessage(publishError) });
  }
}

/** The final summary of a check that failed before it knew its target. */
function unstartedSummary(input: PrCheckInput, status: RunStatus, reason: string): PrCheckSummary {
  const items = input.tests.map((test) => emptyItem({ testId: test.testId, revision: test.revision, coverage: test.coverage, childWorkflowId: childWorkflowId(input.verificationId, test.testId, input.attempt) }, { status, reason, ended: true }));
  return {
    phase: 'TERMINAL',
    ended: items.length,
    actorId: input.actorId,
    workflowId: workflowInfo().workflowId,
    verificationId: input.verificationId,
    attempt: input.attempt,
    repo: input.repo,
    prNumber: input.prNumber,
    headSha: input.headSha,
    previewUrl: input.previewUrl,
    aggregate: status,
    conclusion: checkConclusion(status),
    counts: count(items),
    byCoverage: { regression: count(items.filter((i) => i.coverage === 'regression')), dynamic: count(items.filter((i) => i.coverage === 'dynamic')) },
    items,
  };
}

async function runPrCheck(input: PrCheckInput, check: OpenCheck): Promise<PrCheckSummary> {
  // Repeat deliveries of the starting event (Signal-With-Start on an open parent) are recorded and
  // de-duplicated; the check already in progress answers them.
  const deliveries = new Set<string>(input.deliveryHash ? [input.deliveryHash] : []);
  // Supersession: a request is kept even if it arrives before the patch is known; it acts only behind
  // SUPERSESSION_PATCH, by cancelling the scope the children run in (never the parent's own scope).
  let supersession = false;
  let boundHead = input.headSha;
  let supersededBy: PrSuperseded | undefined;
  const work = new CancellationScope();
  const supersede = (by: PrSuperseded) => {
    if (supersededBy || !by.headSha || by.headSha === boundHead) return;
    supersededBy = by;
    if (supersession) work.cancel();
  };
  setHandler(prEventSignal, (event: PrEvent) => {
    deliveries.add(event.deliveryHash);
    if (supersession) supersede({ headSha: event.headSha, verificationId: null, workflowId: null, deliveryHash: event.deliveryHash });
  });
  setHandler(prSupersededSignal, (by: PrSuperseded) => supersede(by));

  if (!patched(PR_CHECK_CONTRACT_PATCH)) return l0PrCheck(input);
  supersession = patched(SUPERSESSION_PATCH);
  if (supersession && supersededBy) work.cancel();

  const target = await control.resolvePrTarget(input);
  boundHead = target.headSha;
  // The older heads' open parents for this PR are told before this check's first publication.
  const superseded: NonNullable<PrCheckSummary['superseded']> = [];
  if (supersession) {
    for (const workflowId of input.supersedes ?? []) {
      if (workflowId === workflowInfo().workflowId) continue;
      try {
        await getExternalWorkflowHandle(workflowId).signal(prSupersededSignal, { headSha: target.headSha, verificationId: input.verificationId, workflowId: workflowInfo().workflowId, deliveryHash: null });
        superseded.push({ workflowId, signalled: true, detail: null });
      } catch (error) {
        superseded.push({ workflowId, signalled: false, detail: (error as Error | null)?.message ?? String(error) });
      }
    }
  }
  const items: PrCheckItem[] = [];
  const baseItems: PrCheckItem[] = [];
  let dynamicValidation: DynamicValidation | undefined;
  // Only a check that carries Dynamic subjects records the marker, so other new histories stay as L1's.
  let differential = (input.dynamicSubjects?.length ?? 0) > 0 && patched(DYNAMIC_DIFFERENTIAL_PATCH);
  let tests = input.tests;
  let resolvedDynamicSubjects = input.dynamicSubjects;
  let exploreGoals: PrCheckExploreGoal[] = input.exploreGoals ?? [];
  let plannerSkipped: PrCheckPlannerSkipped | undefined;
  const summarize = (phase: PrCheckPhase, list: PrCheckItem[] = items): PrCheckSummary => {
    const ended = list.filter((i) => i.ended);
    const skippedPass = Boolean(plannerSkipped) && list.length === 0 && exploreGoals.length === 0;
    const aggregate: RunStatus = skippedPass ? 'PASSED' : aggregateStatus((phase === 'TERMINAL' ? list : ended).map((i) => i.status));
    return {
      phase,
      ended: ended.length,
      actorId: input.actorId,
      workflowId: workflowInfo().workflowId,
      verificationId: input.verificationId,
      attempt: input.attempt,
      repo: target.repo,
      prNumber: target.prNumber,
      headSha: target.headSha,
      previewUrl: target.previewUrl,
      aggregate,
      conclusion: phase === 'TERMINAL' ? checkConclusion(aggregate) : null,
      counts: count(phase === 'TERMINAL' ? list : ended),
      byCoverage: { regression: count(list.filter((i) => i.coverage === 'regression' && (phase === 'TERMINAL' || i.ended))), dynamic: count(list.filter((i) => i.coverage === 'dynamic' && (phase === 'TERMINAL' || i.ended))) },
      items: list,
      ...(differential ? { baseItems } : {}),
      ...(dynamicValidation ? { dynamicValidation } : {}),
      ...(supersededBy && supersession ? { supersededBy } : {}),
      ...(superseded.length > 0 ? { superseded } : {}),
      ...(plannerSkipped ? { plannerSkipped } : {}),
    };
  };

  // Every child ends somewhere this parent can wait for it (a superseded check waits for their cleanup).
  const childEnds: Promise<unknown>[] = [];
  const closeItems = (status: RunStatus, reason: string) => {
    for (const item of [...items, ...baseItems]) if (!item.ended) Object.assign(item, { status, reason, ended: true });
    return summarize('TERMINAL');
  };
  check.close = closeItems;
  check.stop = async () => {
    work.cancel();
    if (childEnds.length > 0) await Promise.race([Promise.all(childEnds), sleep(FAILED_CHECK_CLEANUP_MS)]);
  };
  /** The check's one final publication. */
  const publishFinal = async (summary: PrCheckSummary): Promise<PrCheckSummary> => {
    check.final = summary;
    await control.publishPrCheck(summary);
    check.published = true;
    return summary;
  };

  // ADR-007 Seam: Seat 4's planPrCheck activity or dedicated PrCheckSelectionWorkflow child runs selection inside the parent when requested.
  if (input.planInWorkflow === true && patched(PRCHECK_HERMES_PLAN_PATCH)) {
    const useControlQueue = patched(PRCHECK_HERMES_CONTROL_QUEUE_PATCH);
    const applyPlanResult = (planned: PrCheckSelectionResult) => {
      tests = planned.tests;
      if (planned.dynamicSubjects !== undefined) {
        resolvedDynamicSubjects = planned.dynamicSubjects;
        if (!differential && resolvedDynamicSubjects.length > 0 && patched(DYNAMIC_DIFFERENTIAL_PATCH)) {
          differential = true;
        }
      }
      if (planned.exploreGoals !== undefined) exploreGoals = planned.exploreGoals;
      if (planned.plannerSkipped !== undefined) plannerSkipped = planned.plannerSkipped;
    };
    const runPlan = async (): Promise<PrCheckSelectionResult> => {
      if (patched(PRCHECK_SELECTION_WORKFLOW_PATCH)) {
        const cfg = input.selectionConfig;
        const rawReqReg = cfg?.requestedRegressionCount;
        const rawMaxDyn = cfg?.maxDynamicTests;
        const selectionInput: PrCheckSelectionInput = {
          check: input,
          target,
          requestedRegressionCount: rawReqReg !== undefined && Number.isFinite(rawReqReg)
            ? Math.max(0, Math.min(50, Math.floor(rawReqReg)))
            : 5,
          dynamicEnabled: cfg?.dynamicEnabled ?? true,
          maxDynamicTests: rawMaxDyn !== undefined && Number.isFinite(rawMaxDyn)
            ? Math.max(0, Math.min(10, Math.floor(rawMaxDyn)))
            : 10,
          autoSelectFromDiff: cfg?.autoSelectFromDiff ?? true,
        };
        const selectionChild = await startChild<typeof PrCheckSelectionWorkflow>(PR_CHECK_SELECTION_WORKFLOW_TYPE, {
          workflowId: `prcheck:select:${input.verificationId}:${input.attempt}`,
          taskQueue: CONTROL_QUEUE,
          args: [selectionInput],
          parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
          workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
          priority: { priorityKey: PRIORITY.prGate },
          memo: { verificationId: input.verificationId, repo: input.repo, prNumber: input.prNumber },
        });
        return await selectionChild.result();
      }
      return useControlQueue
        ? hermesPlanControl.selectPrCheckTests({ check: input, target })
        : control.selectPrCheckTests({ check: input, target });
    };
    if (patched(PRCHECK_HERMES_PLAN_FALLBACK_PATCH)) {
      try {
        applyPlanResult(await runPlan());
      } catch (error) {
        if (isCancellation(error)) throw error;
        log.warn('PrCheckSelectionWorkflow / selectPrCheckTests failed; falling back to pre-selected regression tests', {
          verificationId: input.verificationId,
          error: error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240),
        });
        tests = input.tests;
        exploreGoals = [];
        plannerSkipped = undefined;
        if (tests.length === 0) {
          return publishFinal(summarize('TERMINAL'));
        }
      }
    } else {
      applyPlanResult(await runPlan());
    }
  }
  const dynamicExplore = (exploreGoals.length > 0 || Boolean(plannerSkipped)) && patched(PRCHECK_DYNAMIC_EXPLORE_PATCH);

  // The differential base side: each subject's Dynamic Test, once, on the base preview (a base preview is required).
  const baseCheck: PrCheckInput | null = differential && input.baseSha && input.basePreviewUrl && resolvedDynamicSubjects
    ? { ...input, headSha: input.baseSha, previewUrl: input.basePreviewUrl, verificationId: baseVerificationId(input.verificationId) }
    : null;
  const baseTests = baseCheck && resolvedDynamicSubjects
    ? tests.filter((t) => t.coverage === 'dynamic' && resolvedDynamicSubjects!.some((s) => s.testId === t.testId && s.revision === t.revision))
    : [];

  // Over the cap: the whole check is refused up front, every Test named, none dropped and none run.
  // Head plus base Runs count: a base Run takes a slot like any other.
  const totalRequested = tests.length + baseTests.length + (dynamicExplore ? exploreGoals.length : 0);
  if (totalRequested > PR_CHECK_MAX_TESTS) {
    const why = baseTests.length > 0
      ? `TOO_MANY_TESTS: ${tests.length} Tests selected plus ${baseTests.length} base Runs for Dynamic differential acceptance; one check runs at most ${PR_CHECK_MAX_TESTS}`
      : `TOO_MANY_TESTS: ${totalRequested} Tests/goals selected; one check runs at most ${PR_CHECK_MAX_TESTS}`;
    for (const test of tests) {
      items.push(emptyItem({ testId: test.testId, revision: test.revision, coverage: test.coverage, childWorkflowId: childWorkflowId(input.verificationId, test.testId, input.attempt) }, {
        reason: why,
        ended: true,
      }));
    }
    if (dynamicExplore) {
      for (const goal of exploreGoals) {
        items.push(emptyItem({ testId: goal.id, revision: target.headSha, coverage: 'dynamic', childWorkflowId: `${input.verificationId}/explore-${goal.id}/${input.attempt}` }, {
          reason: why,
          ended: true,
        }));
      }
    }
    return publishFinal(summarize('TERMINAL'));
  }

  for (const test of tests) {
    const id = childWorkflowId(input.verificationId, test.testId, input.attempt);
    items.push(emptyItem({ testId: test.testId, revision: test.revision, coverage: test.coverage, childWorkflowId: id }, { ended: false }));
  }
  const exploreItems: { goal: PrCheckExploreGoal; item: PrCheckItem }[] = [];
  if (dynamicExplore) {
    for (const goal of exploreGoals) {
      const item = emptyItem({ testId: goal.id, revision: target.headSha, coverage: 'dynamic', childWorkflowId: `${input.verificationId}/explore-${goal.id}/${input.attempt}` }, { ended: false });
      items.push(item);
      exploreItems.push({ goal, item });
    }
  }
  for (const test of baseTests) {
    baseItems.push(emptyItem({ testId: test.testId, revision: test.revision, coverage: 'dynamic', childWorkflowId: childWorkflowId(baseCheck!.verificationId, test.testId, input.attempt) }, { ended: false }));
  }
  await control.publishPrCheck(summarize('STARTED'));

  try {
    await work.run(async () => {
      const started: { item: PrCheckItem; done: Promise<unknown> }[] = [];
      for (const item of items.filter((i) => !exploreItems.some((e) => e.item === i))) {
        const test = tests.find((t) => t.testId === item.testId)!;
        const admitted = await admitRun({ check: input, target, test });
        if (!admitted.admitted) {
          Object.assign(item, { reason: `${admitted.error.code}: ${admitted.error.message}`, ended: true });
          continue;
        }
        item.runId = admitted.runId;
        const { child, refused } = await tryStart(() => startChild<typeof testRunWorkflow>(WORKFLOW_TYPE, {
          workflowId: item.childWorkflowId,
          taskQueue: RUNS_QUEUE,
          args: [admitted.childInput],
          parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
          workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
          priority: { priorityKey: PRIORITY.prGate },
          memo: { testTitle: admitted.childInput.job.testTitle, platform: admitted.childInput.job.platform, verificationId: input.verificationId, runId: admitted.runId },
        }));
        if (!child) {
          Object.assign(item, { reason: refused, ended: true });
          continue;
        }
        // A child that ends in a failure or a cancel still has its Run record: the read below decides.
        started.push({ item, done: child.result().then(() => 'completed' as const, () => 'failed' as const) });
        childEnds.push(started[started.length - 1]!.done);
      }

      // Dynamic `e2e explore` goals: observe the live preview first, then replay any finding in a clean session.
      const exploreStarted: { goal: PrCheckExploreGoal; item: PrCheckItem; done: Promise<DiscoveryExecutionResult | null>; failedError?: string }[] = [];
      for (const { goal, item } of exploreItems) {
        const exploreInput: DiscoveryRunInput = {
          exploreRunId: `${input.verificationId.replace(/_/g, '')}-${goal.id.replace(/_/g, '-')}-${input.attempt}`,
          workspaceId: input.teamId,
          projectId: input.projectId,
          targetUrl: target.previewUrl,
          surface: 'web',
          goal: `${goal.goal}\n\nAcceptance criteria:\n${goal.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`.slice(0, 2000),
          ...(goal.startRoute ? { startRoute: goal.startRoute } : {}),
          mode: goal.mode ?? 'read-only',
          maxSteps: Math.min(Math.max(goal.maxSteps ?? 12, 1), 20),
          timeoutMs: 180_000,
        };
        const { child, refused } = await tryStart(() => startChild<typeof DiscoveryRunWorkflow>(DISCOVERY_RUN_WORKFLOW_TYPE, {
          workflowId: item.childWorkflowId,
          taskQueue: RUNS_QUEUE,
          args: [exploreInput],
          parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
          workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
          priority: { priorityKey: PRIORITY.prGate },
          memo: { goal: goal.goal.slice(0, 120), verificationId: input.verificationId, exploreGoalId: goal.id },
        }));
        if (!child) {
          Object.assign(item, { reason: refused, ended: true });
          continue;
        }
        const entry: { goal: PrCheckExploreGoal; item: PrCheckItem; done: Promise<DiscoveryExecutionResult | null>; failedError?: string } = {
          goal,
          item,
          done: Promise.resolve(null),
        };
        entry.done = child.result().catch((err: unknown) => {
          entry.failedError = err instanceof Error ? err.message : String(err);
          return null;
        });
        exploreStarted.push(entry);
        childEnds.push(entry.done);
      }

      // Each child as it ends, in the order they end: its Run read back, then a PROGRESS publication.
      const pending = new Set(started);
      const totalPlanned = started.length + exploreStarted.length;
      while (pending.size > 0) {
        const next = await Promise.race([...pending].map((s) => s.done.then((ended) => ({ s, ended }))));
        pending.delete(next.s);
        const read = await control.readPrCheckRun({ teamId: input.teamId, runId: next.s.item.runId!, testId: next.s.item.testId, childEnded: next.ended as 'completed' | 'failed' });
        Object.assign(next.s.item, read, { ended: true });
        if (pending.size + exploreStarted.length > 0 && items.filter((i) => i.ended).length < totalPlanned) {
          await control.publishPrCheck(summarize('PROGRESS'));
        }
      }

      const replayedTests = new Set<string>();
      for (const entry of exploreStarted) {
        const result = await entry.done;
        if (!result) {
          Object.assign(entry.item, { status: 'ERROR', reason: entry.failedError ?? 'EXPLORE_FAILED', ended: true });
          continue;
        }
        const found = result.findings.filter((f) => f.kind === 'issue');
        const nextFinding = found.length > 0 && patched(NEXT_FINDING_PATCH);
        // A history recorded before the patch replayed one finding, the one with the highest number.
        const issues = found.sort((a, b) => (nextFinding ? a.severity - b.severity : b.severity - a.severity));
        const candidates = nextFinding ? issues : issues.slice(0, 1);
        if (issues.length === 0) {
          if (result.ended !== 'finished') {
            Object.assign(entry.item, {
              status: 'ERROR',
              verdict: null,
              reason: `EXPLORE_INCOMPLETE (${result.ended}): ${result.summary || 'exploration ended before completing all acceptance criteria'}`,
              assertions: entry.goal.acceptanceCriteria.map((c) => ({ title: c, status: 'NOT_RUN', evaluated: false, judgedFrame: null })),
              ...(result.observedSteps?.length ? { observedSteps: result.observedSteps } : {}),
              ended: true,
            });
          } else {
            Object.assign(entry.item, {
              status: 'PASSED',
              verdict: 'PASS',
              reason: result.summary,
              assertions: entry.goal.acceptanceCriteria.map((c) => ({ title: c, status: 'PASSED', evaluated: true, judgedFrame: null })),
              ...(result.observedSteps?.length ? { observedSteps: result.observedSteps } : {}),
              ended: true,
            });
          }
        } else {
          // Clean-session confirmation: compile observed repro steps into a Test and replay in a fresh `testRunWorkflow`.
          const unconfirmed: ExploreFindingRecord[] = [];
          let reproduced = false;
          let reproInfraError: string | null = null;
          for (const candidate of candidates) {
            const reproTest = await control.confirmExploreFinding({ check: input, target, goal: entry.goal, finding: candidate });
            if (!reproTest) {
              reproInfraError = 'EXPLORE_REPRO_UNAVAILABLE: could not save candidate repro Test';
              unconfirmed.push(candidate);
              continue;
            }
            if (nextFinding && replayedTests.has(reproTest.testId)) {
              // The Test holds another finding's steps, so its Run says nothing about this one.
              reproInfraError = `EXPLORE_REPRO_SHARED: "${candidate.title}" was saved as the Test of another finding, so it was not replayed`;
              unconfirmed.push(candidate);
              continue;
            }
            replayedTests.add(reproTest.testId);
            const reproAdmitted = await admitRun({ check: input, target, test: reproTest });
            if (!reproAdmitted.admitted) {
              reproInfraError = `${reproAdmitted.error.code}: ${reproAdmitted.error.message}`;
              unconfirmed.push(candidate);
              continue;
            }
            const { child: reproChild, refused } = await tryStart(() => startChild<typeof testRunWorkflow>(WORKFLOW_TYPE, {
              workflowId: nextFinding ? findingWorkflowId(input.verificationId, reproTest.testId, input.attempt, candidate.id) : childWorkflowId(input.verificationId, reproTest.testId, input.attempt),
              taskQueue: RUNS_QUEUE,
              args: [reproAdmitted.childInput],
              parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
              workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
              priority: { priorityKey: PRIORITY.prGate },
              memo: { testTitle: reproAdmitted.childInput.job.testTitle, platform: reproAdmitted.childInput.job.platform, verificationId: input.verificationId, runId: reproAdmitted.runId, side: 'explore-repro' },
            }));
            if (!reproChild) {
              reproInfraError = refused;
              unconfirmed.push(candidate);
              continue;
            }
            const reproDone = reproChild.result().then(() => 'completed' as const, () => 'failed' as const);
            childEnds.push(reproDone);
            const read = await control.readPrCheckRun({ teamId: input.teamId, runId: reproAdmitted.runId, testId: reproTest.testId, childEnded: await reproDone });
            if (read.status === 'PASSED' || read.status === 'FLAKY' || read.status === 'MOCKED') {
              unconfirmed.push(candidate);
              continue;
            }
            Object.assign(entry.item, {
              ...read,
              testId: reproTest.testId,
              revision: reproTest.revision,
              runId: reproAdmitted.runId,
              ...(unconfirmed.length > 0 ? { unconfirmedFindings: unconfirmed } : {}),
              ended: true,
            });
            reproduced = true;
            break;
          }
          if (!reproduced) {
            unconfirmed.push(...issues.slice(candidates.length));
            if (reproInfraError) {
              Object.assign(entry.item, {
                status: 'ERROR',
                verdict: null,
                reason: reproInfraError,
                unconfirmedFindings: unconfirmed,
                ...(result.observedSteps?.length ? { observedSteps: result.observedSteps } : {}),
                ended: true,
              });
            } else if (result.ended !== 'finished') {
              Object.assign(entry.item, {
                status: 'ERROR',
                verdict: null,
                reason: `EXPLORE_INCOMPLETE (${result.ended}): candidate findings did not reproduce and exploration did not finish`,
                unconfirmedFindings: unconfirmed,
                ...(result.observedSteps?.length ? { observedSteps: result.observedSteps } : {}),
                ended: true,
              });
            } else {
              const firstTitle = issues[0]!.title;
              Object.assign(entry.item, {
                status: 'PASSED',
                verdict: 'PASS',
                reason:
                  candidates.length === 1
                    ? `Explore candidate finding "${firstTitle}" did not reproduce in a clean session; recorded as advisory warning.`
                    : `None of ${issues.length} explore candidate findings (starting with "${firstTitle}") reproduced in clean sessions; recorded as advisory warnings.`,
                unconfirmedFindings: unconfirmed,
                ...(result.observedSteps?.length ? { observedSteps: result.observedSteps } : {}),
                ended: true,
              });
            }
          }
        }
        if (items.filter((i) => i.ended).length < totalPlanned) {
          await control.publishPrCheck(summarize('PROGRESS'));
        }
      }

      if (differential) {
        // Base children only after every head child has ended. A base Run is uncharged (chargeable: false).
        if (baseCheck) {
          const baseTarget: PrTarget = { ...target, headSha: baseCheck.headSha, previewUrl: baseCheck.previewUrl, resolvedBy: `${target.resolvedBy}:base` };
          const baseStarted: { item: PrCheckItem; done: Promise<'completed' | 'failed'> }[] = [];
          for (const item of baseItems) {
            const test = baseTests.find((t) => t.testId === item.testId)!;
            const admitted = await admitRun({ check: baseCheck, target: baseTarget, test, chargeable: false });
            if (!admitted.admitted) {
              Object.assign(item, { reason: `${admitted.error.code}: ${admitted.error.message}`, ended: true });
              continue;
            }
            item.runId = admitted.runId;
            const { child, refused } = await tryStart(() => startChild<typeof testRunWorkflow>(WORKFLOW_TYPE, {
              workflowId: item.childWorkflowId,
              taskQueue: RUNS_QUEUE,
              args: [admitted.childInput],
              parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
              workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
              priority: { priorityKey: PRIORITY.prGate },
              memo: { testTitle: admitted.childInput.job.testTitle, platform: admitted.childInput.job.platform, verificationId: baseCheck.verificationId, runId: admitted.runId, side: 'base' },
            }));
            if (!child) {
              Object.assign(item, { reason: refused, ended: true });
              continue;
            }
            baseStarted.push({ item, done: child.result().then(() => 'completed' as const, () => 'failed' as const) });
            childEnds.push(baseStarted[baseStarted.length - 1]!.done);
          }
          for (const { item, done } of baseStarted) {
            const read = await control.readPrCheckRun({ teamId: input.teamId, runId: item.runId!, testId: item.testId, childEnded: await done });
            Object.assign(item, read, { ended: true });
          }
        }
        dynamicValidation = validateDynamic({
          verificationId: input.verificationId,
          attempt: input.attempt,
          head: { sha: target.headSha, previewUrl: target.previewUrl },
          base: baseCheck ? { sha: baseCheck.headSha, previewUrl: baseCheck.previewUrl } : null,
          subjects: resolvedDynamicSubjects!,
          headItems: items.filter((i) => i.coverage === 'dynamic'),
          baseItems,
        });
      }
    });
  } catch (error) {
    if (isCancellation(error) && supersededBy && supersession && !CancellationScope.current().consideredCancelled) {
      // Superseded (the parent itself was not cancelled): each child was asked to cancel with the work
      // scope and runs its own finally (releaseUser, sweepDevice); wait for every one to end, then report
      // CANCELLED to this check's own head. The new head's check is another parent and publication.
      const by = supersededBy;
      await Promise.all(childEnds);
      return publishFinal(closeItems('CANCELLED', `SUPERSEDED: head ${by.headSha} replaced head ${target.headSha} before this Test ended`));
    }
    if (isCancellation(error)) {
      // A cancelled check never sticks at in progress: what ended keeps its verdict, the rest is CANCELLED.
      await CancellationScope.nonCancellable(async () => {
        await publishFinal(closeItems('CANCELLED', 'CANCELLED: the check was cancelled before this Test ended'));
      });
    }
    throw error;
  }

  const summary = summarize('TERMINAL');
  // A Dynamic item that fails differential acceptance leaves the plan INCOMPLETE: the check is not green.
  if (dynamicValidation && !dynamicValidation.dynamicValidated && summary.conclusion === 'success') summary.conclusion = 'action_required';
  // Seat 4's seam: fix jobs for FAILED items, each linked on its item; the conclusion is unchanged.
  if (input.verifiedFix !== undefined && patched(VERIFIED_FIX_PATCH)) await requestVerifiedFixes(input, input.verifiedFix, summary);
  await publishFinal(summary);
  if (patched(PRCHECK_INTENT_SYNTHESIS_PATCH)) {
    const synthInput: IntentSynthesisTriggerInput = {
      workspaceId: input.teamId,
      projectId: input.projectId,
      trigger: 'PR_CHECK_COMPLETED',
      sourceRef: {
        verificationId: input.verificationId,
        prNumber: input.prNumber,
        headSha: target.headSha,
        aggregate: summary.aggregate,
        conclusion: summary.conclusion,
      },
    };
    try {
      const activityRes = await control.onPrCheckCompleted(synthInput);
      if (!activityRes?.dispatched) {
        await startChild<typeof IntentScreengraphSynthesisWorkflow>(INTENT_SYNTHESIS_WORKFLOW_TYPE, {
          workflowId: intentSynthesisWorkflowId(input.projectId),
          taskQueue: CONTROL_QUEUE,
          args: [synthInput],
          parentClosePolicy: ParentClosePolicy.ABANDON,
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
        });
      }
    } catch (err) {
      if (isCancellation(err)) throw err;
    }
  }
  return summary;
}

const count = (list: PrCheckItem[]) => list.reduce<Partial<Record<RunStatus, number>>>((acc, item) => ({ ...acc, [item.status]: (acc[item.status] ?? 0) + 1 }), {});

/** The L0 parent, unchanged, for histories recorded before PR_CHECK_CONTRACT_PATCH. */
async function l0PrCheck(input: PrCheckInput): Promise<PrCheckSummary> {
  const target = await control.resolvePrTarget(input);
  const tests = input.tests.slice(0, PR_CHECK_MAX_TESTS);
  const items: PrCheckItem[] = [];
  const started: { item: PrCheckItem; done: Promise<unknown> }[] = [];

  for (const test of tests) {
    const id = childWorkflowId(input.verificationId, test.testId, input.attempt);
    const base = { testId: test.testId, revision: test.revision, coverage: test.coverage, childWorkflowId: id };
    const admitted = await control.admitPrCheckRun({ check: input, target, test });
    if (!admitted.admitted) {
      items.push({ ...base, runId: null, status: 'ERROR', verdict: null, reason: `${admitted.error.code}: ${admitted.error.message}`, assertions: [], replay: { video: null, original: null, sha256: null }, engine: null });
      continue;
    }
    const item: PrCheckItem = { ...base, runId: admitted.runId, status: 'ERROR', verdict: null, reason: null, assertions: [], replay: { video: null, original: null, sha256: null }, engine: null };
    items.push(item);
    const child = await startChild<typeof testRunWorkflow>(WORKFLOW_TYPE, {
      workflowId: id,
      taskQueue: RUNS_QUEUE,
      args: [admitted.childInput],
      parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
      workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
      priority: { priorityKey: PRIORITY.prGate },
      memo: { testTitle: admitted.childInput.job.testTitle, platform: admitted.childInput.job.platform, verificationId: input.verificationId },
    });
    started.push({ item, done: child.result().catch((error: unknown) => error) });
  }

  for (const { item, done } of started) {
    const ended = await done;
    const read = await control.readPrCheckRun({ teamId: input.teamId, runId: item.runId!, testId: item.testId, childEnded: ended === undefined ? 'completed' : 'failed' });
    Object.assign(item, read);
  }

  const aggregate = aggregateStatus(items.map((item) => item.status));
  const summary: PrCheckSummary = {
    workflowId: workflowInfo().workflowId,
    verificationId: input.verificationId,
    attempt: input.attempt,
    repo: target.repo,
    prNumber: target.prNumber,
    headSha: target.headSha,
    previewUrl: target.previewUrl,
    aggregate,
    conclusion: checkConclusion(aggregate),
    counts: count(items),
    byCoverage: { regression: count(items.filter((i) => i.coverage === 'regression')), dynamic: count(items.filter((i) => i.coverage === 'dynamic')) },
    items,
  };
  await control.publishPrCheck(summary);
  return summary;
}
