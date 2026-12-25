// The one status table, rules version 2026-12. A run's status is computed
// here and only here, from its lifecycle and the facts its engine recorded; no model's judgement
// sets it.
// - PASSED: a pass with nothing mocked (backend, device and data all known to be real).
// - FLAKY: the test failed, then passed when the workflow reran it once with nothing changed. Only
//   that rerun (facts.confirmation) makes a run FLAKY: never a mock, an infrastructure attempt or a
//   step QA.army's own fallback runner had to finish.
// - MOCKED: a pass with anything mocked, or any mocked fact unknown.
// - FAILED: the test failed, and failed again on the rerun. A test that is not safe to repeat is not
//   rerun and stays FAILED, with the reason in facts.confirmation. A mock never softens it.
// - ERROR: QA.army has no verdict to give. BLOCKED, could not run, could not be evaluated, or failed
//   once and the rerun reached no verdict.
// - CANCELLED; and READY, QUEUED, PROVISIONING, RUNNING before a run ends.
// An emulator is a mocked device and Kape a mocked backend. Model and vision steps do not change
// the status: facts.modelCalls records them, and facts.retries the steps a fallback runner finished.
//
// A run's facts, status and STATUS_RULES are stamped on it once, when it ends, and never
// recomputed. A newer rules version may re-score stored facts, for comparison only.
// 2026-10 called a pass FLAKY when a fallback runner finished a step; 2026-12 does not.
//
// It has no runtime imports at all, so anything (a CI gate, a report job) can load it with plain
// Node and no install.
import type { RunResponse } from '@qa-army-platform/contracts';

export const STATUS_RULES = '2026-12';

export type RunStatus = 'READY' | 'QUEUED' | 'PROVISIONING' | 'RUNNING' | 'PASSED' | 'FLAKY' | 'MOCKED' | 'FAILED' | 'ERROR' | 'CANCELLED';
export type Verdict = 'PASS' | 'FAILED' | 'BLOCKED';
/** Where a run is: `none` is a test with no run, the rest are tester.army's run statuses plus provisioning. */
export type Lifecycle = 'none' | 'queued' | 'provisioning' | 'running' | 'completed' | 'failed' | 'cancelled';

/** true: mocked; false: known to be real; null: unknown, which counts as mocked. */
export interface MockedFacts {
  backend: boolean | null;
  device: boolean | null;
  data: boolean | null;
}

/** What an engine knows about its evidence, before there is a verdict. */
export interface EvidenceFacts {
  mocked: MockedFacts;
  /** In plain words, e.g. "backend: Kape regression/p0-base", "device: emulator". */
  mockedDetail: string[];
  /** Steps a fallback runner finished inside one execution. null: unknown. Never makes a run FLAKY. */
  retries: number | null;
  /** Model or vision calls the run made. Recorded, never part of the status. */
  modelCalls: number | null;
}

/**
 * How the one rerun of a failed test ended. PASS: it passed. FAILED: it failed again. NO_VERDICT:
 * QA.army could not finish it. NOT_RUN: the test was not rerun, and `detail` says why.
 */
export type RerunResult = 'PASS' | 'FAILED' | 'NO_VERDICT' | 'NOT_RUN';

/** What followed a first FAILED verdict. Recorded by the workflow, never by an engine. */
export interface Confirmation {
  first: 'FAILED';
  rerun: RerunResult;
  /** What failed first, in the run's own words. */
  reason: string;
  /** Why there was no rerun, or why it reached no verdict. */
  detail?: string;
}

export interface RunFacts extends EvidenceFacts {
  /** null: no verdict (could not run, cancelled, still running). */
  verdict: Verdict | null;
  /** Set only on a run whose first execution FAILED. */
  confirmation?: Confirmation;
}

/** What a run carries once it ends. Written once and never recomputed. */
export interface StatusStamp {
  facts: RunFacts;
  status: RunStatus;
  statusRules: string;
}

export const STATUSES: readonly RunStatus[] = Object.freeze([
  'READY',
  'QUEUED',
  'PROVISIONING',
  'RUNNING',
  'PASSED',
  'FLAKY',
  'MOCKED',
  'FAILED',
  'ERROR',
  'CANCELLED',
]);

export const STATUS_LABEL: Readonly<Record<RunStatus, string>> = Object.freeze({
  READY: 'Ready',
  QUEUED: 'Queued',
  PROVISIONING: 'Provisioning',
  RUNNING: 'Running',
  PASSED: 'Passed',
  FLAKY: 'Flaky',
  MOCKED: 'Mocked',
  FAILED: 'Failed',
  ERROR: 'Error',
  CANCELLED: 'Cancelled',
});

/** Nothing known: every mocked fact unknown, so a pass on it is MOCKED. */
export const UNKNOWN_EVIDENCE: Readonly<EvidenceFacts> = Object.freeze({
  mocked: Object.freeze({ backend: null, device: null, data: null }),
  mockedDetail: Object.freeze([]) as unknown as string[],
  retries: null,
  modelCalls: null,
});

const VERDICTS: readonly unknown[] = ['PASS', 'FAILED', 'BLOCKED'];
const MOCKED_PARTS = ['backend', 'device', 'data'] as const;

const knownCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const flag = (value: unknown): boolean | null => (value === true || value === false ? value : null);

/** Reads evidence facts from stored data. Anything that isn't exactly the shape is unknown. */
export function asEvidenceFacts(value: unknown): EvidenceFacts | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { mocked, mockedDetail, retries, modelCalls } = value as Record<string, unknown>;
  if (typeof mocked !== 'object' || mocked === null) return undefined;
  const parts = mocked as Record<string, unknown>;
  if (!MOCKED_PARTS.every((part) => parts[part] === true || parts[part] === false || parts[part] === null)) return undefined;
  if (!Array.isArray(mockedDetail) || !mockedDetail.every((line) => typeof line === 'string')) return undefined;
  if ((retries !== null && !knownCount(retries)) || (modelCalls !== null && !knownCount(modelCalls))) return undefined;
  return {
    mocked: { backend: flag(parts.backend), device: flag(parts.device), data: flag(parts.data) },
    mockedDetail: [...mockedDetail],
    retries,
    modelCalls,
  };
}

const RERUN_RESULTS: readonly unknown[] = ['PASS', 'FAILED', 'NO_VERDICT', 'NOT_RUN'];

/** Reads a stored confirmation. Anything that isn't exactly the shape is undefined. */
export function asConfirmation(value: unknown): Confirmation | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { first, rerun, reason, detail } = value as Record<string, unknown>;
  if (first !== 'FAILED' || !RERUN_RESULTS.includes(rerun) || typeof reason !== 'string') return undefined;
  if (detail !== undefined && typeof detail !== 'string') return undefined;
  return { first, rerun: rerun as RerunResult, reason, ...(detail === undefined ? {} : { detail }) };
}

/** Reads a stored stamp, or undefined when it is missing or malformed. */
export function asStatusStamp(value: unknown): StatusStamp | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { facts, status, statusRules } = value as Record<string, unknown>;
  const evidence = asEvidenceFacts(facts);
  const verdict = (facts as { verdict?: unknown } | null)?.verdict;
  if (!evidence || !(verdict === null || VERDICTS.includes(verdict))) return undefined;
  if (!STATUSES.includes(status as RunStatus) || typeof statusRules !== 'string') return undefined;
  const stored = (facts as { confirmation?: unknown }).confirmation;
  const confirmation = asConfirmation(stored);
  if (stored !== undefined && !confirmation) return undefined;
  return {
    facts: { verdict: verdict as Verdict | null, ...evidence, ...(confirmation ? { confirmation } : {}) },
    status: status as RunStatus,
    statusRules,
  };
}

/**
 * The status for a lifecycle and facts. Fails closed: an unknown verdict is ERROR, an unknown
 * mocked fact is MOCKED, unknown retries are ERROR, and a pass after a failure is FLAKY only when
 * the recorded rerun is what passed. So only a fully known clean pass is PASSED.
 */
export function statusOf(
  lifecycle: Lifecycle,
  facts?: Partial<Pick<RunFacts, 'verdict' | 'mocked' | 'retries' | 'confirmation'>> | null,
): RunStatus {
  switch (lifecycle) {
    case 'none':
      return 'READY';
    case 'queued':
      return 'QUEUED';
    case 'provisioning':
      return 'PROVISIONING';
    case 'running':
      return 'RUNNING';
    case 'cancelled':
      return 'CANCELLED';
    case 'completed': {
      const verdict = facts?.verdict;
      if (verdict === 'FAILED') return 'FAILED';
      if (verdict !== 'PASS') return 'ERROR'; // BLOCKED, no verdict, or one this table doesn't know
      if (facts?.confirmation) return facts.confirmation.rerun === 'PASS' ? 'FLAKY' : 'ERROR';
      const mocked = (facts?.mocked ?? {}) as Partial<Record<(typeof MOCKED_PARTS)[number], unknown>>;
      if (MOCKED_PARTS.some((part) => mocked[part] !== false)) return 'MOCKED';
      return knownCount(facts?.retries) ? 'PASSED' : 'ERROR';
    }
    default:
      return 'ERROR'; // failed (could not run), or a lifecycle this table doesn't know
  }
}

/** A tester.army run status as a lifecycle. */
export function lifecycleOf(status: RunResponse['status']): Lifecycle {
  switch (status) {
    case 'queued':
    case 'running':
    case 'completed':
    case 'failed':
    case 'cancelled':
      return status;
    default:
      return 'failed';
  }
}

/** The verdict a completed run's output carries, or null. */
export function verdictOf(run: Pick<RunResponse, 'status' | 'output'>): Verdict | null {
  if (run.status !== 'completed') return null;
  const result = run.output && 'result' in run.output ? run.output.result : undefined;
  return VERDICTS.includes(result) ? (result as Verdict) : null;
}

/** The stamp for a run that has just ended, from its lifecycle, its output and its engine's facts. */
export function stampRun(
  run: Pick<RunResponse, 'status' | 'output'>,
  evidence?: EvidenceFacts | null,
  confirmation?: Confirmation | null,
): StatusStamp {
  const facts: RunFacts = {
    verdict: verdictOf(run),
    ...structuredClone(asEvidenceFacts(evidence) ?? UNKNOWN_EVIDENCE),
    ...(confirmation ? { confirmation: { ...confirmation } } : {}),
  };
  return { facts, status: statusOf(lifecycleOf(run.status), facts), statusRules: STATUS_RULES };
}

/** A run's status: its stamp once it has ended, else where it is in its lifecycle. */
export function statusOfRun(run: Pick<RunResponse, 'status' | 'output'> & { statusStamp?: unknown }): RunStatus {
  return asStatusStamp(run.statusStamp)?.status ?? stampRun(run).status;
}

const RANK: Readonly<Partial<Record<RunStatus, number>>> = { PASSED: 0, FLAKY: 1, MOCKED: 2, CANCELLED: 3, ERROR: 4, FAILED: 5 };

/**
 * The status of a check or batch, worst first: FAILED > ERROR > CANCELLED > MOCKED > FLAKY >
 * PASSED. An empty list is ERROR (no product tests ran). A lifecycle status, or anything this
 * table doesn't know, counts as ERROR: a finished aggregate never shows one.
 */
export function aggregateStatus(statuses: Iterable<RunStatus>): RunStatus {
  let worst: RunStatus | null = null;
  for (const status of statuses) {
    const known: RunStatus = RANK[status] === undefined ? 'ERROR' : status;
    if (worst === null || RANK[known]! > RANK[worst]!) worst = known;
  }
  return worst ?? 'ERROR';
}

/** Only PASSED passes a release gate. */
export function passesReleaseGate(status: RunStatus): boolean {
  return status === 'PASSED';
}

// ---- Words ----

const PART_NAME: Readonly<Record<(typeof MOCKED_PARTS)[number], string>> = { backend: 'backend', device: 'device', data: 'data' };

/** "device: emulator" → "an emulator"; anything with a capital or a space stays as written. */
function detailWords(facts: EvidenceFacts, part: (typeof MOCKED_PARTS)[number]): string | null {
  const line = facts.mockedDetail.find((d) => d.startsWith(`${part}:`));
  const detail = line?.slice(part.length + 1).trim();
  if (!detail) return null;
  return /^[a-z]+$/.test(detail) ? `${/^[aeiou]/.test(detail) ? 'an' : 'a'} ${detail}` : detail;
}

function list(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** A sentence, ending in one full stop, from text that may or may not end in one. */
function sentence(text: string): string {
  return `${text.trim().replace(/[.\s]+$/, '')}.`;
}

/**
 * Why a run has its status, in one plain sentence (two for FAILED and ERROR, when there is a
 * message to quote). `message` is the failure, block or error text when there is one.
 */
export function statusReason(status: RunStatus, facts: RunFacts, message?: string | null): string {
  const said = message?.split('\n', 1)[0]?.trim();
  switch (status) {
    case 'PASSED':
      return facts.retries
        ? `Passed with nothing mocked. QA.army's fallback runner finished ${facts.retries} ${facts.retries === 1 ? 'step' : 'steps'}.`
        : 'Passed with nothing mocked.';
    case 'FLAKY':
      // Only a stamp from rules 2026-10 has no confirmation: there, FLAKY meant a fallback runner.
      return facts.confirmation
        ? `Failed once, then passed when rerun with nothing changed. First failure: ${sentence(facts.confirmation.reason)}`
        : 'Passed, but a step needed a fallback runner or its retries are not recorded (status rules 2026-10).';
    case 'MOCKED': {
      const mocked = MOCKED_PARTS.filter((part) => facts.mocked[part] === true).map((part) => {
        const detail = detailWords(facts, part);
        return `the ${PART_NAME[part]}${detail ? ` (${detail})` : ''}`;
      });
      if (mocked.length > 0) return `Passed, but ${list(mocked)} ${mocked.length === 1 ? 'was' : 'were'} mocked.`;
      // An unknown part whose detail says why (a phone on Device Farm's public network: "backend: ...") is quoted.
      const unknown = MOCKED_PARTS.filter((part) => facts.mocked[part] === null);
      const said = unknown.flatMap((part) => {
        const detail = detailWords(facts, part);
        return detail ? [`the ${PART_NAME[part]} is unknown (${detail})`] : [];
      });
      const unsaid = unknown.filter((part) => !detailWords(facts, part)).map((part) => `the ${PART_NAME[part]}`);
      const notRecorded = unsaid.length > 0 ? [`whether ${list(unsaid)} ${unsaid.length === 1 ? 'was' : 'were'} mocked is not recorded`] : [];
      return `Passed, but ${[...said, ...notRecorded].join(', and ')}, so it counts as mocked.`;
    }
    case 'FAILED': {
      const failed = said ? `Failed: ${sentence(said)}` : 'Failed.';
      if (facts.confirmation?.rerun === 'FAILED') return `${failed} It failed again on the rerun.`;
      if (facts.confirmation?.rerun === 'NOT_RUN') return `${failed} Not rerun: ${sentence(facts.confirmation.detail ?? 'no reason recorded')}`;
      return failed;
    }
    case 'ERROR':
      if (facts.verdict === 'BLOCKED') return said ? `Blocked, so there is no verdict: ${sentence(said)}` : 'Blocked, so there is no verdict.';
      return said ? `No verdict: ${sentence(said)}` : 'No verdict: the run could not run or could not be evaluated.';
    case 'CANCELLED':
      return 'Cancelled before it reached a verdict.';
    case 'QUEUED':
      return 'Queued: waiting for the engine.';
    case 'PROVISIONING':
      return 'Getting the device, app and mocks ready.';
    case 'RUNNING':
      return 'Running: no verdict yet.';
    default:
      return 'There is no run yet.';
  }
}

// ---- Gates ----

/** How MOCKED, FLAKY and ERROR map onto GitHub. PASSED, FAILED and CANCELLED are fixed. */
export interface GatePolicy {
  mocked: 'success' | 'failure';
  flaky: 'success' | 'failure';
  error: 'failure' | 'action_required';
}

export const DEFAULT_GATE_POLICY: Readonly<GatePolicy> = Object.freeze({ mocked: 'success', flaky: 'success', error: 'failure' });

export interface GatePolicyInput {
  mocked?: string | null;
  flaky?: string | null;
  error?: string | null;
  /** Only ever failure; accepted so a setting that tries to soften FAILED fails closed. */
  failed?: string | null;
}

/**
 * A PR gate's policy: what a Mocked, Flaky or Error run concludes as (and a FAILED setting, which
 * must be failure). Unset or empty means the default; any other value throws, so a typo fails
 * closed instead of letting ERROR or FAILED pass.
 */
export function parseGatePolicy(input: GatePolicyInput = {}): GatePolicy {
  const pick = (value: string | null | undefined, fallback: string) => value?.trim() || fallback;
  const mocked = pick(input.mocked, DEFAULT_GATE_POLICY.mocked);
  const flaky = pick(input.flaky, DEFAULT_GATE_POLICY.flaky);
  const error = pick(input.error, DEFAULT_GATE_POLICY.error);
  const failed = pick(input.failed, 'failure');
  if (mocked !== 'success' && mocked !== 'failure') throw new Error(`The Mocked conclusion must be success or failure, not "${mocked}"`);
  if (flaky !== 'success' && flaky !== 'failure') throw new Error(`The Flaky conclusion must be success or failure, not "${flaky}"`);
  if (error !== 'failure' && error !== 'action_required') {
    throw new Error(`The Error conclusion must be failure or action_required, not "${error}": Error never passes a gate`);
  }
  if (failed !== 'failure') throw new Error(`The Failed conclusion is always failure, not "${failed}": a mock never softens a failure`);
  return { mocked, flaky, error };
}

/** The check run conclusion. Values outside the policy's types, and lifecycle statuses, fall back to failure. */
export function checkConclusion(
  status: RunStatus,
  policy: GatePolicy = DEFAULT_GATE_POLICY,
): 'success' | 'failure' | 'action_required' | 'cancelled' {
  switch (status) {
    case 'PASSED':
      return 'success';
    case 'MOCKED':
      return policy.mocked === 'success' ? 'success' : 'failure';
    case 'FLAKY':
      return policy.flaky === 'success' ? 'success' : 'failure';
    case 'ERROR':
      return policy.error === 'action_required' ? 'action_required' : 'failure';
    case 'CANCELLED':
      return 'cancelled';
    default:
      return 'failure'; // FAILED, and anything without a verdict
  }
}

/** The commit status state, for when checks can't be used. ERROR and CANCELLED are `error`, never success. */
export function commitStatusState(status: RunStatus, policy: GatePolicy = DEFAULT_GATE_POLICY): 'success' | 'failure' | 'error' {
  switch (status) {
    case 'PASSED':
      return 'success';
    case 'MOCKED':
      return policy.mocked === 'success' ? 'success' : 'failure';
    case 'FLAKY':
      return policy.flaky === 'success' ? 'success' : 'failure';
    case 'FAILED':
      return 'failure';
    default:
      return 'error'; // ERROR, CANCELLED, and anything without a verdict
  }
}
