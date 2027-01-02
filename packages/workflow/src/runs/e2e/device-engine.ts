// The e2e engine on a device farm: one test (code, or a plain-language plan) on a device the farm
// hands out (devices/farm.ts: BrowserStack's real phones today), against the environment the build
// points at. The engine knows e2e; the farm knows its vendor. Nothing here selects a vendor or holds
// its credentials, and the e2e child gets none (the farm scrubs them). The one vendor word is
// farmFacts's detail line for a phone on the public network (Device Farm's), which says why a pass is MOCKED.
//
// A test with no settings.e2e runs as plain language (../plain-language.ts): its steps go to the
// e2e package's generic test as a plan file, and e2e's agent does the taps.
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { StepResult, TestOutput } from '@qa-army-platform/contracts';
import { packE2eCacheDir, unpackE2eCacheBundle } from '@qa-army/runner/e2e-cache';
import type { DeviceFarm, FarmDevice, FarmSession } from '../../devices/farm.ts';
import type { BuildPin, FetchedBuild } from '../../qa-army/builds.ts';
import { buildContains, type CommitGraph, type Containment, type Outcome, ProvenanceError, type ResolvedCommit, resolveBuildCommit } from '../../qa-army/provenance.ts';
import type { EvidenceFacts } from '../../status/run-status.ts';
import { type Engine, type EngineContext, EngineError, type EngineResult, type RunBuildPin, type RunJob, type WebPlanCapturePolicy } from '../engine.ts';
import { type EvidenceStore, redactLogLine } from '../evidence.ts';
import { startLiveActivityPublisher } from '../live-activity.ts';
import { publishSessionLiveCapability, startDirLiveFrameForwarder } from '../live-frame.ts';
import { isPlainLanguage, PLAIN_LANGUAGE_TEST, plainLanguagePlan, type PlainLanguagePlan, SCREENS_DIR, SETUP_FAILED_FILE, testStepsOfPlan } from '../plain-language.ts';
import { CHECK_APIS, DETERMINISTIC_COMMAND, LAUNCH_ROW_TITLE, LOGIN_ROW_TITLE, RELAUNCH_ROW_TITLE, toOutputSteps, toStepResults } from '../steps.ts';
import { AI_TRACE_FILE, BUG_CANDIDATES_FILE, CONSOLE_NDJSON_FILE, keepAttemptFiles, keepE2eEvidence, NETWORK_NDJSON_FILE, readLiveActivity, STEP_TELEMETRY_FILE, VIDEO_FILE } from './evidence.ts';
import { resolveE2eCommand } from './command.ts';
import { type DoctorExec, modelPreflight, type Preflight } from './doctor.ts';
import { readJudgedFrames, readSettledChecks, type SettledCheck, withJudgedFrames } from './judged.ts';
import { SIGN_IN_ORIGINS_ENV } from '../sign-in-scope.ts';
import { type AttemptRecord, classify, type ParsedStep, parseReport, videoUrlOf } from './report.ts';
import { MAIL_SOCKET_ENV, serveSignupMail, type SignupInbox } from '../signup-mail.ts';
import { emailPatterns, scrubSecrets, scrubText, secretPatterns } from './substeps.ts';
import { readWatches, withWatches } from './watch.ts';
import { DEFAULT_GRACE_MS, LEASING, resolveTest, STALLED_EXIT, type SpawnRunner, spawnRunner } from './suite-engine.ts';
import { withModelTier } from './model-tier.ts';

/** What answered the app for a phone on the public network (Device Farm's): never TEST, which it can't reach. */
export const PUBLIC_NETWORK_BACKEND = "Device Farm's public network, no TEST";

/**
 * A real backend and real data; whether the device is real is the farm's to say. A phone on the public
 * network (Device Farm's) reaches no TEST, so which backend it saw is unknown: a pass is then MOCKED, and
 * its `backend:` detail is what the status reason quotes.
 */
export function farmFacts(device: FarmDevice, modelCalls: number | null = null, network?: FarmSession['network']): EvidenceFacts {
  const mockedDevice = device.kind !== 'real';
  return {
    mocked: { backend: network ? null : false, device: mockedDevice, data: false },
    mockedDetail: [...(mockedDevice ? [`device: ${device.provider} ${device.kind}`] : []), ...(network ? [`backend: ${PUBLIC_NETWORK_BACKEND}`] : [])],
    retries: 0,
    modelCalls,
  };
}

/** The generic test's "<n>-<words>" (or "step-<n>-<words>.png") screenshot after each step (tests/workspace/plain-language.e2e.ts). */
const STEP_SHOT = /^(?:step-)?(\d+)-([a-z0-9-]+?)(?:\.png)?$/i;
/** A login sub-step: the generic test starts each with "Log in"; the password and OTP go into the focused field. */
const LOGIN_PART = /^(Log in\b|locator\("editable (focused|visible)"\)$)/;
export const LOGIN_ROW = LOGIN_ROW_TITLE;

/** The plan step number a "<n>-<words>" step screenshot was taken after. */
const shotNumber = (label: string): number => {
  const match = STEP_SHOT.exec(label);
  return match ? Number.parseInt(match[1]!, 10) : Number.parseInt(label, 10);
};

function slugTokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3),
  );
}

function slugScore(shotSlug: string, title: string): number {
  const shotParts = [...slugTokens(shotSlug)];
  if (shotParts.length === 0) return 0;
  const titleParts = slugTokens(title);
  let hits = 0;
  for (const part of shotParts) {
    if (titleParts.has(part)) hits++;
  }
  return hits;
}

/** Filters out auth-prefix ordinals that `plain-language.e2e.ts` skipped so screenshot ordinals stay aligned. */
export function resolveExecutedPlanSteps(
  plan: Pick<PlainLanguagePlan, 'steps' | 'stepHandoff'>,
): PlainLanguagePlan['steps'] {
  const skipOrdinals = plan.stepHandoff?.authContinuation?.skipPrefixStepOrdinals;
  if (!skipOrdinals || skipOrdinals.length === 0) return plan.steps;
  const skip = new Set(skipOrdinals);
  return plan.steps.filter((_, index) => !skip.has(index + 1));
}

/**
 * The row of a plan step that left no e2e row (plain-language.e2e.ts: a lobby swipe goes through the
 * relay, with no model call): its title is the plan step's, its picture the screenshot taken after it,
 * and it runs from the end of e2e's call before it to the end of that screenshot.
 */
function deterministicRow(shot: ParsedStep, title: string, lastEndMs: number | null): ParsedStep {
  const { api: _api, ...rest } = shot;
  const endMs = Date.parse(shot.startedAt) + shot.durationMs;
  const timed = lastEndMs !== null && Number.isFinite(endMs) && lastEndMs <= endMs;
  return {
    ...rest,
    kind: DETERMINISTIC_COMMAND,
    label: title,
    screenshots: [...shot.screenshots],
    activities: [],
    ...(timed ? { startedAt: new Date(lastEndMs).toISOString(), durationMs: endMs - lastEndMs } : {}),
  };
}

/** A timed-out waitFor followed by the final assert of the same claim (plain-language.e2e.ts settled). */
const isSettleRetry = (previous: ParsedStep, step: ParsedStep): boolean =>
  previous.api === 'agent.waitFor' && previous.status !== 'passed' && step.api === 'agent.assert' && step.label === previous.label;

/**
 * The final assert's row, from the waitFor's start: its own screenshots first (its deciding frame stays
 * its own), then the waitFor's deciding frame and screenshots as extras; the waitFor's substeps first.
 * An explore assert before a judged assert folds the same way (foldExploreAsserts).
 */
function settledRow(waited: ParsedStep, asserted: ParsedStep): ParsedStep {
  const fromMs = Date.parse(waited.startedAt);
  const toMs = Date.parse(asserted.startedAt) + asserted.durationMs;
  const timed = Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs >= fromMs;
  return {
    ...asserted,
    screenshots: [...asserted.screenshots, ...(waited.judgedScreenshot ? [waited.judgedScreenshot] : []), ...waited.screenshots],
    activities: [...(waited.activities ?? []), ...(asserted.activities ?? [])],
    ...(timed ? { startedAt: waited.startedAt, durationMs: toMs - fromMs } : {}),
  };
}

/**
 * A check is one step to whoever reads the run. When its waitFor times out, the generic test's final
 * assert of the same claim decides it (plain-language.e2e.ts settled), and e2e reports both: one
 * Verify, two rows with the same words (a private ticket's steps 11 and 12, refuted 2026-11-14 as a duplicate).
 * The assert's row is the step's, with the waitFor's judgments as its earlier substeps and its frame
 * kept as an extra screenshot. Applied after each row has its judged frame (judged.ts), so neither
 * frame is lost.
 */
export function foldSettleRetries(rows: readonly ParsedStep[]): ParsedStep[] {
  const out: ParsedStep[] = [];
  for (const row of rows) {
    const previous = out.at(-1);
    if (previous && isSettleRetry(previous, row)) out[out.length - 1] = settledRow(previous, row);
    else out.push(row);
  }
  return out;
}

/**
 * A check's rows as one, with the verdict it ended on. The generic test may ask again after a judge did not pass a
 * check (the arbiter, then a second look, which is no e2e step), and e2e reports every judgment as a step. Without
 * this, a check that passed in the end leaves a failed row. Applied after foldSettleRetries.
 */
export function withSettledChecks(rows: readonly ParsedStep[], checks: readonly SettledCheck[], toReportPath: (file: string) => string): ParsedStep[] {
  const out = [...rows];
  for (const c of checks) {
    const of = out.flatMap((row, i) => {
      const at = Date.parse(row.startedAt);
      return row.api && CHECK_APIS.has(row.api) && sameWords(row.label, c.check) && at >= c.fromMs && at <= c.toMs ? [i] : [];
    });
    if (of.length === 0) continue;
    const row = of.map((i) => out[i]!).reduce(settledRow);
    const activities = (row.activities ?? []).filter((a) => a.kind !== 'assertion' || c.verdict !== 'holds' || a.status === 'PASSED');
    out[of[0]!] = {
      ...row,
      status: c.verdict === 'holds' ? 'passed' : row.status,
      error: c.verdict === 'holds' ? null : (c.reason ?? row.error),
      activities,
      ...(c.verdict === 'inconclusive' ? { unsettled: true as const } : {}),
      ...(c.decidedOn
        ? { judgedScreenshot: toReportPath(c.decidedOn.file), screenshots: [...(row.judgedScreenshot ? [row.judgedScreenshot] : []), ...row.screenshots] }
        : {}),
    };
    for (const i of of.slice(1).reverse()) out.splice(i, 1);
  }
  return out;
}

/**
 * An explore check is one step too: the agent's explore assert scrolls to the claim's content, then our
 * judged assert of the same claim decides on the screen it ended on (e2e/mobile/lib/explore.ts), and e2e
 * reports both. The judged assert's row is the step's, verdict and deciding frame, with the explore's
 * substeps before its own. Only a row plainLanguageRows marked as an explore step's explore assert folds,
 * so a plain Verify of the same claim never does. Applied after foldSettleRetries.
 */
export function foldExploreAsserts(rows: readonly ParsedStep[]): ParsedStep[] {
  const out: ParsedStep[] = [];
  for (const row of rows) {
    const previous = out.at(-1);
    if (previous?.exploring && row.api === 'agent.assert' && sameWords(row.label, previous.label)) out[out.length - 1] = settledRow(previous, row);
    else out.push(row);
  }
  return out;
}

/**
 * The same words, in NFC: e2e labels an explore assert with its words in NFC (validateInstruction) and the judged
 * assert with them as given, so a title that isn't in NFC labels the pair two ways. Plan titles stay as given,
 * since the run page and the log checks match rows to the test's steps by them.
 */
const sameWords = (a: string, b: string): boolean => a.normalize('NFC') === b.normalize('NFC');

/** A plan step as plainLanguageRows reads it: an explore Verify leaves two rows (lib/explore.ts). */
type PlannedStep = { type: string; title: string; evidence?: { explore?: boolean } };

/**
 * Marks, among the rows a run of plan steps left, each explore step's explore assert: the first of the next
 * two agent.assert rows in a row with that step's words, one pair per explore step, in plan order
 * (plain-language.e2e.ts: a Watch step ignores explore, and leaves no such pair). Returns how many it marked.
 */
function markExplores(rows: readonly ParsedStep[], steps: readonly PlannedStep[]): number {
  let from = 0;
  let marked = 0;
  for (const planned of steps) {
    if (planned.type !== 'assert' || planned.evidence?.explore !== true) continue;
    const of = (row: ParsedStep | undefined) => row?.api === 'agent.assert' && sameWords(row.label, planned.title);
    for (let j = from; j + 1 < rows.length; j++) {
      if (!of(rows[j]) || !of(rows[j + 1])) continue;
      rows[j]!.exploring = true;
      marked++;
      from = j + 2;
      break;
    }
  }
  return marked;
}

/**
 * A plain-language run's steps as the run page should show them: the screenshot the generic test
 * takes after each step becomes that step's picture instead of a row of its own, and the bare
 * app launch and relaunch rows get their names.
 *
 * With the run's plan (its steps, setup first, as the generic test numbers its screenshots), a plan
 * step that left no row of its own between its screenshot and the one before (a deterministic step:
 * "Swipe up the lobby") gets one, from its screenshot, so steps.json and step-<n>-<k>.png count it as a
 * step, as the run page does. Without the plan, that screenshot folds into the row before, as it did.
 */
export function plainLanguageRows(steps: readonly ParsedStep[], plan: readonly PlannedStep[] = []): ParsedStep[] {
  const rows: ParsedStep[] = [];
  /** The plan step the last step screenshot was taken after, and the rows pushed since. */
  let shot = 0;
  let since = 0;
  let lastEndMs: number | null = null;
  for (const step of steps) {
    const previous = rows.at(-1);
    const before = lastEndMs;
    const endMs = Date.parse(step.startedAt) + step.durationMs;
    if (Number.isFinite(endMs)) lastEndMs = endMs;
    // Live-view/perf sensor page URL checks must never steal a trailing STEP_SHOT from the step before them.
    if (step.kind === 'resource' && step.api === 'browser.url' && !step.label && step.status === 'passed') continue;
    if (step.kind === 'app' && STEP_SHOT.test(step.label) && step.status === 'passed' && previous) {
      const shotMatch = STEP_SHOT.exec(step.label);
      let n = shotNumber(step.label);
      const shotSlug = shotMatch?.[2] ?? '';
      let planned = plan[n - 1];
      // If skipped auth prefix steps shifted step ordinals in a directly-passed plan, align to the matching executed step.
      if (planned && shotSlug && slugScore(shotSlug, planned.title) === 0) {
        let bestIdx = -1;
        let bestScore = 0;
        for (let idx = Math.max(shot, n); idx < plan.length; idx++) {
          const score = slugScore(shotSlug, plan[idx]!.title);
          if (score > bestScore) {
            bestScore = score;
            bestIdx = idx;
          }
        }
        if (bestIdx >= 0 && bestScore > 0) {
          n = bestIdx + 1;
          planned = plan[bestIdx];
        }
      }
      // A screenshot step takes no screenshot after it: its own row is the one row it leaves. An explore
      // step leaves two, its explore assert and its judged assert (marked here, folded by foldExploreAsserts).
      const explores = markExplores(rows.slice(rows.length - since), plan.slice(shot, Math.max(shot, n)));
      const between = plan.slice(shot, Math.max(shot, n - 1)).length;
      const own = since - explores - between;
      shot = n;
      since = 0;
      if (planned && own <= 0 && planned.type !== 'screenshot') {
        rows.push(deterministicRow(step, planned.title, before));
        continue;
      }
      previous.screenshots.push(...step.screenshots);
      continue;
    }
    // A login is one step to whoever reads the run: its walk to each field and the typing fold into one row.
    if (LOGIN_PART.test(step.label)) {
      if (previous?.label === LOGIN_ROW) {
        previous.screenshots.push(...step.screenshots);
        previous.activities = [...(previous.activities ?? []), ...(step.activities ?? [])];
        previous.durationMs += step.durationMs;
        if (step.status !== 'passed' && previous.status === 'passed') Object.assign(previous, { status: step.status, error: step.error });
        if (step.stopped) previous.stopped = true;
        continue;
      }
      rows.push({ ...step, label: LOGIN_ROW, screenshots: [...step.screenshots], activities: [...(step.activities ?? [])] });
      since++;
      continue;
    }
    const own = { ...step, screenshots: [...step.screenshots], activities: [...(step.activities ?? [])] };
    const bare = step.kind === 'app' && !step.label;
    // The launch comes before the plan's first step: it is no plan step's row.
    if (!(bare && rows.length === 0)) since++;
    rows.push(bare ? { ...own, label: rows.length === 0 ? LAUNCH_ROW_TITLE : RELAUNCH_ROW_TITLE } : own);
  }
  // The steps after the last step screenshot: a run that stopped in an explore check took none after it.
  markExplores(rows.slice(rows.length - since), plan.slice(shot));
  return rows;
}

export interface TestUser {
  email: string;
  password: string;
  /** TEST's one-time passcode, asked for after the password. */
  otp?: string;
  /** Where both may be entered besides the Run's own site: the account's sign-in address and its other allowed ones. */
  origins?: readonly string[];
  /** The inbox behind `email`, when the Run made this user for its own sign-up. */
  inbox?: SignupInbox;
}

export interface E2eCacheBundle {
  readonly bundle: string;
  readonly sha256: string;
  readonly testVersion?: number;
}

export interface E2eCachePort {
  load(input: { readonly workspaceId: string; readonly projectId: string; readonly testId: string }): Promise<E2eCacheBundle | null>;
  save(input: {
    readonly workspaceId: string;
    readonly projectId: string;
    readonly testId: string;
    readonly bundle: string;
    readonly sha256: string;
    readonly fileCount: number;
    readonly totalBytes: number;
  }): Promise<void>;
}

/** Local filesystem-backed `.e2e/cache/` bundle store for Rung 0 OSS workers. */
export function createFileE2eCachePort(baseDir: string): E2eCachePort {
  const safe = (value: string) => value.replace(/[^a-zA-Z0-9._-]/g, '_');
  const fileFor = (workspaceId: string, testId: string) => join(baseDir, safe(workspaceId), `${safe(testId)}.json`);
  return {
    async load({ workspaceId, testId }) {
      const path = fileFor(workspaceId, testId);
      const raw = await readFile(path, 'utf8').catch(() => null);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as Partial<E2eCacheBundle>;
        if (typeof parsed.bundle === 'string' && typeof parsed.sha256 === 'string') {
          return { bundle: parsed.bundle, sha256: parsed.sha256 };
        }
      } catch {
        // Ignore corrupted local cache index file.
      }
      return null;
    },
    async save({ workspaceId, testId, bundle, sha256 }) {
      const path = fileFor(workspaceId, testId);
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, JSON.stringify({ bundle, sha256 }), 'utf8');
    },
  };
}

export interface DeviceEngineOptions {
  /** The e2e branch's checkout (e2e/mobile, with npm ci done). */
  e2eRoot: string;
  /** Where the device comes from. */
  farm: DeviceFarm;
  /** The build of the run's app (a FAD app key; unset: the worker's default), cached per version: the pinned one, else the latest. */
  build: (app?: string, pin?: BuildPin) => Promise<FetchedBuild>;
  /**
   * Where a pinned build's commit is looked up (qa-army/provenance.ts). Unset: a pinned run records no
   * commit, and one that names a merge commit is refused, since nothing could check it.
   */
  commits?: CommitGraph;
  /** The credentials behind a leased user ref. */
  user: (ref: string) => TestUser | undefined | Promise<TestUser | undefined>;
  /**
   * Whether a run needs a leased TEST account (default true: no account is TEST_USER_UNAVAILABLE). False for a
   * farm whose phone reaches no TEST (Device Farm's): the run goes on with no account, and e2e gets no QAARMY_USER_*.
   */
  needsUser?: boolean | ((job: RunJob) => boolean);
  evidence: EvidenceStore;
  workDir: string;
  /** What answered the app, for the run page: the environment the build points at. Unset: real TEST, or PUBLIC_NETWORK_BACKEND for a public-network session. */
  backend?: string;
  env?: NodeJS.ProcessEnv;
  spawn?: SpawnRunner;
  graceMs?: number;
  /** No e2e output for this long ends the attempt E2E_STALLED (default 6 min: longer than any one step). */
  stallMs?: number;
  /** The same while a device is being leased: DEVICE_LEASE_TIMEOUT (default 4 min). */
  leaseMs?: number;
  /** How long the model check before the lease (e2e doctor --check-model) may take (default 1 min). */
  preflightMs?: number;
  /** Runs the doctor (default: doctor.ts's execDoctor). */
  doctor?: DoctorExec;
  /** Optional `.e2e/cache/` bundle store (S3-backed in Cloud, local file store in OSS) for 0-LLM deterministic replay. */
  e2eCache?: E2eCachePort;
}

/** What a pinned run records about its build's commit, beside the build itself (input.build). */
export interface BuildProvenanceRecord {
  /** The pin as the run asked for it. */
  pinned: RunBuildPin;
  /**
   * The commit the build was cut from: by its tag (source "tag"), or inferred from its build number
   * (source "inferred-versioncode", with the branch and build time). Null when neither could say (note says why).
   */
  commit: ResolvedCommit | null;
  /** The hotfix check, when the pin names a merge commit and the check could answer. */
  contains?: Omit<Containment, 'commit'>;
  note?: string;
}

/** The refusal for each outcome but `contains`. */
const REFUSAL: Readonly<Record<Exclude<Outcome, 'contains'>, string>> = {
  predates: 'BUILD_PREDATES_MERGE',
  diverged: 'BUILD_MISSING_MERGE',
  uncertain: 'BUILD_PROVENANCE_UNCERTAIN',
  conflict: 'BUILD_PROVENANCE_CONFLICT',
};

const CAPTURE_POLICY_RANK: Readonly<Record<WebPlanCapturePolicy, number>> = {
  STANDARD: 0,
  SANITIZED_FULL_CHROME: 1,
  ENTIRE_ATTEMPT_NO_VIDEO: 2,
};

const LEDGER_FORBIDDEN_KEY_RE =
  /(?:password|passwd|secret|token|cookie|cookies|otp|passcode|authorization|api[_-]?key|session|bearer|private[_-]?key|credential|storage[_-]?state)/i;

function maxCapturePolicy(a: WebPlanCapturePolicy, b: WebPlanCapturePolicy): WebPlanCapturePolicy {
  return CAPTURE_POLICY_RANK[a] >= CAPTURE_POLICY_RANK[b] ? a : b;
}

/**
 * Resolves the strictest video/live-view privacy policy across all segments of a RunJob
 * (preserving `ENTIRE_ATTEMPT_NO_VIDEO` and `SANITIZED_FULL_CHROME` across combined runs).
 */
/** Whether a Run under this capture policy publishes no Live View. Only a Run with no video hides it. */
export function liveViewHiddenFor(capturePolicy: string | undefined): boolean {
  return capturePolicy === 'ENTIRE_ATTEMPT_NO_VIDEO';
}

export function resolveEffectiveCapturePolicy(job: RunJob): WebPlanCapturePolicy {
  let policy: WebPlanCapturePolicy = 'STANDARD';
  for (const explicit of [
    job.capturePolicy,
    job.stepHandoff?.capturePolicy,
    job.stepHandoff?.authContinuation?.capturePolicy,
  ]) {
    if (explicit && explicit in CAPTURE_POLICY_RANK) {
      policy = maxCapturePolicy(policy, explicit);
    }
  }
  const combinedSteps = [
    ...(job.setup ?? []),
    ...(job.steps ?? []),
    ...(job.stepHandoff?.sourceSteps ?? []),
    ...(job.stepHandoff?.authContinuation?.authPrefixSteps ?? []),
  ];
  for (const step of combinedSteps) {
    if ((step as { disabled?: boolean }).disabled) continue;
    const stepType = String(step.type).toLowerCase();
    if (stepType === 'verify_link') {
      policy = maxCapturePolicy(policy, 'ENTIRE_ATTEMPT_NO_VIDEO');
    } else if (stepType === 'signup' || stepType === 'verify_otp') {
      policy = maxCapturePolicy(policy, 'SANITIZED_FULL_CHROME');
    } else if (stepType === 'login' && (job.stepHandoff || job.capturePolicy)) {
      policy = maxCapturePolicy(policy, 'SANITIZED_FULL_CHROME');
    }
  }
  if (job.disposableInbox) {
    policy = maxCapturePolicy(policy, 'SANITIZED_FULL_CHROME');
  }
  return policy;
}

function scrubLedgerObject(value: unknown, patterns: readonly RegExp[]): unknown {
  if (typeof value === 'string') {
    return patterns.length > 0 ? scrubText(value, patterns) : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubLedgerObject(item, patterns));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (LEDGER_FORBIDDEN_KEY_RE.test(k)) continue;
      out[k] = scrubLedgerObject(v, patterns);
    }
    return out;
  }
  return value;
}

/**
 * The hotfix check for a pinned build: the commit it was cut from and, when the pin names one,
 * whether it contains the merge. `error` is set when the run must not go on: the build lacks the
 * merge, the answer is uncertain or conflicting (an inferred one), or nothing could answer at all.
 */
export async function pinProvenance(commits: CommitGraph | undefined, build: FetchedBuild, pin: RunBuildPin): Promise<{ record: BuildProvenanceRecord; error?: EngineError }> {
  const pinned: RunBuildPin = { displayVersion: pin.displayVersion, buildVersion: pin.buildVersion, ...(pin.mergeCommit ? { mergeCommit: pin.mergeCommit } : {}) };
  const failed = (error: unknown) => {
    if (!(error instanceof ProvenanceError)) throw error;
    return { record: { pinned, commit: null, note: error.message }, error: new EngineError(error.code, error.message, { stage: 'setup', retryable: error.retryable }) };
  };
  if (!commits) {
    const note = 'This worker has no GitHub token (QA_ARMY_GITHUB_TOKEN), so the build\'s commit was not looked up';
    return { record: { pinned, commit: null, note }, ...(pin.mergeCommit ? { error: new EngineError('PROVENANCE_UNAVAILABLE', `${note}, and whether it contains ${pin.mergeCommit} can't be checked`, { stage: 'setup' }) } : {}) };
  }
  if (!pin.mergeCommit) {
    try {
      return { record: { pinned, commit: await resolveBuildCommit(commits, build) } };
    } catch (error) {
      // With no merge to check, an unknown commit is a gap in the record, not a reason to stop.
      const { record } = failed(error);
      return { record };
    }
  }
  let answer: Containment;
  try {
    answer = await buildContains(commits, build, pin.mergeCommit);
  } catch (error) {
    return failed(error);
  }
  const { commit, ...contains } = answer;
  const record: BuildProvenanceRecord = { pinned, commit, contains };
  if (answer.outcome === 'contains') return { record };
  return { record, error: new EngineError(REFUSAL[answer.outcome], answer.message, { stage: 'setup' }) };
}

export class E2eDeviceEngine implements Engine {
  readonly name: string;
  readonly #o: DeviceEngineOptions;
  #attempts = 0;

  constructor(options: DeviceEngineOptions) {
    this.#o = options;
    this.name = `e2e-${options.farm.name}`;
  }

  /** The farm's pre-flight: a device can be had now. */
  preflight(): Promise<void> {
    return this.#o.farm.preflight();
  }

  /** Ends whatever the run left open on the farm. Idempotent; sweepDevice calls it too. */
  sweep(runId: string): Promise<void> {
    return this.#o.farm.sweep(runId);
  }

  /**
   * The model check, before a phone is leased: a model or judge that can't answer ends the attempt
   * (execute throws MODEL_PREFLIGHT_FAILED), Grey and retried like any other setup failure (a throttle
   * clears; a wrong model id fails each one). A doctor that broke, its folder included, is logged and the
   * run goes on to the lease. A cancel during it ends the run here. Every farm's run calls the model.
   */
  async #modelPreflight(job: RunJob, context: EngineContext, mobile: string): Promise<Preflight> {
    const startedMs = Date.now();
    // e2e writes only inside its project root, beside the attempts' output.
    const outDir = join(mobile, '.e2e', 'qaarmy', job.runId, 'doctor');
    const preflight: Preflight = await mkdir(outDir, { recursive: true }).then(
      () =>
        modelPreflight({
          mobileDir: mobile,
          // No session env yet: nothing is prepared, and doctor skips the device check for a device provider.
          env: {
            ...withModelTier(this.#o.farm.scrubEnv({ ...process.env, ...this.#o.env }), job.teamId, {
              ...(job.modelTier ? { explicitTier: job.modelTier } : {}),
              ...(job.targetUrl ? { targetUrl: job.targetUrl } : {}),
              ...(job.agentModel ? { agentModel: job.agentModel } : {}),
              ...(job.agentEffort ? { agentEffort: job.agentEffort } : {}),
            }),
            E2E_OUTPUT: outDir,
          },
          signal: context.signal,
          timeoutMs: this.#o.preflightMs ?? 60_000,
          graceMs: this.#o.graceMs ?? DEFAULT_GRACE_MS,
          ...(this.#o.doctor ? { exec: this.#o.doctor } : {}),
        }),
      (error: unknown) => ({ outcome: 'unknown', reason: `the doctor's folder could not be made: ${(error as Error).message}` }),
    );
    const took = `in ${Date.now() - startedMs} ms`;
    if (context.signal.aborted) {
      console.log(`qa-army-platform worker: run ${job.runId} model preflight cancelled ${took}`);
      throw new EngineError('CANCELLED', 'The run was cancelled', { stage: 'execute' });
    }
    console.log(`qa-army-platform worker: run ${job.runId} model preflight ${preflight.outcome} ${took}${preflight.outcome === 'unknown' ? `: ${preflight.reason}` : ''}`);
    if (preflight.outcome === 'unknown') context.onProgress?.(`model preflight skipped: ${preflight.reason}`);
    return preflight;
  }

  async execute(job: RunJob, context: EngineContext): Promise<EngineResult> {
    const { farm } = this.#o;
    // On this worker's clock, as the evidence it keeps is stamped: anything kept from here on is this attempt's.
    const attemptStartedMs = Date.now();
    const binding = job.e2e;
    const plan = isPlainLanguage(job) ? plainLanguagePlan(job) : null;
    if (!binding && !plan) throw new EngineError('E2E_BINDING_MISSING', 'This test has no settings.e2e and no steps, so the e2e engine has nothing to run', { stage: 'dispatch' });
    const flow = binding?.test ?? PLAIN_LANGUAGE_TEST;
    const testFile = resolveTest(this.#o.e2eRoot, flow);
    if (!existsSync(testFile)) throw new EngineError('E2E_TEST_NOT_FOUND', `${flow} is not in the e2e checkout`, { stage: 'dispatch' });
    const user = context.userRef ? await this.#o.user(context.userRef) : undefined;
    const requiresUser = typeof this.#o.needsUser === 'function' ? this.#o.needsUser(job) : this.#o.needsUser !== false;
    if (!user && requiresUser) throw new EngineError('TEST_USER_UNAVAILABLE', 'No test user was leased for this run', { stage: 'setup', retryable: true });
    await farm.preflight();

    const pin = job.build;
    const build = await this.#o.build(job.app, pin ? { displayVersion: pin.displayVersion, buildVersion: pin.buildVersion } : undefined).catch((err: unknown) => {
      if (err instanceof EngineError) throw err;
      throw new EngineError('BUILD_UNAVAILABLE', `The build could not be fetched: ${(err as Error).message}`, { stage: 'setup', retryable: true });
    });
    // A pinned run states the build and commit its verdict is on, and stops here, before a device is
    // taken, when the build lacks the merge it's meant to test.
    const provenance = pin ? await pinProvenance(this.#o.commits, build, pin) : undefined;
    const buildFacts = { app: build.app, displayVersion: build.displayVersion, buildVersion: build.buildVersion, sha256: build.sha256, ...(provenance ? { ...provenance.record, ...(build.releaseNotes ? { releaseNotes: build.releaseNotes } : {}) } : {}) };
    if (provenance?.error) {
      await context.record?.({ input: { build: buildFacts } });
      throw provenance.error;
    }
    const mobile = join(this.#o.e2eRoot, 'e2e/mobile');
    const preflight = await this.#modelPreflight(job, context, mobile);
    if (preflight.outcome === 'model-failed') {
      // The run states the build it would have run on, as a provenance refusal does.
      await context.record?.({ input: { build: buildFacts } });
      throw new EngineError('MODEL_PREFLIGHT_FAILED', `The model check before the lease failed (${preflight.code}): ${preflight.message}`, { stage: 'setup', retryable: true });
    }
    const capturePolicy = resolveEffectiveCapturePolicy(job);
    // Live View shows what the recording keeps: only a Run with no video at all (a sign-in link step) hides it.
    // A sign-in or sign-up step keeps its recording (passwords render masked), so it keeps Live View too.
    const hideLiveView = liveViewHiddenFor(capturePolicy);
    const disableVideo = capturePolicy === 'ENTIRE_ATTEMPT_NO_VIDEO';
    const session = await farm.prepare(job, build);
    if (!hideLiveView) {
      await publishSessionLiveCapability(this.#o.evidence, job, context, session);
    }
    // The phone asked for, until the farm says which one the session ran on (collect): then that one.
    let device: FarmDevice = session.device;
    // A phone on the public network (Device Farm's) reaches no TEST, and the run's words say so.
    const backend = this.#o.backend ?? (session.network === 'public' ? PUBLIC_NETWORK_BACKEND : 'real TEST');
    await context.record?.({
      facts: farmFacts(device, null, session.network),
      input: {
        ...(binding ? { e2e: binding } : { plainLanguage: true }),
        // The project's setup steps the plan ran first: with input.steps, the run's whole plan, so the run page can read each row's type from it.
        ...(plan && job.setup?.length ? { setup: job.setup } : {}),
        ...(capturePolicy !== 'STANDARD' ? { capturePolicy } : {}),
        device: { provider: device.provider, name: device.name, os: device.os, kind: device.kind },
        ...(session.network ? { network: session.network } : {}),
        build: { ...buildFacts, appUrl: session.appRef },
        backend,
      },
    });

    /** The farm's own evidence for an attempt, and its word on the phone, which the run records in place of the asked one. */
    const collect = async (videoUrl: string | null, signal: AbortSignal = context.signal) => {
      if (disableVideo) return;
      const used = await farm.collect(job, { videoUrl, signal, record: context.record });
      if (!used) return;
      device = used;
      await context.record?.({ input: { device: { provider: used.provider, name: used.name, os: used.os, kind: used.kind } } });
    };

    /**
     * The video this attempt kept, by its sha256 (externalRef.recording): video.mp4 is one name for every
     * attempt, so the run page marks a video only when it is the one the attempt that kept the steps kept.
     */
    const noteVideo = async () => {
      if (disableVideo || !context.attempt) return;
      const video = (await this.#o.evidence.list(job.teamId, job.runId)).find((item) => item.name === VIDEO_FILE);
      if (!video?.sha256 || !(Date.parse(video.capturedAt) >= attemptStartedMs)) return;
      await context.record?.({ externalRef: { recording: { attempt: context.attempt, sha256: video.sha256 } } });
    };

    /** The test user's password, OTP, email, disposable inbox, preview bypass secret, and any CDP endpoint: scrubbed from everything that may quote them. */
    const secrets = [user?.password, user?.otp, user?.email, job.disposableInbox?.address, session.env.QAARMY_VERCEL_BYPASS_SECRET, session.env.QAARMY_CDP_ENDPOINT];
    const ledgerPatterns = () => [
      ...secretPatterns(secrets),
      ...emailPatterns(user?.email),
      ...emailPatterns(job.disposableInbox?.address),
    ];
    const scrubField = (value: string): string => {
      const redacted = redactLogLine(value);
      const patterns = ledgerPatterns();
      return patterns.length > 0 ? scrubText(redacted, patterns) : redacted;
    };
    /** An attempt's steps (steps.json) with their screenshots, and e2e's own files: all of keep's evidence but the device session's. */
    const keepSteps = async (outDir: string, record: AttemptRecord, noVerdict: boolean) => {
      // e2e names an attempt's artifacts relative to <output>/results.
      const reportDir = join(outDir, 'results');
      // A plain-language run's rows, each watch's frames on its own row (watch.ts); each check's screenshot
      // is the frame its judge was sent, written beside the report (judged.ts).
      const artifact = (file: string) => relative(reportDir, join(outDir, file));
      const executedSteps = plan ? resolveExecutedPlanSteps(plan) : undefined;
      const testSteps = plan ? testStepsOfPlan(plan, job) : [];
      const planned = plan && executedSteps ? withWatches(plainLanguageRows(record.steps, executedSteps), await readWatches(outDir), artifact) : record.steps;
      const judged = withJudgedFrames(planned, await readJudgedFrames(outDir), artifact);
      const rows = plan ? withSettledChecks(foldExploreAsserts(foldSettleRetries(judged)), (await readSettledChecks(outDir)).map((c) => ({ ...c, reason: c.reason && scrubField(c.reason) })), artifact) : judged;
      return keepE2eEvidence(this.#o.evidence, job, {
        reportDir,
        flow,
        ...(plan && executedSteps ? { plan: executedSteps.map((step) => ({ ...step, testStep: testSteps[plan.steps.indexOf(step)] })) } : {}),
        // The agent may describe a passcode it can see; the test user's secrets never reach the run page,
        // nor its email: the page names the account by its number (qa-army/users.ts). keepE2eEvidence takes them
        // out of the labels itself, once it has matched each row to its step.
        steps: rows.map((step) => ({
          ...step,
          ...(typeof step.error === 'string' ? { error: scrubField(step.error) } : step.error === null ? { error: null } : {}),
          activities: scrubSecrets(step.activities ?? [], secrets),
        })),
        video: disableVideo ? null : record.video,
        videoStartedAt: disableVideo ? null : record.videoStartedAt,
        attemptScreenshots: record.attemptScreenshots,
        attemptLogs: record.attemptLogs,
        reportFile: join(outDir, 'report.json'),
        // The model trace of any test, and the generic test's element-tree reads, scrubbed of the same three values.
        aiTraceFile: join(outDir, AI_TRACE_FILE),
        bugCandidatesFile: join(outDir, BUG_CANDIDATES_FILE),
        stepTelemetryFile: join(outDir, STEP_TELEMETRY_FILE),
        consoleNdjsonFile: join(outDir, CONSOLE_NDJSON_FILE),
        networkNdjsonFile: join(outDir, NETWORK_NDJSON_FILE),
        secrets,
        ...(plan ? { screensDir: join(outDir, SCREENS_DIR) } : {}),
        ...(noVerdict ? { noVerdict } : {}),
        ...(context.attempt ? { attempt: context.attempt } : {}),
      });
    };
    /** The files keepSteps read for a record (absolute paths), so keepAttemptFiles doesn't put them again. */
    const stepFiles = (outDir: string, record: AttemptRecord) =>
      new Set([...record.steps.flatMap((step) => step.screenshots), ...record.attemptScreenshots, ...record.attemptLogs].map((path) => join(outDir, 'results', path)));
    /** An attempt's evidence: its steps with their screenshots, e2e's own files, and the device session's video. */
    const keep = async (outDir: string, record: AttemptRecord, noVerdict = false) => {
      // The replay is converted while the screenshots upload; neither needs the other.
      // Both branches are always awaited to completion/cleanup (via allSettled) before any error propagates.
      const collectAbort = new AbortController();
      const forwardAbort = () => collectAbort.abort(context.signal.reason);
      if (context.signal.aborted) forwardAbort();
      else context.signal.addEventListener('abort', forwardAbort, { once: true });
      try {
        const stepsPromise = keepSteps(outDir, record, noVerdict);
        stepsPromise.catch(() => collectAbort.abort());
        const collectPromise = collect(record.videoUrl, collectAbort.signal);
        const [stepsResult, collectResult] = await Promise.allSettled([stepsPromise, collectPromise]);
        if (stepsResult.status === 'rejected') throw stepsResult.reason;
        if (collectResult.status === 'rejected') throw collectResult.reason;
        await noteVideo();
        return stepsResult.value;
      } finally {
        context.signal.removeEventListener('abort', forwardAbort);
      }
    };
    const e2eCache = this.#o.e2eCache;
    const cacheTestKey = plan ? plan.key : job.testId;
    const ephemeralCacheDir = Boolean(e2eCache && cacheTestKey);
    const cacheDir = cacheTestKey
      ? ephemeralCacheDir
        ? join(this.#o.workDir, 'e2e-cache', job.teamId, cacheTestKey, `${job.runId}-${Date.now()}`)
        : join(this.#o.workDir, 'e2e-cache', job.teamId, cacheTestKey)
      : undefined;
    let loadedCacheSha: string | undefined;
    if (cacheDir) {
      await mkdir(cacheDir, { recursive: true });
      if (e2eCache && cacheTestKey) {
        try {
          const cached = await e2eCache.load({ workspaceId: job.teamId, projectId: job.projectId, testId: cacheTestKey });
          if (cached) {
            await unpackE2eCacheBundle(cached.bundle, cached.sha256, cacheDir);
            loadedCacheSha = cached.sha256;
          }
        } catch (error) {
          console.warn(`qa-army-platform worker: run ${job.runId} .e2e/cache restore skipped: ${String(error).slice(0, 200)}`);
        }
      }
    }

    const recordHandoffLedger = async (ledgerFile: string | undefined) => {
      if (!ledgerFile) return;
      const raw = await readFile(ledgerFile, 'utf8').catch(() => null);
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as { records?: unknown[] };
        if (Array.isArray(parsed.records) && parsed.records.length > 0) {
          const scrubbed = scrubLedgerObject(parsed.records.at(-1), ledgerPatterns());
          await context.record?.({ externalRef: { stepHandoff: scrubbed } });
        }
      } catch {
        // Best-effort ledger forwarding; never fails Run verdict.
      }
    };

    /** One e2e run of the test: its output directory and its classified report. */
    const once = async () => {
      const attempt = `attempt-${++this.#attempts}-${Date.now()}`;
      // e2e writes only inside its project root; the runner's log stays with the worker's work.
      const outDir = join(mobile, '.e2e', 'qaarmy', job.runId, attempt);
      const logDir = join(this.#o.workDir, job.runId, attempt);
      await mkdir(outDir, { recursive: true });
      await mkdir(logDir, { recursive: true });
      const planFile = join(outDir, 'plan.json');
      const ledgerFile = plan?.stepHandoff ? (plan.stepHandoff.ledgerFile ?? join(outDir, 'step-handoff-ledger.json')) : undefined;
      const planForAttempt = plan
        ? {
            ...plan,
            ...(job.projectId ? { projectId: job.projectId } : {}),
            ...(capturePolicy !== 'STANDARD' ? { capturePolicy } : {}),
            ...(plan.stepHandoff
              ? {
                  stepHandoff: {
                    ...plan.stepHandoff,
                    runId: job.runId,
                    attemptNo: context.attempt ?? 1,
                    ledgerFile,
                    ...(capturePolicy !== 'STANDARD' ? { capturePolicy } : {}),
                  },
                }
              : {}),
          }
        : null;
      if (planForAttempt) await writeFile(planFile, JSON.stringify(planForAttempt, null, 2));
      let lastLine = '';
      // Strict replay: a recording that no longer replays fails its step REPLAY_STALE, with no model call, and the cache is never written.
      const e2eArgs = ['run', '--target', session.target, '--workers', '1', '--retries', '0', '--ai-trace', ...(job.strictReplay ? ['--strict-cache'] : []), relative(mobile, testFile)];
      const liveForwarder = hideLiveView
        ? { stop: async () => {} }
        : startDirLiveFrameForwarder({
            outDir,
            evidence: this.#o.evidence,
            teamId: job.teamId,
            runId: job.runId,
            attempt: context.attempt ?? 1,
            expectFrames: job.platform === 'web',
          });
      const activityPublisher = hideLiveView
        ? { stop: async () => {} }
        : startLiveActivityPublisher({
            read: () => readLiveActivity(outDir, secrets),
            evidence: this.#o.evidence,
            teamId: job.teamId,
            runId: job.runId,
          });
      const inbox = user?.inbox;
      const mail = inbox && job.targetUrl
        ? await serveSignupMail(inbox, {
            siteUrl: job.targetUrl,
            onValue: () => secrets.push(...inbox.values.filter((value) => !secrets.includes(value))),
            onWait: () => context.onProgress?.('waiting for the sign-up email'),
          })
        : undefined;
      const resolvedCmd = resolveE2eCommand(
        mobile,
        e2eArgs,
        {
          ...withModelTier(farm.scrubEnv({ ...process.env, ...this.#o.env }), job.teamId, {
            ...(job.modelTier ? { explicitTier: job.modelTier } : {}),
            ...(job.targetUrl ? { targetUrl: job.targetUrl } : {}),
            ...(job.agentModel ? { agentModel: job.agentModel } : {}),
            ...(job.agentEffort ? { agentEffort: job.agentEffort } : {}),
          }),
          // e2e records each attempt, unless the farm's phones record themselves and its session env says 'off', or ENTIRE_ATTEMPT_NO_VIDEO applies.
          QAARMY_VIDEO: disableVideo ? 'off' : 'on',
          ...session.env,
          ...(disableVideo ? { QAARMY_VIDEO: 'off' } : {}),
          ...(hideLiveView ? { QAARMY_LIVE_VIEW: 'off' } : {}),
          QAARMY_CAPTURE_POLICY: capturePolicy,
          E2E_OUTPUT: outDir,
          ...(cacheDir ? { E2E_CACHE_DIR: cacheDir } : {}),
          // The Project is the app under test wherever this Run finds it, so a recording made on one PR
          // preview replays on the next. Recordings are already kept apart by Workspace, Project and Test.
          QAARMY_APP_IDENTITY: `${job.teamId}/${job.projectId}`,
          // The package e2e launches: the build's own, so one target serves every app.
          ...(build.package ? { APP_ID: build.package } : {}),
          ...(planForAttempt ? { QAARMY_PLAN_FILE: planFile } : {}),
          ...(user
            ? {
                QAARMY_USER_EMAIL: user.email,
                QAARMY_USER_PASSWORD: user.password,
                [SIGN_IN_ORIGINS_ENV]: JSON.stringify(user.origins ?? []),
                ...(user.otp ? { QAARMY_USER_OTP: user.otp } : {}),
                ...(mail ? { [MAIL_SOCKET_ENV]: mail.path } : {}),
              }
            : {}),
          E2E_TELEMETRY_DISABLED: '1',
          DO_NOT_TRACK: '1',
        },
        { customSpawner: Boolean(this.#o.spawn) },
      );
      let exit: number;
      try {
        exit = await (this.#o.spawn ?? spawnRunner)(resolvedCmd.cmd, resolvedCmd.args, {
          cwd: mobile,
          env: resolvedCmd.env,
          signal: context.signal,
          logFile: join(logDir, 'runner.log'),
          graceMs: this.#o.graceMs ?? 30_000,
          stallMs: this.#o.stallMs ?? 6 * 60_000,
          leaseMs: this.#o.leaseMs ?? 4 * 60_000,
          onLine: (line) => {
            lastLine = scrubField(line);
            context.onProgress?.(lastLine);
          },
        });
      } finally {
        await Promise.all([liveForwarder.stop().catch(() => {}), activityPublisher.stop(), mail?.close()]);
      }
      if (context.signal.aborted) throw new EngineError('CANCELLED', 'The run was cancelled', { stage: 'execute' });
      // The watchdog interrupted a child that had stopped making progress: the run's failure, retried.
      if (exit === STALLED_EXIT) {
        if (LEASING.test(lastLine)) throw new EngineError('DEVICE_LEASE_TIMEOUT', `${farm.name} gave no device within the lease limit (last: ${lastLine})`, { stage: 'setup', retryable: true });
        throw new EngineError('E2E_STALLED', `e2e made no progress within the stall limit (last: ${lastLine || 'nothing'}; see ${join(logDir, 'runner.log')})`, { stage: 'execute', retryable: true });
      }

      const report = parseReport(await readFile(join(outDir, 'report.json'), 'utf8').catch(() => ''));
      // No report: exit 2 is e2e refusing its configuration, which another attempt won't fix. With one, the
      // report says which exit 2 it was (a strict run's REPLAY_STALE is one): classify reads it.
      if (!report && exit === 2) throw new EngineError('E2E_CONFIG_INVALID', `e2e refused its configuration (exit 2; see ${join(logDir, 'runner.log')})`, { stage: 'setup' });
      if (!report) throw new EngineError('E2E_NO_REPORT', `e2e wrote no report (exit ${exit}; see ${join(logDir, 'runner.log')})`, { stage: 'execute', retryable: true });
      const result = classify(report);
      if (result.kind === 'error') {
        // No verdict, but still a record: the steps that ran (the one that stopped the attempt ERROR),
        // whatever else e2e wrote, and the device session's own evidence. Keeping the steps never changes
        // the error: when they can't be kept, the rest of the record stands, and the worker's log says why.
        const { record } = result;
        let stepsKept: Set<string> | undefined;
        if (record) {
          try {
            await keepSteps(outDir, record, true);
            stepsKept = stepFiles(outDir, record);
          } catch (error) {
            console.warn(`qa-army-platform worker: run ${job.runId} ended ${result.code}, and keeping that attempt's steps and files failed:`, error);
          }
        }
        await keepAttemptFiles(this.#o.evidence, job, outDir, stepsKept, secrets);
        await recordHandoffLedger(ledgerFile);
        await collect(videoUrlOf(report));
        await noteVideo();
        throw new EngineError(result.code, result.message, { stage: 'execute', retryable: result.retryable });
      }
      // A project setup step (region, relaunch, login) failed: the app was never tested, so it's
      // the run's failure, retried like any other, never an app verdict.
      const setupFailed = plan && result.verdict !== 'PASS' ? await readFile(join(outDir, SETUP_FAILED_FILE), 'utf8').catch(() => null) : null;
      if (setupFailed) {
        const { step, title, message } = JSON.parse(setupFailed) as { step: number; title: string; message: string };
        // The setup's own steps, screenshots and video are the record of why the app was never reached:
        // no verdict, so the setup step that stopped it is ERROR.
        await recordHandoffLedger(ledgerFile);
        await keep(outDir, result, true);
        throw new EngineError('TEST_SETUP_FAILED', `Setup step ${step} ("${title.slice(0, 80)}") failed: ${message}`, { stage: 'setup', retryable: true });
      }
      return { outDir, result, ledgerFile };
    };

    try {
      let { outDir, result, ledgerFile } = await once();
      // A failure after a replayed step may be the recording's, not the app's: the screen it
      // was recorded on moved (a CMS lobby's tiles). e2e has already evicted the replay involved, so
      // one fresh live run re-records it; an app failure fails that run too. The run says so. A strict
      // run never writes the cache, so its failure is the verdict.
      let relived = false;
      if (plan && !job.strictReplay && result.verdict === 'FAILED' && result.steps.some((s) => s.cacheMode === 'self-finalized' || s.cacheMode === 'agent-concluded')) {
        if (farm.sweepRunnerProcesses) await farm.sweepRunnerProcesses(job.runId);
        else await farm.sweep(job.runId);
        ({ outDir, result, ledgerFile } = await once());
        relived = true;
      }

      if (e2eCache && cacheDir && cacheTestKey && !job.strictReplay && result.verdict === 'PASS') {
        try {
          const packed = await packE2eCacheDir(cacheDir, { testId: cacheTestKey, skipSecretFiles: true });
          if (packed.fileCount > 0 && packed.sha256 !== loadedCacheSha) {
            await e2eCache.save({
              workspaceId: job.teamId,
              projectId: job.projectId,
              testId: cacheTestKey,
              bundle: packed.bundle,
              sha256: packed.sha256,
              fileCount: packed.fileCount,
              totalBytes: packed.totalBytes,
            });
          }
        } catch (error) {
          console.warn(`qa-army-platform worker: run ${job.runId} .e2e/cache save skipped: ${String(error).slice(0, 200)}`);
        }
      }

      await recordHandoffLedger(ledgerFile);
      const stored = await keep(outDir, result);
      await context.record?.({ facts: farmFacts(device, result.modelCalls, session.network) });
      const stepResults: StepResult[] = toStepResults(stored, result.failure);
      for (const step of stepResults) await context.onStepResult(step);
      const where = `on ${backend} (${device.provider} ${device.name}, ${device.os}, ${build.app} ${build.displayVersion})`;
      const output: TestOutput = {
        // The generic test's own title says nothing; the run is the test's or the command's.
        featureName: plan ? job.testTitle : result.title,
        result: result.verdict,
        description: `${result.verdict === 'PASS' ? `Passed ${where}` : `${result.failure ?? result.verdict} ${where}`}${relived ? ', run again live after a replayed step no longer matched the screen' : ''}`,
        screenshots: [],
        issues: [],
        steps: toOutputSteps(stored, result.failure),
      };
      return { output, stepResults };
    } finally {
      if (ephemeralCacheDir && cacheDir) {
        await rm(cacheDir, { recursive: true, force: true }).catch(() => {});
      }
      await this.#o.evidence.clearLiveView?.(job.teamId, job.runId).catch(() => {});
      // A session a crash left open would keep billing one of the farm's devices.
      await farm.sweep(job.runId);
    }
  }
}
