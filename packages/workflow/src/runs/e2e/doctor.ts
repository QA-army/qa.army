// The model check before a phone is leased: `e2e doctor --check-model --json` calls the agent's model and
// its judge once each, and starts no app, session or lease. Only a failed model check is a gate (a run
// whose Bedrock model can't answer ends in seconds, Grey, with no phone taken); a doctor that broke, or
// a check that isn't the model's, is logged and the run goes on to the lease, as it did before.
import { spawn } from 'node:child_process';
import { DEFAULT_GRACE_MS, interruptGroup } from './suite-engine.ts';

export type Preflight =
  | { outcome: 'ok' }
  | { outcome: 'model-failed'; code: string; message: string }
  /** The doctor itself broke, or a check other than the model's failed: logged, and the run goes on. */
  | { outcome: 'unknown'; reason: string };

/** `graceMs`: the time between the rungs of the kill ladder (suite-engine.ts interruptGroup) when the child is stopped. */
export type DoctorExec = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; timeoutMs: number; graceMs?: number }) => Promise<{ exit: number; stdout: string }>;

interface DoctorCheck {
  id: string;
  status: string;
  code?: string;
  message?: string;
}

/** e2e's exit codes for doctor: 2 is a failed check, 130 an interrupted one (its report is cut short). */
const CHECK_FAILED = 2;

/** A `doctor-1` report's checks, or null when the value isn't one. */
function checksOf(value: unknown): DoctorCheck[] | null {
  if (!value || typeof value !== 'object') return null;
  const report = value as { schemaVersion?: unknown; checks?: unknown };
  if (report.schemaVersion !== 'doctor-1' || !Array.isArray(report.checks)) return null;
  return report.checks.filter((c): c is DoctorCheck => !!c && typeof c === 'object' && typeof (c as DoctorCheck).id === 'string' && typeof (c as DoctorCheck).status === 'string');
}

/**
 * The last JSON object in the doctor's stdout. e2e prints the report indented, over many lines, so it is
 * the last line that starts one ("{" in its first column) and parses through to the end; npm's notices
 * before it are skipped.
 */
function lastReport(stdout: string): unknown {
  const lines = stdout.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.startsWith('{')) continue;
    for (const text of [lines.slice(i).join('\n'), lines[i]!]) {
      try {
        return JSON.parse(text);
      } catch {
        // not this one
      }
    }
  }
  return undefined;
}

/** Reads a `doctor-1` report from the doctor's stdout (the last JSON object in it) and its exit code. */
export function readDoctor(stdout: string, exit: number): Preflight {
  const checks = checksOf(lastReport(stdout));
  if (!checks) return { outcome: 'unknown', reason: `doctor exited ${exit} with no doctor-1 report` };
  if (exit === 0) return { outcome: 'ok' };
  if (exit !== CHECK_FAILED) return { outcome: 'unknown', reason: `doctor exited ${exit}${exit === 130 ? ' (interrupted)' : ''}` };
  const failed = checks.filter((c) => c.status === 'fail');
  const model = failed.find((c) => c.id === 'model');
  if (model) return { outcome: 'model-failed', code: model.code ?? 'MODEL_CHECK_FAILED', message: model.message ?? 'the model check failed' };
  const named = failed.map((c) => `${c.id}${c.code ? ` ${c.code}` : ''}${c.message ? `: ${c.message}` : ''}`).join('; ') || 'no check named';
  // The run goes on either way; the reason says whether the model itself was fine.
  if (checks.some((c) => c.id === 'model' && c.status === 'pass')) return { outcome: 'unknown', reason: `model answered; ${named}` };
  return { outcome: 'unknown', reason: `doctor exited ${exit} on a check that isn't the model's (${named})` };
}

/** The doctor's stdout is one small report; anything past this is not one. */
const MAX_STDOUT = 4 * 1024 * 1024;

/**
 * Runs the child in its own process group, so npx's e2e child is stopped with it, and resolves its exit
 * code and stdout. On a timeout or an abort it climbs spawnRunner's ladder (SIGTERM, SIGTERM, SIGKILL)
 * and rejects once the child has closed; one that couldn't start, or was killed by a signal, rejects too.
 */
export const execDoctor: DoctorExec = (command, args, { cwd, env, signal, timeoutMs, graceMs = DEFAULT_GRACE_MS }) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < MAX_STDOUT) stdout += chunk;
    });
    const ladder: NodeJS.Timeout[] = [];
    let stopped: string | undefined;
    const stop = (why: string) => {
      if (stopped) return;
      stopped = why;
      ladder.push(...interruptGroup(child, graceMs));
    };
    const onAbort = () => stop('doctor was cancelled');
    const timer = setTimeout(() => stop(`doctor timed out after ${timeoutMs} ms`), timeoutMs);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    const done = () => {
      clearTimeout(timer);
      for (const t of ladder) clearTimeout(t);
      signal.removeEventListener('abort', onAbort);
    };
    child.on('error', (error) => {
      done();
      reject(error);
    });
    child.on('close', (code, killed) => {
      done();
      if (stopped) return reject(new Error(stopped));
      if (code === null) return reject(new Error(`doctor was killed by ${killed ?? 'a signal'}`));
      resolve({ exit: code, stdout });
    });
  });

/** The reason a preflight gives when the run was cancelled before or during the doctor. */
const CANCELLED = 'cancelled';

/**
 * Runs `npx e2e doctor --check-model --json` in e2e/mobile, with the caller's env (E2E_OUTPUT a folder
 * inside it, `<mobile>/.e2e/qaarmy/<runId>/doctor`: e2e 0.24 refuses an output outside the project root,
 * `INVALID_CONFIG`). No `--target`: the target is the farm's, known only once it's prepared, and the model
 * check is per agent. Never throws: whatever goes wrong with the doctor is `unknown`. It settles at its
 * own timeout or on a cancel at once, while the child is still being stopped.
 */
export async function modelPreflight(o: { mobileDir: string; env: NodeJS.ProcessEnv; signal: AbortSignal; timeoutMs: number; graceMs?: number; exec?: DoctorExec }): Promise<Preflight> {
  // A run cancelled before the doctor (during the build fetch) starts no child.
  if (o.signal.aborted) return { outcome: 'unknown', reason: CANCELLED };
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  // Each settles first, then stops the child, so the child's own answer to the abort isn't taken for the reason.
  const cancelled = new Promise<Preflight>((resolve) => {
    onAbort = () => {
      resolve({ outcome: 'unknown', reason: CANCELLED });
      stop.abort();
    };
    o.signal.addEventListener('abort', onAbort, { once: true });
  });
  // Our own clock as well as the exec's: a child that ignores its signal still can't hold the run.
  const timedOut = new Promise<Preflight>((resolve) => {
    timer = setTimeout(() => {
      resolve({ outcome: 'unknown', reason: `doctor timed out after ${o.timeoutMs} ms` });
      stop.abort();
    }, o.timeoutMs);
  });
  const ran = (async (): Promise<Preflight> => {
    try {
      const { exit, stdout } = await (o.exec ?? execDoctor)('npx', ['e2e', 'doctor', '--check-model', '--json'], {
        cwd: o.mobileDir,
        env: { ...o.env, E2E_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' },
        signal: stop.signal,
        timeoutMs: o.timeoutMs,
        ...(o.graceMs !== undefined ? { graceMs: o.graceMs } : {}),
      });
      return readDoctor(stdout, exit);
    } catch (error) {
      return { outcome: 'unknown', reason: `doctor did not run: ${(error as Error).message}` };
    }
  })();
  try {
    return await Promise.race([ran, timedOut, cancelled]);
  } finally {
    clearTimeout(timer);
    if (onAbort) o.signal.removeEventListener('abort', onAbort);
  }
}
