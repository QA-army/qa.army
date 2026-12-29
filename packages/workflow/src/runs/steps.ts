// What every engine's run leaves for the run page, in one shape: its steps (steps.json), and
// its device log as run-page console records (console.json). Engines write these through the
// EvidenceStore; the run page reads them back. Nothing here knows which engine ran.
import type { JudgedFrom, StepResult, SubstepRecord, SubstepSource, TestOutput } from '@qa-army-platform/contracts';
import { isEvidenceName } from './evidence.ts';

export type StepType = 'ACT' | 'ASSERT' | 'SCREENSHOT';
export type StepStatus = 'PASSED' | 'FAILED' | 'SKIPPED' | 'ERROR';
export type ActivityType = 'CLICK' | 'TYPE' | 'WAIT' | 'SCROLL' | 'NAVIGATE' | 'CAPTURE_SCREENSHOT' | 'ASSERT';
/**
 * One thing a step did: an action, or an assertion, with what e2e recorded on it (contracts SubstepRecord).
 * Its durationMs stays 0 when tookMs is set, so the page shows the row at its start.
 */
export interface StepActivity extends Omit<SubstepRecord, 'source'> {
  kind: 'action' | 'assertion';
  type: ActivityType;
  /** The engine's own name for it, e.g. tap or toBeVisible. */
  command: string;
  summary: string;
  source?: SubstepSource;
  tag?: string;
  /** Assertions only: what had to hold. */
  expectation?: string;
  /** Assertions only: concise summary of what the check actually observed. */
  actualSummary?: string;
  /** Why, in the agent's own words: what it saw and decided; a check's account of what it saw. */
  reason?: string;
  /** Assertions only: what the check judged from. Absent from a report that doesn't say. */
  judgedFrom?: JudgedFrom;
  status: StepStatus;
  /** Epoch milliseconds. */
  startedAtMs: number | null;
  durationMs: number | null;
}

export interface Step {
  /** 1-based, in the order the run took its steps. */
  position: number;
  type: StepType;
  command: string;
  title: string;
  summary: string;
  status: StepStatus;
  /** Epoch milliseconds. */
  startedAtMs: number | null;
  durationMs: number | null;
  activities: StepActivity[];
  /** The step's screenshot, as an evidence name. */
  screenshot: string | null;
  /** The screenshot taken as the step failed, as an evidence name. */
  failureScreenshot: string | null;
}

export type TestOutputStep = NonNullable<TestOutput['steps']>[number];

/** A step as stored in steps.json: the step and the evidence names it has. */
export interface StoredStep extends Step {
  evidence: string[];
  /**
   * The Test's own step this row is the result of: its 0-based index in the Test's steps, disabled ones counted.
   * A row's title is redacted, so it can't be matched to its step by title. Unset on a row that is no Test step's
   * (the launch, a Project setup step), and in steps kept before it was.
   */
  testStep?: number;
}

/**
 * Where a video's start time came from. 'e2e-report': the video artifact's startedAt in e2e's
 * report.json, on the same clock as the steps' startedAt. Matching step screenshots to frames
 * (the frame-exact north star) would add 'frame-match'.
 */
export type RecordingClockSource = 'e2e-report';
const RECORDING_CLOCK_SOURCES: readonly RecordingClockSource[] = ['e2e-report'];

/** The run's video against the steps' clock: its first frame, in epoch milliseconds. */
export interface RecordingClock {
  startedAtMs: number;
  source: RecordingClockSource;
}

export interface StoredSteps {
  version: 1;
  /** The test that ran, as its engine names it (e2e: its file under e2e/mobile). */
  flow: string;
  steps: StoredStep[];
  /** When the run's video started, when its engine reported it. */
  recording?: RecordingClock;
  /** screens.json, when this attempt kept the generic test's screen reads (Screengraph v0). */
  screens?: string;
  /** The attempt that kept these steps, over the run (EngineContext.attempt). Unset in steps kept before it was. */
  attempt?: number;
  /** The attempt that kept these steps gave the run's verdict. Unset on an attempt with no verdict, and in steps kept before it was. */
  verdict?: true;
}

/** A RecordingClock as stored, or undefined for anything else: the run page then has no markers. */
export function recordingClockOf(value: unknown): RecordingClock | undefined {
  const clock = value as Partial<RecordingClock> | null;
  if (typeof clock !== 'object' || clock === null) return undefined;
  if (typeof clock.startedAtMs !== 'number' || !Number.isFinite(clock.startedAtMs)) return undefined;
  if (!RECORDING_CLOCK_SOURCES.includes(clock.source as RecordingClockSource)) return undefined;
  return { startedAtMs: clock.startedAtMs, source: clock.source as RecordingClockSource };
}

/** A run-page BrowserDebuggerRecord built from one logcat line. */
export interface ConsoleRecord {
  sequence: number;
  observedAt: string;
  monotonicMs: number;
  kind: 'console';
  pageId: 'logcat';
  payload: { level: 'error' | 'warning' | 'info' | 'debug' | 'log'; text: string; source: string };
}

export const STEPS_FILE = 'steps.json';
export const CONSOLE_FILE = 'console.json';
export const MAX_CONSOLE_RECORDS = 2_000;
const MAX_LOG_TEXT = 4_000;
const QUARTER_HOUR_MS = 15 * 60_000;
/** Logcat's threadtime format: MM-DD HH:MM:SS.mmm  PID  TID L Tag: message. */
const THREADTIME = /^(\d\d)-(\d\d)\s+(\d\d):(\d\d):(\d\d)\.(\d{3})\s+\d+\s+\d+\s+([VDIWEFAS])\s+(.*?)\s*: ?(.*)$/;
/** Logcat's time format, as BrowserStack keeps a session's device log: MM-DD HH:MM:SS.mmm L/Tag( PID): message. */
const TIME = /^(\d\d)-(\d\d)\s+(\d\d):(\d\d):(\d\d)\.(\d{3})\s+([VDIWEFAS])\/(.*?)\(\s*[\d:\s]*\): ?(.*)$/;
/** A logcat line in either format, its groups in the same order: month, day, hours, minutes, seconds, ms, level, tag, message. */
const logcatLine = (line: string): RegExpExecArray | null => THREADTIME.exec(line) ?? TIME.exec(line);
const LEVEL: Readonly<Record<string, ConsoleRecord['payload']['level']>> = {
  V: 'debug',
  D: 'debug',
  I: 'info',
  W: 'warning',
  E: 'error',
  F: 'error',
  A: 'error',
  S: 'log',
};

/**
 * Console records from redacted logcat lines, the last 2,000. Logcat has no year or time zone,
 * so the clock is anchored on the run's first step (anchorMs): the device's offset is the
 * gap between that and the log's first line, to the nearest quarter hour, unless the caller knows
 * it (offsetMs: BrowserStack's phones keep UTC, and their log starts long before the run). monotonicMs
 * counts from the anchor, as the run page's elapsedMs does. Without an anchor, times are read as UTC.
 */
export function logcatRecords(
  lines: readonly string[],
  options: { anchorMs: number | null; offsetMs?: number; firstLine?: string | null; now?: () => Date; limit?: number } = { anchorMs: null },
): ConsoleRecord[] {
  const limit = options.limit ?? MAX_CONSOLE_RECORDS;
  const anchor = options.anchorMs;
  const year = new Date(anchor ?? (options.now ?? (() => new Date()))().getTime()).getUTCFullYear();
  const wall = (match: RegExpExecArray) =>
    Date.UTC(year, Number(match[1]) - 1, Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
  const firstMatch = logcatLine(options.firstLine ?? '') ?? lines.map(logcatLine).find(Boolean) ?? null;
  let offset = options.offsetMs ?? 0;
  if (anchor !== null && firstMatch && options.offsetMs === undefined) {
    const guess = Math.round((anchor - wall(firstMatch)) / QUARTER_HOUR_MS) * QUARTER_HOUR_MS;
    if (Math.abs(guess) <= 14 * 60 * 60_000) offset = guess;
  }
  const zero = anchor ?? (firstMatch ? wall(firstMatch) + offset : 0);

  const records: ConsoleRecord[] = [];
  let last = zero;
  for (const line of lines) {
    if (line.startsWith('--------- ')) continue; // "beginning of main" and the like
    const match = logcatLine(line);
    const observed = match ? wall(match) + offset : last;
    last = observed;
    const text = match ? match[9]! : line;
    records.push({
      sequence: 0,
      observedAt: new Date(observed).toISOString(),
      monotonicMs: Math.max(0, observed - zero),
      kind: 'console',
      pageId: 'logcat',
      payload: {
        level: match ? (LEVEL[match[7]!] ?? 'log') : 'log',
        text: text.length > MAX_LOG_TEXT ? `${text.slice(0, MAX_LOG_TEXT)}…` : text,
        source: match ? match[8]!.trim() || 'logcat' : 'logcat',
      },
    });
  }
  return records.slice(-limit).map((record, i) => ({ ...record, sequence: i + 1 }));
}

// ---- The tester.army shapes ----

const relativeTo = (zero: number | null, at: number | null) => (zero === null || at === null ? null : Math.max(0, at - zero));
const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());

function failureText(step: StoredStep, failure: string | null): string {
  if (step.status === 'ERROR') return failure || step.summary || 'The engine reported a status for this step that this reader does not know.';
  return failure || 'The engine reported this step as failed.';
}

/**
 * output.steps: one per step that ran. TestOutputStep has only passed and failed,
 * so a skipped step (an unmet condition) is left out here and kept in stepResults. Times count
 * from the first step.
 */
export function toOutputSteps(steps: readonly StoredStep[], failure: string | null): TestOutputStep[] {
  const zero = steps.find((step) => step.startedAtMs !== null)?.startedAtMs ?? null;
  return steps
    .filter((step) => step.status !== 'SKIPPED')
    .map((step) => {
      const started = relativeTo(zero, step.startedAtMs);
      const out: TestOutputStep = {
        stepIndex: step.position - 1,
        title: step.title,
        type: step.type === 'ASSERT' ? 'assert' : step.type === 'SCREENSHOT' ? 'screenshot' : 'act',
        status: step.status === 'PASSED' ? 'passed' : 'failed',
        summary: step.summary,
      };
      if (step.status !== 'PASSED') out.error = failureText(step, failure);
      if (started !== null) {
        out.startedAtMs = started;
        out.completedAtMs = started + (step.durationMs ?? 0);
      }
      return out;
    });
}

/** stepResults: every step, by its position, skipped ones included. */
export function toStepResults(steps: readonly StoredStep[], failure: string | null): StepResult[] {
  const zero = steps.find((step) => step.startedAtMs !== null)?.startedAtMs ?? null;
  return steps.map((step) => {
    const ended = step.startedAtMs === null ? null : step.startedAtMs + (step.durationMs ?? 0);
    const started = relativeTo(zero, step.startedAtMs);
    return {
      stepIndex: step.position - 1,
      status: step.status === 'PASSED' ? 'passed' : step.status === 'SKIPPED' ? 'skipped' : 'failed',
      startedAt: iso(step.startedAtMs),
      completedAt: iso(ended),
      error: step.status === 'FAILED' || step.status === 'ERROR' ? failureText(step, failure) : null,
      errorCode: null,
      summary: step.summary,
      retried: false,
      startedAtMs: started,
      completedAtMs: started === null ? null : started + (step.durationMs ?? 0),
    };
  });
}

/** steps.json as stored, or null when it is missing or not that shape. */
export function readStoredSteps(text: string | null | undefined): StoredSteps | null {
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const body = value as Partial<StoredSteps> | null;
  if (!body || body.version !== 1 || typeof body.flow !== 'string' || !Array.isArray(body.steps)) return null;
  const ok = body.steps.every(
    (step) =>
      typeof step === 'object' &&
      step !== null &&
      Number.isSafeInteger(step.position) &&
      typeof step.title === 'string' &&
      typeof step.summary === 'string' &&
      ['ACT', 'ASSERT', 'SCREENSHOT'].includes(step.type) &&
      ['PASSED', 'FAILED', 'SKIPPED', 'ERROR'].includes(step.status) &&
      Array.isArray(step.activities) &&
      Array.isArray(step.evidence),
  );
  if (!ok) return null;
  // A recording this code can't read costs the markers, never the steps.
  const { recording, screens, attempt, verdict, ...steps } = body as StoredSteps;
  const clock = recordingClockOf(recording);
  return {
    ...steps,
    ...(clock ? { recording: clock } : {}),
    ...(isEvidenceName(screens) ? { screens } : {}),
    ...(Number.isSafeInteger(attempt) && attempt! > 0 ? { attempt } : {}),
    ...(verdict === true ? { verdict } : {}),
  };
}

// ---- Step types ----
//
// A step's type (ACT, ASSERT, SCREENSHOT) is what the step did, not where it sits in the plan: the
// rows a run keeps don't line up with its plan one to one. A plain-language run adds rows the plan
// doesn't have (the app's launch, the checks after a login and after a last act, an assert retried
// after its wait timed out) and folds others (a login's sub-steps, each step's screenshot), so a
// row's position says nothing about its plan step. What says it, in order of trust:
//   0. e2e's kind "assertion": an expect() in a code test (its api is expect.<matcher>)
//   1. e2e's api for the step: agent.assert and agent.waitFor are checks, app.screenshot a screenshot
//      (a watch's row, its frames put on its screenshot's row, has the api "watch": a check)
//   2. (steps kept before the api was) a check substep e2e's report gave it (substeps.ts checkOf)
//   3. its title: an assert or screenshot step of the run's plan (the test's steps and its project's
//      setup steps), or one of the checks the generic test adds (plain-language.e2e.ts outcome())

/** A "Watch: …" step's row (e2e/watch.ts): the generic test's own check, judged from a burst of frames. */
export const WATCH_API = 'watch';
/** e2e's check APIs, and the generic test's watch. agent.extract reads the screen and claims nothing, so it is not one. */
export const CHECK_APIS: ReadonlySet<string> = new Set(['agent.assert', 'agent.waitFor', WATCH_API]);
const SCREENSHOT_API = 'app.screenshot';
/** The checks tests/workspace/plain-language.e2e.ts adds after a login and after a last act. */
const AUTOMATIC_CHECKS: readonly RegExp[] = [/^A user is logged in: /, /^This goal is achieved and shows on screen: /];

/** The titles of a plan's assert and screenshot steps. */
export interface PlanTitles {
  asserts: ReadonlySet<string>;
  screenshots: ReadonlySet<string>;
}

/** The assert and screenshot titles of plan steps as stored (TestStep or the plain-language plan's), skipping anything else. */
export function planTitles(...plans: ReadonlyArray<readonly unknown[] | null | undefined>): PlanTitles {
  const asserts = new Set<string>();
  const screenshots = new Set<string>();
  for (const plan of plans) {
    for (const raw of plan ?? []) {
      const step = raw as { type?: unknown; title?: unknown; disabled?: unknown } | null;
      if (!step || step.disabled === true || typeof step.title !== 'string' || !step.title.trim()) continue;
      if (step.type === 'assert') asserts.add(step.title.trim());
      else if (step.type === 'screenshot') screenshots.add(step.title.trim());
    }
  }
  return { asserts, screenshots };
}

export const NO_PLAN: PlanTitles = { asserts: new Set(), screenshots: new Set() };

/** A kept row's type: see the header above. */
export function stepTypeOf(row: { kind?: string | undefined; api?: string | undefined; title: string; activities?: readonly StepActivity[] }, plan: PlanTitles = NO_PLAN): StepType {
  if (row.kind === 'assertion') return 'ASSERT';
  if (row.api) return CHECK_APIS.has(row.api) ? 'ASSERT' : row.api === SCREENSHOT_API ? 'SCREENSHOT' : 'ACT';
  if ((row.activities ?? []).some((a) => a.kind === 'assertion' && CHECK_APIS.has(a.command))) return 'ASSERT';
  const title = row.title.trim();
  if (plan.asserts.has(title) || AUTOMATIC_CHECKS.some((check) => check.test(title))) return 'ASSERT';
  if (plan.screenshots.has(title)) return 'SCREENSHOT';
  return 'ACT';
}

/** "Open /pricing": the generic test opens the address itself, and its row is titled with the address alone. */
const OPEN_STEP = /^\s*(?:navigate|go|open)\s+(?:to\s+)?["'`]?((?:https?:\/\/|\/)[^\s"'`]*?)["'`]?(?:\s+on\s+the\s+current\s+origin)?\s*\.?\s*$/i;

/** Whether a row's title, as the engine wrote it, is an address that an act step opens. */
function opensAddress(step: string, row: string): boolean {
  const address = OPEN_STEP.exec(step)?.[1];
  if (!address) return false;
  if (address === row) return true;
  if (address.startsWith('/')) return false;
  try {
    const url = new URL(address);
    return row === url.href || row === `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return false;
  }
}

/**
 * The Test step each row is the result of (StoredStep.testStep), from the rows' titles as the engine wrote them,
 * before they are redacted. Every plan step takes the first row left of its type and title, in plan order, so two
 * steps with one title never share a row, and a step that left no row has none.
 */
export function testStepsOfRows(
  rows: ReadonlyArray<{ type: StepType; title: string }>,
  plan: ReadonlyArray<{ type: string; title: string; testStep?: number }>,
): Array<number | undefined> {
  const out: Array<number | undefined> = rows.map(() => undefined);
  const used = new Set<number>();
  const same = (a: string, b: string) => a.trim().normalize('NFC') === b.trim().normalize('NFC');
  for (const step of plan) {
    const type = step.type === 'assert' ? 'ASSERT' : step.type === 'screenshot' ? 'SCREENSHOT' : 'ACT';
    const title = rowTitleOf(step);
    const at = rows.findIndex((row, i) => !used.has(i) && row.type === type && (same(row.title, title) || (type === 'ACT' && opensAddress(title, row.title.trim()))));
    if (at < 0) continue;
    used.add(at);
    out[at] = step.testStep;
  }
  return out;
}

// ---- Plan steps ----
//
// Which plan step left which row, for the run page: a plain-language run's rows, setup first, are what
// e2e did, not its plan one to one (see Step types above), so each row is read back to the plan step
// it came from, in order:
//   - the app's launch, before the plan, is no plan step's
//   - a check the generic test adds (AUTOMATIC_CHECKS) is the step it follows
//   - a row titled as the step it is in, after a wait that didn't pass, is that step still (a wait that
//     timed out, then its assert: plain-language.e2e.ts settled())
//   - any other row is the next plan step that leaves a row of its title (a login leaves
//     LOGIN_ROW_TITLE, a relaunch RELAUNCH_ROW_TITLE), or the step it is in when none does
// A plan step passed over ran with no row of its own: before 2026-11-13 a deterministic step ("Swipe up
// the lobby") left none; since, it leaves one with the DETERMINISTIC_COMMAND (e2e/device-engine.ts).

/** A row's command for a plan step that ran with no e2e call of its own ("Swipe up the lobby": the relay drags the screen). */
export const DETERMINISTIC_COMMAND = 'deterministic';
/** The rows the generic test's harness names (e2e/device-engine.ts plainLanguageRows). */
export const LAUNCH_ROW_TITLE = 'Launch the app';
export const RELAUNCH_ROW_TITLE = 'Relaunch the app';
export const LOGIN_ROW_TITLE = 'Log in with the test user';
/** "Relaunch the app" or "Restart the app": the generic test restarts the app (plain-language.e2e.ts RELAUNCH). */
export const RELAUNCH_STEP = /^\s*(re-?launch|restart)( the)? app\.?\s*$/i;

/** "Swipe up the lobby 3 times": an exact drag, no model call (e2e/mobile/lib/agent.ts SWIPE_STEP, the same words). */
export const SWIPE_STEP = /^\s*swipe up the (lobby|page|screen)(?:\s+(\d+)\s+times?)?\s*\.?$/i;

/** Whether the generic test runs a plan step by code alone, with no model call: a relaunch or a lobby swipe. */
export function isDeterministicStep(step: { type: string; title: string }): boolean {
  return step.type === 'act' && (RELAUNCH_STEP.test(step.title) || SWIPE_STEP.test(step.title));
}

/** Whether a row is one of the checks the generic test adds after a login and after a last act. */
export function isAutomaticCheck(title: string): boolean {
  return AUTOMATIC_CHECKS.some((check) => check.test(title.trim()));
}

/** The title of the row a plan step leaves. */
function rowTitleOf(step: { type: string; title: string }): string {
  const title = step.title.trim();
  if (step.type === 'login') return LOGIN_ROW_TITLE;
  return RELAUNCH_STEP.test(title) ? RELAUNCH_ROW_TITLE : title;
}

/** Whether a row is its plan step's last: only a wait that didn't pass is followed by more of the same step. */
function endsItsStep(row: StoredStep): boolean {
  return row.status === 'PASSED' || row.activities.some((a) => a.kind === 'assertion' && a.command === 'agent.assert');
}

/** Each row's plan step, as its 0-based index in the plan (setup first), or null for the launch and rows before the plan: see the header above. */
export function planStepsOfRows(rows: readonly StoredStep[], plan: ReadonlyArray<{ type: string; title: string }>): Array<number | null> {
  const leaves = plan.map(rowTitleOf);
  const out: Array<number | null> = [];
  let at = -1;
  let open = false;
  for (const [i, row] of rows.entries()) {
    const title = row.title.trim();
    if (at === -1 && i === 0 && title === LAUNCH_ROW_TITLE) {
      out.push(null);
      continue;
    }
    const same = at >= 0 && ((open && leaves[at] === title) || isAutomaticCheck(title));
    if (!same) {
      const next = leaves.findIndex((leaf, k) => k > at && leaf === title);
      if (next >= 0) at = next;
    }
    out.push(at >= 0 ? at : null);
    open = !endsItsStep(row);
  }
  return out;
}
