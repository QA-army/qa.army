// The model check before a phone is leased: `e2e doctor --check-model --json` calls the agent's model and
// its judge once each, and starts no app, session or lease. Only a failed model check is a gate (a run
// whose Bedrock model can't answer ends in seconds, Grey, with no phone taken); a doctor that broke, or
// a check that isn't the model's, is logged and the run goes on to the lease, as it did before.
import { spawn } from 'node:child_process';
import { resolveE2eCommand } from './command.ts';
import { classifyModelInfrastructureError, isModelThrottlingMessage } from './model-errors.ts';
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
  if (model) {
    const infra = classifyModelInfrastructureError({ code: model.code, message: model.message });
    if (infra?.code === 'MODEL_THROTTLED') {
      return { outcome: 'model-failed', code: 'MODEL_THROTTLED', message: model.message ?? 'the model check was throttled' };
    }
    return { outcome: 'model-failed', code: model.code ?? 'MODEL_CHECK_FAILED', message: model.message ?? 'the model check failed' };
  }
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
const DEFAULT_PREFLIGHT_CACHE_TTL_MS = 300_000;
/** Past the fresh TTL, a cached pass still lets a Run start while one background check refreshes it. */
const DEFAULT_PREFLIGHT_STALE_MS = 3_600_000;
const DEFAULT_TRANSIENT_RETRY_DELAY_MS = 1_500;
const TRANSIENT_MODEL_FAILURE = /throttl|rate.?limit|too many requests|timed?\s*out|timeout|service unavailable|503|429/i;

const preflightCache = new Map<string, { expiresAt: number }>();
const inFlightPreflight = new Map<string, Promise<Preflight>>();
const backgroundStops = new Set<AbortController>();
let cacheEpoch = 0;

/** Clear cached `modelPreflight` results and in-flight entries (for tests or credential rotation). */
export function clearModelPreflightCache(): void {
  cacheEpoch += 1;
  preflightCache.clear();
  inFlightPreflight.clear();
  for (const stop of backgroundStops) stop.abort();
  backgroundStops.clear();
}

function preflightCacheKey(mobileDir: string, env: NodeJS.ProcessEnv): string {
  return [
    mobileDir,
    env.QAARMY_AGENT_PROVIDER ?? '',
    env.QAARMY_AGENT_MODEL ?? '',
    env.QAARMY_JUDGE_MODEL ?? '',
    env.QAARMY_AGENT_REGION ?? '',
    env.AWS_REGION ?? '',
  ].join('\0');
}

function isTransientModelFailure(result: Preflight): boolean {
  return (
    result.outcome === 'model-failed' &&
    (result.code === 'MODEL_THROTTLED' ||
      isModelThrottlingMessage(result.message) ||
      TRANSIENT_MODEL_FAILURE.test(`${result.code} ${result.message}`))
  );
}

function sleepWithAbort(ms: number, signal: AbortSignal, unref = false): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal.aborted);
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    if (unref) timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Runs `npx e2e doctor --check-model --json` in e2e/mobile, with the caller's env (E2E_OUTPUT a folder
 * inside it, `<mobile>/.e2e/qaarmy/<runId>/doctor`: e2e 0.24 refuses an output outside the project root,
 * `INVALID_CONFIG`). No `--target`: the target is the farm's, known only once it's prepared, and the model
 * check is per agent. Never throws: whatever goes wrong with the doctor is `unknown`. It settles at its
 * own timeout or on a cancel at once, while the child is still being stopped.
 *
 * Uses single-flight deduplication and a 5-minute TTL cache on `{ outcome: 'ok' }` for default
 * production runs (`!o.exec`), avoiding 15-25 concurrent `npx` cold starts and Bedrock preflight bursts.
 */
export async function modelPreflight(o: {
  mobileDir: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  timeoutMs: number;
  graceMs?: number;
  exec?: DoctorExec;
  cacheTtlMs?: number;
  staleTtlMs?: number;
  retryDelayMs?: number;
}): Promise<Preflight> {
  // A run cancelled before the doctor (during the build fetch) starts no child.
  if (o.signal.aborted) return { outcome: 'unknown', reason: CANCELLED };
  const cacheTtlMs = o.cacheTtlMs ?? (o.exec ? 0 : DEFAULT_PREFLIGHT_CACHE_TTL_MS);
  const staleTtlMs = o.staleTtlMs ?? DEFAULT_PREFLIGHT_STALE_MS;
  const retryDelayMs = o.retryDelayMs ?? DEFAULT_TRANSIENT_RETRY_DELAY_MS;
  const key = preflightCacheKey(o.mobileDir, o.env);
  const epoch = cacheEpoch;
  let stale = false;
  if (cacheTtlMs > 0) {
    const now = Date.now();
    const cached = preflightCache.get(key);
    if (cached && cached.expiresAt > now) {
      return { outcome: 'ok' };
    }
    stale = cached !== undefined && staleTtlMs > 0 && cached.expiresAt + staleTtlMs > now;
    if (!stale) preflightCache.delete(key);
  }

  const raceCallerSignal = (work: Promise<Preflight>): Promise<Preflight> => {
    if (o.signal.aborted) return Promise.resolve({ outcome: 'unknown', reason: CANCELLED });
    let onCallerAbort: (() => void) | undefined;
    const callerCancelled = new Promise<Preflight>((resolve) => {
      onCallerAbort = () => resolve({ outcome: 'unknown', reason: CANCELLED });
      o.signal.addEventListener('abort', onCallerAbort, { once: true });
    });
    return Promise.race([work, callerCancelled]).finally(() => {
      if (onCallerAbort) o.signal.removeEventListener('abort', onCallerAbort);
    });
  };

  if (cacheTtlMs > 0) {
    const existing = inFlightPreflight.get(key);
    if (existing) {
      return stale ? { outcome: 'ok' } : raceCallerSignal(existing);
    }
  }

  const runSharedOrDirect = async (shared: boolean, background = false): Promise<Preflight> => {
    const stop = new AbortController();
    if (background) backgroundStops.add(stop);
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    let onBackgroundStop: (() => void) | undefined;
    const racers: Promise<Preflight>[] = [];
    if (!shared) {
      racers.push(
        new Promise<Preflight>((resolve) => {
          onAbort = () => {
            resolve({ outcome: 'unknown', reason: CANCELLED });
            stop.abort();
          };
          o.signal.addEventListener('abort', onAbort, { once: true });
        }),
      );
    } else if (background) {
      racers.push(
        new Promise<Preflight>((resolve) => {
          onBackgroundStop = () => resolve({ outcome: 'unknown', reason: CANCELLED });
          if (stop.signal.aborted) onBackgroundStop();
          else stop.signal.addEventListener('abort', onBackgroundStop, { once: true });
        }),
      );
    }
    // Our own clock as well as the exec's: a child that ignores its signal still can't hold the run.
    racers.push(
      new Promise<Preflight>((resolve) => {
        timer = setTimeout(() => {
          resolve({ outcome: 'unknown', reason: `doctor timed out after ${o.timeoutMs} ms` });
          stop.abort();
        }, o.timeoutMs);
        if (background) timer.unref?.();
      }),
    );

    const execOnce = async (): Promise<Preflight> => {
      try {
        const resolvedCmd = resolveE2eCommand(
          o.mobileDir,
          ['doctor', '--check-model', '--json'],
          { ...o.env, E2E_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' },
          { customSpawner: Boolean(o.exec) },
        );
        const { exit, stdout } = await (o.exec ?? execDoctor)(resolvedCmd.cmd, resolvedCmd.args, {
          cwd: o.mobileDir,
          env: resolvedCmd.env,
          signal: stop.signal,
          timeoutMs: o.timeoutMs,
          ...(o.graceMs !== undefined ? { graceMs: o.graceMs } : {}),
        });
        return readDoctor(stdout, exit);
      } catch (error) {
        return { outcome: 'unknown', reason: `doctor did not run: ${(error as Error).message}` };
      }
    };

    const ran = (async (): Promise<Preflight> => {
      const first = await execOnce();
      if (!stop.signal.aborted && isTransientModelFailure(first)) {
        const okToRetry = await sleepWithAbort(retryDelayMs, stop.signal, background);
        if (okToRetry) {
          return execOnce();
        }
      }
      return first;
    })();

    try {
      const result = await Promise.race([ran, ...racers]);
      if (cacheTtlMs > 0 && epoch === cacheEpoch) {
        if (result.outcome === 'ok') {
          preflightCache.set(key, { expiresAt: Date.now() + cacheTtlMs });
        } else {
          preflightCache.delete(key);
        }
      }
      return result;
    } finally {
      clearTimeout(timer);
      backgroundStops.delete(stop);
      if (onAbort) o.signal.removeEventListener('abort', onAbort);
      if (onBackgroundStop) stop.signal.removeEventListener('abort', onBackgroundStop);
    }
  };

  if (cacheTtlMs > 0) {
    const sharedPromise = runSharedOrDirect(true, stale).finally(() => {
      if (inFlightPreflight.get(key) === sharedPromise) {
        inFlightPreflight.delete(key);
      }
    });
    inFlightPreflight.set(key, sharedPromise);
    if (stale) {
      // Background recheck must never surface an unhandled rejection.
      sharedPromise.catch(() => {});
      return { outcome: 'ok' };
    }
    return raceCallerSignal(sharedPromise);
  }

  return runSharedOrDirect(false);
}
