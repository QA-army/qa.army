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
import { ParentClosePolicy, proxyActivities, startChild, WorkflowIdReusePolicy, workflowInfo } from '@temporalio/workflow';
import type { RunError } from '../runs/lifecycle.ts';
import { aggregateStatus, checkConclusion, type RunStatus } from '../status/run-status.ts';
import type { PrCheckActivities } from './pr-check-activities.ts';
import { PRIORITY, RUNS_QUEUE, type TestRunInput, WORKFLOW_TYPE } from './shared.ts';
import type { testRunWorkflow } from './workflows.ts';

export const PR_CHECK_WORKFLOW_TYPE = 'prCheckWorkflow';

/** The most children one check may start in this release (the sprint's concurrency cap). */
export const PR_CHECK_MAX_TESTS = 10;

export type Coverage = 'regression' | 'dynamic';

/** One selected saved Test, pinned to the revision the plan accepted. */
export interface PrCheckTest {
  testId: string;
  /** The saved Test's revision (its updatedAt in the reference store): a Test changed since is not run. */
  revision: string;
  coverage: Coverage;
}

/** The parent's only argument. Its workflow ID is the verification's (prCheckWorkflowId). */
export interface PrCheckInput {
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
  tests: PrCheckTest[];
}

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
}

export interface PrCheckSummary {
  workflowId: string;
  verificationId: string;
  attempt: number;
  repo: string;
  prNumber: number;
  headSha: string;
  previewUrl: string;
  /** Worst first (FAILED > ERROR > CANCELLED > MOCKED > FLAKY > PASSED); empty is ERROR. */
  aggregate: RunStatus;
  conclusion: 'success' | 'failure' | 'action_required' | 'cancelled';
  counts: Partial<Record<RunStatus, number>>;
  byCoverage: Record<Coverage, Partial<Record<RunStatus, number>>>;
  items: PrCheckItem[];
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

const control = proxyActivities<PrCheckActivities>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: '1 minute',
  retry: { maximumAttempts: 5 },
});

export async function prCheckWorkflow(input: PrCheckInput): Promise<PrCheckSummary> {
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
    // A child that ends in a failure or a cancel still has its Run record: the read below decides.
    started.push({ item, done: child.result().catch((error: unknown) => error) });
  }

  for (const { item, done } of started) {
    const ended = await done;
    const read = await control.readPrCheckRun({ teamId: input.teamId, runId: item.runId!, testId: item.testId, childEnded: ended === undefined ? 'completed' : 'failed' });
    Object.assign(item, read);
  }

  const statuses = items.map((item) => item.status);
  const aggregate = aggregateStatus(statuses);
  const count = (list: PrCheckItem[]) => list.reduce<Partial<Record<RunStatus, number>>>((acc, item) => ({ ...acc, [item.status]: (acc[item.status] ?? 0) + 1 }), {});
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
