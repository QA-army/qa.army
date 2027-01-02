// What both e2e lanes keep from an attempt, in the shapes the run page reads: steps.json, each
// step's screenshots (a check's deciding frame first, step-<n>-judged.png, the image its judge was
// sent: judged.ts; then the rest, and the attempt's failure screenshot on the step that failed), the video,
// e2e's own record of the attempt (report.json, trace.md, ai-trace.json, screen-at-failure.txt) and, on an
// emulator, the redacted logcat. A hosted phone's logcat comes after the run, from BrowserStack
// (runs/device-logs.ts), through the same keepConsole.
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { RunJob } from '../engine.ts';
import { type EvidenceStore, redactLogLine } from '../evidence.ts';
import type { LiveActivityLines } from '../live-activity.ts';
import type { ScreensFile } from '@qa-army-platform/contracts';
import { SCREENS_INDEX } from '../plain-language.ts';
import { CONSOLE_FILE, logcatRecords, planTitles, STEPS_FILE, stepTypeOf, type StepType, type StoredStep, type StoredSteps, testStepsOfRows } from '../steps.ts';
import type { ParsedStep } from './report.ts';
import { scrubAiTrace } from './ai-trace.ts';
import { jpegToPng } from './judged.ts';
import { screenTreeOf } from './screen-tree.ts';
import { emailPatterns, scrubText, secretPatterns } from './substeps.ts';

export const VIDEO_FILE = 'video.mp4';
export const SCREENS_FILE = 'screens.json';
/** e2e --ai-trace's file, <output>/ai-trace.json: one entry per model round trip. */
export const AI_TRACE_FILE = 'ai-trace.json';
/** Runner perf/memory/error sensor bug candidates (<output>/bug-candidates.json). */
export const BUG_CANDIDATES_FILE = 'bug-candidates.json';
/** Runner perf/memory step telemetry (<output>/step-telemetry.ndjson). */
export const STEP_TELEMETRY_FILE = 'step-telemetry.ndjson';
/** Browser console debugger records (<output>/console.ndjson). */
export const CONSOLE_NDJSON_FILE = 'console.ndjson';
/** Browser network debugger records (<output>/network.ndjson). */
export const NETWORK_NDJSON_FILE = 'network.ndjson';
/** The newest console and network records while the browser runs (<output>/live-activity.json). Never kept. */
export const LIVE_ACTIVITY_FILE = 'live-activity.json';
/** A trace over this is not kept: it is a record beside the verdict, not worth a run's storage. */
export const AI_TRACE_MAX_BYTES = 20 * 1024 * 1024;
/** screens.json is cut to this by dropping trees from the end. */
const MAX_SCREENS_BYTES = 4 * 1024 * 1024;
/** A judged frame's media type, by the extension e2e/mobile/lib/judged.ts gave it. */
const JUDGED_MEDIA_TYPES: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

export interface AttemptEvidence {
  /** The directory report.json's artifact paths are relative to. */
  reportDir: string;
  /** The emulator's logcat for the attempt. A hosted phone's is fetched after the run (runs/device-logs.ts). */
  logcatFile?: string;
  /** The test, as steps.json names its flow. */
  flow: string;
  steps: ParsedStep[];
  /** What the run was asked to do, for a plain-language run: its plan's steps, setup included. Each row's type comes from it when e2e's report doesn't say. */
  plan?: ReadonlyArray<{ type: string; title: string; testStep?: number }>;
  /** The attempt's video file, relative to reportDir. */
  video?: string | null;
  /** When the kept video started, as e2e reported it (ISO): steps.json's recording. */
  videoStartedAt?: string | null;
  /** Screenshots no step claims (the failure screenshot), relative to reportDir: kept on the step that stopped the attempt (ERROR), else the first failed step, else the last. */
  attemptScreenshots?: string[];
  /** The attempt's text evidence (screen-at-failure.txt), relative to reportDir. */
  attemptLogs?: string[];
  /** e2e's report.json for the attempt. */
  reportFile?: string;
  /**
   * The attempt ended with no verdict (a step timeout, no phone session, a failed setup): the row
   * that stopped it (ParsedStep.stopped) is stored ERROR (its check's verdict too), never FAILED, and a
   * cancelled row after it SKIPPED.
   */
  noVerdict?: boolean;
  /** The attempt's number over the run (EngineContext.attempt): steps.json says which attempt its rows are. */
  attempt?: number;
  /** The generic test's screen reads (E2E_OUTPUT/screens): its index.json and one XML per read. Kept as screens.json. */
  screensDir?: string;
  /** The attempt's model trace (--ai-trace), absolute: <output>/ai-trace.json, not under results/. */
  aiTraceFile?: string;
  /** Runner perf/memory bug candidates (<output>/bug-candidates.json), absolute. */
  bugCandidatesFile?: string;
  /** Runner perf/memory step telemetry (<output>/step-telemetry.ndjson), absolute. */
  stepTelemetryFile?: string;
  /** Browser console debugger records (<output>/console.ndjson), absolute. */
  consoleNdjsonFile?: string;
  /** Browser network debugger records (<output>/network.ndjson), absolute. */
  networkNdjsonFile?: string;
  /** The test user's password, OTP and email: scrubbed from the screen trees and the model trace before they are stored. */
  secrets?: readonly (string | undefined)[];
}

/** A file name the evidence store accepts, from any name e2e gave it. */
function evidenceName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 80);
}

/**
 * An attempt that ended as an error, not a verdict, still leaves its record: whatever e2e wrote
 * (report.json, screenshots, the screen at failure, the trace) is kept as it is, so a Grey run is
 * as explainable as a Red one.
 *
 * `stepsKept` is the files keepE2eEvidence already kept for the attempt's steps (absolute paths): with
 * it, those, report.json, trace.md and ai-trace.json (which keepE2eEvidence keeps too) are not put again.
 * `secrets` are scrubbed from every text file.
 */
export async function keepAttemptFiles(evidence: EvidenceStore, job: RunJob, outDir: string, stepsKept?: ReadonlySet<string>, secrets?: readonly (string | undefined)[]): Promise<string[]> {
  const kept: string[] = [];
  const put = async (path: string, name: string, mediaType: string) => {
    if (stepsKept?.has(path)) return;
    const bytes = await readFile(path).catch(() => null);
    if (!bytes) return;
    await evidence.put(job.teamId, job.runId, name, mediaType === 'text/plain' ? scrubbedFile(bytes, secrets ?? []) : bytes, { mediaType });
    kept.push(name);
  };
  if (!stepsKept) {
    const reportPath = join(outDir, 'report.json');
    const rawReport = await readBoundedText(reportPath).catch(() => null);
    if (rawReport !== null) {
      const scrubbed = scrubReportJson(rawReport, secrets ?? []);
      await evidence.put(job.teamId, job.runId, 'report.json', new TextEncoder().encode(scrubbed), { mediaType: 'application/json' });
      kept.push('report.json');
    }
  }
  let shots = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith('.png') && !stepsKept?.has(path)) await put(path, evidenceName(`error-${++shots}-${entry.name}`), 'image/png');
      else if (entry.name === 'screen-at-failure.txt' || (entry.name === 'trace.md' && !stepsKept)) await put(path, evidenceName(entry.name), 'text/plain');
    }
  };
  await walk(join(outDir, 'results'));
  if (!stepsKept && (await keepAiTrace(evidence, job, join(outDir, AI_TRACE_FILE), secrets ?? []))) kept.push(AI_TRACE_FILE);
  if (!stepsKept && (await keepBugCandidates(evidence, job, join(outDir, BUG_CANDIDATES_FILE), secrets ?? []))) kept.push(BUG_CANDIDATES_FILE);
  if (!stepsKept && (await keepStepTelemetry(evidence, job, join(outDir, STEP_TELEMETRY_FILE), secrets ?? []))) kept.push(STEP_TELEMETRY_FILE);
  if (!stepsKept && (await keepDebuggerNdjson(evidence, job, CONSOLE_NDJSON_FILE, join(outDir, CONSOLE_NDJSON_FILE), secrets ?? []))) kept.push(CONSOLE_NDJSON_FILE);
  if (!stepsKept && (await keepDebuggerNdjson(evidence, job, NETWORK_NDJSON_FILE, join(outDir, NETWORK_NDJSON_FILE), secrets ?? []))) kept.push(NETWORK_NDJSON_FILE);
  return kept;
}

/** A text file e2e wrote, without the test user's values: what was typed is quoted in its trace and its screens. */
function scrubbedFile(bytes: Uint8Array, secrets: readonly (string | undefined)[]): Uint8Array {
  return new TextEncoder().encode(scrubText(new TextDecoder().decode(bytes), scrubPatternsFor(secrets)));
}

function scrubPatternsFor(secrets: readonly (string | undefined)[]): RegExp[] {
  return [
    ...secretPatterns(secrets),
    ...secrets.flatMap((secret) => (typeof secret === 'string' && secret.includes('@') ? emailPatterns(secret) : [])),
  ];
}

function scrubReportLeafStrings(value: unknown, depth = 0): unknown {
  if (depth > 48) return value;
  if (typeof value === 'string') return redactLogLine(value);
  if (Array.isArray(value)) return value.map((item) => scrubReportLeafStrings(item, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubReportLeafStrings(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function scrubReportJson(raw: string, secrets: readonly (string | undefined)[]): string {
  const { text, mode } = scrubAiTrace(raw, secrets);
  if (mode === 'json') {
    try {
      const parsed: unknown = JSON.parse(text);
      const formatted = JSON.stringify(scrubReportLeafStrings(parsed), null, 2);
      return raw.endsWith('\n') ? `${formatted}\n` : formatted;
    } catch {
      // Fall through to line redaction.
    }
  }
  return redactLogLine(text);
}

function scrubTelemetryString(text: string, patterns: readonly RegExp[]): string {
  const redacted = redactLogLine(text);
  return patterns.length > 0 ? scrubText(redacted, patterns) : redacted;
}

const SENSITIVE_TELEMETRY_KEY =
  /^(?:.*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|credential|authorization|cookie|set-cookie|session[_-]?id)|passcode|otp|pin|verification[_-]?code)$/i;

function scrubTelemetryValue(value: unknown, patterns: readonly RegExp[], depth = 0): unknown {
  if (depth > 32) return '[truncated]';
  if (typeof value === 'string') return scrubTelemetryString(value, patterns);
  if (Array.isArray(value)) return value.map((item) => scrubTelemetryValue(item, patterns, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'string' && SENSITIVE_TELEMETRY_KEY.test(k) && !/^(?:true|false|null|undefined|none|nil|\[redacted\])$/i.test(v.trim())) {
        out[k] = '[redacted]';
      } else {
        out[k] = scrubTelemetryValue(v, patterns, depth + 1);
      }
    }
    return out;
  }
  return value;
}

async function readBoundedText(file: string): Promise<string | null> {
  const size = await stat(file).then(
    (s) => s.size,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    },
  );
  if (size === null || size === 0 || size > AI_TRACE_MAX_BYTES) return null;
  return readFile(file, 'utf8');
}

async function keepBugCandidates(
  evidence: EvidenceStore,
  job: RunJob,
  file: string,
  secrets: readonly (string | undefined)[],
): Promise<boolean> {
  try {
    const raw = await readBoundedText(file);
    if (raw === null) return false;
    const patterns = scrubPatternsFor(secrets);
    let scrubbed: string;
    try {
      const parsed: unknown = JSON.parse(raw);
      scrubbed = JSON.stringify(scrubTelemetryValue(parsed, patterns), null, 2);
    } catch {
      scrubbed = raw
        .split('\n')
        .map((line) => scrubTelemetryString(line, patterns))
        .join('\n');
    }
    await evidence.put(job.teamId, job.runId, BUG_CANDIDATES_FILE, new TextEncoder().encode(scrubbed), {
      mediaType: 'application/json',
    });
    return true;
  } catch (error) {
    console.warn(`qa-army-platform worker: run ${job.runId}: ${BUG_CANDIDATES_FILE} was not kept:`, error);
    return false;
  }
}

async function keepStepTelemetry(
  evidence: EvidenceStore,
  job: RunJob,
  file: string,
  secrets: readonly (string | undefined)[],
): Promise<boolean> {
  return keepDebuggerNdjson(evidence, job, STEP_TELEMETRY_FILE, file, secrets);
}

function scrubDebuggerLines(lines: readonly string[], secrets: readonly (string | undefined)[]): string[] {
  const patterns = scrubPatternsFor(secrets);
  return lines.map((line) => {
    try {
      const parsed: unknown = JSON.parse(line);
      return JSON.stringify(scrubTelemetryValue(parsed, patterns));
    } catch {
      return scrubTelemetryString(line, patterns);
    }
  });
}

/** The newest console and network records the runner has written so far, redacted like the stored logs. */
export async function readLiveActivity(outDir: string, secrets: readonly (string | undefined)[]): Promise<LiveActivityLines | null> {
  const raw = await readBoundedText(join(outDir, LIVE_ACTIVITY_FILE));
  if (raw === null) return null;
  const { console: consoleRecords, network } = JSON.parse(raw) as { console: unknown[]; network: unknown[] };
  const lines = (records: unknown[]) => scrubDebuggerLines(records.map((record) => JSON.stringify(record)), secrets);
  return { console: lines(consoleRecords), network: lines(network) };
}

async function keepDebuggerNdjson(
  evidence: EvidenceStore,
  job: RunJob,
  targetName: string,
  file: string,
  secrets: readonly (string | undefined)[],
): Promise<boolean> {
  try {
    const raw = await readBoundedText(file);
    if (raw === null) return false;
    const lines = scrubDebuggerLines(raw.split('\n').filter((line) => line.trim() !== ''), secrets);
    const body = lines.length > 0 ? `${lines.join('\n')}\n` : '';
    await evidence.put(job.teamId, job.runId, targetName, new TextEncoder().encode(body), {
      mediaType: 'application/x-ndjson',
    });
    return true;
  } catch (error) {
    console.warn(`qa-army-platform worker: run ${job.runId}: ${targetName} was not kept:`, error);
    return false;
  }
}

/**
 * e2e's model trace as ai-trace.json, scrubbed of the test user's secrets as [password, otp, email]
 * (ai-trace.ts: the trace is JSON nested in JSON, so it is scrubbed as data, not as text). Missing is
 * normal (an older e2e) and says nothing; over the cap, unreadable or refused by the store is skipped with
 * one line. Returns whether it was kept. It never throws: a verdict and the rest of the evidence never
 * depend on it.
 */
async function keepAiTrace(evidence: EvidenceStore, job: RunJob, file: string, secrets: readonly (string | undefined)[]): Promise<boolean> {
  try {
    const size = await stat(file).then(
      (s) => s.size,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      },
    );
    if (size === null) return false;
    if (size > AI_TRACE_MAX_BYTES) {
      console.warn(`qa-army-platform worker: run ${job.runId}: ${AI_TRACE_FILE} is ${size} bytes, over the ${AI_TRACE_MAX_BYTES} cap: not kept`);
      return false;
    }
    const startedMs = Date.now();
    const { text, mode } = scrubAiTrace(await readFile(file, 'utf8'), secrets);
    const scrubbedMs = Date.now() - startedMs;
    await evidence.put(job.teamId, job.runId, AI_TRACE_FILE, new TextEncoder().encode(text), { mediaType: 'application/json' });
    console.log(`qa-army-platform worker: run ${job.runId} ${AI_TRACE_FILE} kept: ${size} bytes, scrubbed in ${scrubbedMs} ms${mode === 'text' ? ', as text (it is not JSON)' : ''}`);
    return true;
  } catch (error) {
    console.warn(`qa-army-platform worker: run ${job.runId}: ${AI_TRACE_FILE} was not kept:`, error);
    return false;
  }
}

/** An MP4 names its brand in a ftyp box in its first bytes; an error page saved as video.mp4 would not. */
export function isMp4(bytes: Uint8Array): boolean {
  return bytes.length > 12 && new TextDecoder().decode(bytes.subarray(4, 8)) === 'ftyp';
}

/** Each test's trace.md beside its attempts: results/<test>/trace.md. One test per attempt, so one file. */
async function traceFiles(reportDir: string): Promise<string[]> {
  const tests = await readdir(reportDir).catch(() => [] as string[]);
  const found: string[] = [];
  for (const test of tests) {
    const names = await readdir(join(reportDir, test)).catch(() => [] as string[]);
    if (names.includes('trace.md')) found.push(join(test, 'trace.md'));
  }
  return found;
}

/** Conservative per-Run upload concurrency cap so concurrent Run finishes do not starve a small DB pool. */
const EVIDENCE_UPLOAD_CONCURRENCY = 6;

export async function keepE2eEvidence(evidence: EvidenceStore, job: RunJob, a: AttemptEvidence): Promise<StoredStep[]> {
  const uploads = new Set<Promise<void>>();
  let activePuts = 0;
  const waiters: Array<() => void> = [];
  let uploadError: { error: unknown } | undefined;

  const acquireSlot = async (): Promise<void> => {
    if (activePuts >= EVIDENCE_UPLOAD_CONCURRENCY) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    activePuts += 1;
  };
  const releaseSlot = (): void => {
    activePuts -= 1;
    waiters.shift()?.();
  };

  /** Bounds every put across step artifacts and sidecar files to EVIDENCE_UPLOAD_CONCURRENCY in flight. */
  const boundedEvidence: EvidenceStore = {
    put: async (teamId, runId, name, bytes, meta) => {
      await acquireSlot();
      try {
        return await evidence.put(teamId, runId, name, bytes, meta);
      } finally {
        releaseSlot();
      }
    },
    get: (teamId, runId, name) => evidence.get(teamId, runId, name),
    list: (teamId, runId) => evidence.list(teamId, runId),
  };

  /** Waits for a free upload slot so at most EVIDENCE_UPLOAD_CONCURRENCY files are buffered in flight. */
  const waitSlot = async (): Promise<void> => {
    while (uploads.size >= EVIDENCE_UPLOAD_CONCURRENCY) await Promise.race(uploads);
    if (uploadError) throw uploadError.error;
  };
  /** Starts an upload; `flushUploads()` waits for all of them. steps.json goes last, once everything it names is stored. */
  const put = async (name: string, bytes: Uint8Array, mediaType?: string): Promise<void> => {
    await waitSlot();
    const upload: Promise<void> = boundedEvidence
      .put(job.teamId, job.runId, name, bytes, mediaType ? { mediaType } : undefined)
      .then(
        () => {},
        (error: unknown) => {
          uploadError ??= { error };
        },
      )
      .finally(() => {
        uploads.delete(upload);
      });
    uploads.add(upload);
  };
  const flushUploads = async (): Promise<void> => {
    await Promise.allSettled(uploads);
    if (uploadError) throw uploadError.error;
  };

  try {
    const stored: StoredStep[] = [];
    const written: { type: StepType; title: string }[] = [];
    /** Each kept screenshot by its basename, to pair it with the screen read taken at the same moment. */
    const shots = new Map<string, { name: string; position: number }>();
    /** The rows whose screenshot is the frame they were judged on: an extra never replaces it. */
    const decided = new Set<number>();
    const plan = planTitles(a.plan);
    for (const [i, step] of a.steps.entries()) {
      const names: string[] = [];
      // A check's deciding frame, the image its judge was sent (judged.ts), comes first: it is the row's
      // screenshot, and its failure screenshot when it failed. Every other screenshot is an extra after it.
      // One from a second look is a JPEG, kept as PNG: a verdict's screenshot may be nothing else.
      const jpeg = !!step.judgedScreenshot && extname(step.judgedScreenshot) === '.jpg';
      const judged = !step.judgedScreenshot ? null : jpeg ? await jpegToPng(join(a.reportDir, step.judgedScreenshot)) : await readFile(join(a.reportDir, step.judgedScreenshot)).catch(() => null);
      if (judged && step.judgedScreenshot) {
        const ext = jpeg ? 'png' : extname(step.judgedScreenshot).slice(1) || 'png';
        const name = `step-${i + 1}-judged.${ext}`;
        await put(name, judged, JUDGED_MEDIA_TYPES[ext] ?? 'image/png');
        names.push(name);
      }
      for (const [k, shot] of step.screenshots.entries()) {
        const bytes = await readFile(join(a.reportDir, shot)).catch(() => null);
        if (!bytes) continue;
        const name = `step-${i + 1}-${k + 1}.png`;
        await put(name, bytes, 'image/png');
        shots.set(basename(shot, '.png'), { name, position: i + 1 });
        names.push(name);
      }
      const startedAtMs = Date.parse(step.startedAt);
      // With no verdict, the step that stopped the attempt judged nothing: ERROR, and so is its check's
      // verdict. An earlier step keeps its own status (a wait that timed out before its assert is FAILED).
      const stopped = step.unsettled || (!!a.noVerdict && !!step.stopped);
      const status = stopped ? 'ERROR' : step.status === 'passed' ? 'PASSED' : step.status === 'cancelled' ? 'SKIPPED' : 'FAILED';
      const activities = step.activities ?? [];
      const stepSecrets = a.secrets ?? [];
      const stepPatterns = scrubPatternsFor(stepSecrets);
      const scrubLabel = (value: string): string => {
        const redacted = redactLogLine(value);
        return stepPatterns.length > 0 ? scrubText(redacted, stepPatterns) : redacted;
      };
      const safeLabel = scrubLabel(step.label);
      const safeError = typeof step.error === 'string' ? scrubLabel(step.error) : undefined;
      // The type and the Test step come from the label as it was written: the plan's titles aren't redacted.
      const type = stepTypeOf({ kind: step.kind, api: step.api, title: step.label, activities: step.activities }, plan);
      written.push({ type, title: step.label });
      stored.push({
        position: i + 1,
        type,
        command: step.kind,
        title: safeLabel,
        summary: safeError ?? safeLabel,
        status,
        startedAtMs: Number.isNaN(startedAtMs) ? null : startedAtMs,
        durationMs: step.durationMs,
        activities: stopped ? activities.map((activity) => (activity.kind === 'assertion' && activity.status !== 'PASSED' ? { ...activity, status: 'ERROR' } : activity)) : [...activities],
        screenshot: names[0] ?? null,
        failureScreenshot: status === 'PASSED' ? null : judged ? names[0]! : (names.at(-1) ?? null),
        evidence: names,
      });
      if (judged) decided.add(i + 1);
    }
    for (const [i, testStep] of testStepsOfRows(written, a.plan ?? []).entries()) if (testStep !== undefined) stored[i]!.testStep = testStep;
    // The failure screenshot belongs to the step that stopped the attempt (ERROR), else the step that
    // failed: without it a failed agent step has no picture.
    const extra = a.attemptScreenshots ?? [];
    const owner = stored.find((s) => s.status === 'ERROR') ?? stored.find((s) => s.status === 'FAILED') ?? stored.at(-1);
    for (const [k, shot] of extra.entries()) {
      const bytes = await readFile(join(a.reportDir, shot)).catch(() => null);
      if (!bytes || !owner) continue;
      const name = `step-${owner.position}-${basename(shot, '.png')}-${k + 1}.png`;
      await put(name, bytes, 'image/png');
      owner.evidence.push(name);
      owner.screenshot ??= name;
      if (owner.status !== 'PASSED' && !decided.has(owner.position)) owner.failureScreenshot = name;
    }
    // e2e's own record of the attempt, as it wrote it.
    const logs = a.attemptLogs ?? [];
    for (const path of [...logs, ...(await traceFiles(a.reportDir))]) {
      const bytes = await readFile(join(a.reportDir, path)).catch(() => null);
      if (bytes) await put(basename(path), scrubbedFile(bytes, a.secrets ?? []), 'text/plain');
    }
    if (a.reportFile) {
      const rawReport = await readBoundedText(a.reportFile).catch(() => null);
      if (rawReport !== null) {
        const scrubbed = scrubReportJson(rawReport, a.secrets ?? []);
        await put('report.json', new TextEncoder().encode(scrubbed), 'application/json');
      }
    }
    const sidecars = await Promise.allSettled([
      keepScreens(boundedEvidence, job, a, shots),
      ...(a.aiTraceFile ? [keepAiTrace(boundedEvidence, job, a.aiTraceFile, a.secrets ?? [])] : []),
      keepBugCandidates(boundedEvidence, job, a.bugCandidatesFile ?? join(a.reportDir, BUG_CANDIDATES_FILE), a.secrets ?? []),
      keepStepTelemetry(boundedEvidence, job, a.stepTelemetryFile ?? join(a.reportDir, STEP_TELEMETRY_FILE), a.secrets ?? []),
      keepDebuggerNdjson(boundedEvidence, job, CONSOLE_NDJSON_FILE, a.consoleNdjsonFile ?? join(a.reportDir, CONSOLE_NDJSON_FILE), a.secrets ?? []),
      keepDebuggerNdjson(boundedEvidence, job, NETWORK_NDJSON_FILE, a.networkNdjsonFile ?? join(a.reportDir, NETWORK_NDJSON_FILE), a.secrets ?? []),
      flushUploads(),
    ]);
    for (const settled of sidecars) {
      if (settled.status === 'rejected') throw settled.reason;
    }
    const screens = sidecars[0]!.status === 'fulfilled' ? (sidecars[0]!.value as string | null) : null;
    const videoStartedAtMs = Date.parse(a.videoStartedAt ?? '');
    const steps: StoredSteps = {
      version: 1,
      flow: a.flow,
      steps: stored,
      ...(screens ? { screens } : {}),
      ...(Number.isNaN(videoStartedAtMs) ? {} : { recording: { startedAtMs: videoStartedAtMs, source: 'e2e-report' as const } }),
      ...(a.attempt ? { attempt: a.attempt } : {}),
      ...(a.noVerdict ? {} : { verdict: true as const }),
    };
    await put(STEPS_FILE, new TextEncoder().encode(JSON.stringify(steps)), 'application/json');
    if (a.video) {
      const bytes = await readFile(join(a.reportDir, a.video)).catch(() => null);
      if (bytes && isMp4(bytes)) await put(VIDEO_FILE, bytes, 'video/mp4');
    }
    if (a.logcatFile) {
      const logcat = await readFile(a.logcatFile, 'utf8').catch(() => '');
      if (logcat) await keepConsole(boundedEvidence, job, logcat.split('\n').filter(Boolean), { anchorMs: stored[0]?.startedAtMs ?? null });
    }
    await flushUploads();
    return stored;
  } finally {
    await Promise.allSettled(uploads);
  }
}

const READ_ERRORS: readonly string[] = ['timeout', 'slow-stop', 'budget', 'failed', 'too-big', 'not-text'];
const READ_MOVES: readonly string[] = ['act', 'relaunch', 'swipe', 'login', 'assert'];

/** One read of the generic test's screens/index.json, as plain-language.e2e.ts writes it. */
interface ScreenRead {
  label: string;
  planStep: number;
  move: ScreensFile['captures'][number]['move'];
  title: string;
  setup: boolean;
  shot: string;
  file: string | null;
  capturedAt: string;
  ms: number;
  bytes: number;
  error?: ScreensFile['captures'][number]['missing'];
}

/**
 * The generic test's screen reads as one scrubbed screens.json, each paired with the screenshot kept
 * for the same moment (its name is what the run page and the Screengraph show). A read whose
 * screenshot wasn't kept is dropped; a read with no usable tree keeps the reason. Returns the
 * evidence name, or null when there are no reads or anything went wrong: a verdict never depends on it.
 */
export async function keepScreens(
  evidence: EvidenceStore,
  job: RunJob,
  a: AttemptEvidence,
  shots: ReadonlyMap<string, { name: string; position: number }>,
): Promise<string | null> {
  if (!a.screensDir) return null;
  try {
    const index = JSON.parse(await readFile(join(a.screensDir, SCREENS_INDEX), 'utf8')) as { version?: unknown; reads?: unknown };
    if (index.version !== 1 || !Array.isArray(index.reads)) return null;
    const captures: ScreensFile['captures'] = [];
    for (const read of index.reads as ScreenRead[]) {
      const kept = typeof read?.shot === 'string' ? shots.get(read.shot) : undefined;
      if (!kept) continue;
      // index.json is the test's own file, but a malformed read is dropped, never trusted into the evidence.
      if (!Number.isSafeInteger(read.planStep) || !READ_MOVES.includes(read.move) || typeof read.title !== 'string' || typeof read.setup !== 'boolean' || typeof read.capturedAt !== 'string' || !Number.isFinite(read.ms)) continue;
      let missing: ScreensFile['captures'][number]['missing'] = read.error === undefined ? undefined : READ_ERRORS.includes(read.error) ? read.error : 'failed';
      let tree: ReturnType<typeof screenTreeOf> = null;
      if (!missing) {
        const xml = typeof read.file === 'string' ? await readFile(join(a.screensDir, basename(read.file)), 'utf8').catch(() => null) : null;
        tree = xml === null ? null : screenTreeOf(xml, a.secrets ?? []);
        if (!tree) missing = 'unreadable';
      }
      captures.push({
        index: captures.length,
        position: kept.position,
        shot: kept.name,
        planStep: read.planStep,
        move: read.move,
        title: read.title,
        setup: read.setup,
        capturedAt: read.capturedAt,
        readMs: read.ms,
        ...(tree?.truncated ? { truncated: true } : {}),
        ...(missing ? { missing } : {}),
        nodes: missing || !tree ? null : tree.nodes,
      });
    }
    if (!captures.length) return null;
    const file: ScreensFile = { version: 1, source: 'uiautomator2', captures };
    // Over the cap: trees go from the end, each marked as too big, until the rest fits. Sizes are
    // counted once, so a long run isn't serialised again for every tree dropped.
    const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    const sizes = captures.map(size);
    let total = size({ ...file, captures: [] }) - 2 + sizes.reduce((sum, n) => sum + n, 0) + captures.length - 1;
    for (let i = captures.length - 1; i >= 0 && total > MAX_SCREENS_BYTES; i--) {
      const { truncated: _cut, ...rest } = captures[i]!;
      captures[i] = { ...rest, missing: 'too-big', nodes: null };
      const dropped = size(captures[i]);
      total += dropped - sizes[i]!;
    }
    if (total > MAX_SCREENS_BYTES) return null;
    const body = JSON.stringify(file);
    await evidence.put(job.teamId, job.runId, SCREENS_FILE, new TextEncoder().encode(body), { mediaType: 'application/json' });
    return SCREENS_FILE;
  } catch {
    return null;
  }
}

/**
 * A device's log as the run's Logcat (console.json, the run page's console records): every line
 * passed through redactLogLine before it is stored, the last 2,000, on the run's clock (logcatRecords).
 */
export async function keepConsole(
  evidence: EvidenceStore,
  ref: { teamId: string; runId: string },
  lines: readonly string[],
  clock: { anchorMs: number | null; offsetMs?: number },
): Promise<void> {
  const records = logcatRecords(lines.map(redactLogLine), clock);
  await evidence.put(ref.teamId, ref.runId, CONSOLE_FILE, new TextEncoder().encode(JSON.stringify(records)), { mediaType: 'application/json' });
}

/**
 * A device service's recording, downloaded into the evidence as video.mp4. BrowserStack processes
 * the video after the session ends, so its URL may 404 for a while; we wait for it, then give up
 * quietly: a missing video never changes the verdict.
 */
export async function keepVideoFromUrl(
  evidence: EvidenceStore,
  job: RunJob,
  url: string,
  { fetchImpl = fetch, tries = 12, waitMs = 10_000, signal }: { fetchImpl?: typeof fetch; tries?: number; waitMs?: number; signal?: AbortSignal } = {},
): Promise<boolean> {
  if (!url.startsWith('https://')) return false;
  for (let i = 0; i < tries && !signal?.aborted; i++) {
    const res = await fetchImpl(url, { signal }).catch(() => undefined);
    const type = res?.headers.get('content-type') ?? '';
    // S3 serves Device Farm's video as binary/octet-stream (its default for an object with no type); isMp4 still decides.
    if (res?.ok && (type.startsWith('video/') || type === 'application/octet-stream' || type === 'binary/octet-stream')) {
      // BrowserStack answers 200 with its storage's XML error while the video is still processing.
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (isMp4(bytes)) {
        await evidence.put(job.teamId, job.runId, VIDEO_FILE, bytes, { mediaType: 'video/mp4' });
        return true;
      }
    }
    await new Promise((done) => setTimeout(done, waitMs));
  }
  return false;
}
