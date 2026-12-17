// The e2e engine on the Kape mock lane: one test, on an Android emulator, through DevX's own
// runner (e2e/mobile/scripts/run-ci-suite.sh in the e2e checkout). That script owns install, Kape
// seeding and logcat, so this engine only maps its exit codes and reads e2e's report: nothing of
// Kape is copied here. Evidence (steps, screenshots, video, logcat) goes to the EvidenceStore in the
// shapes the run page already reads.
// A run on this lane is Amber at best: the backend is Kape and the device an emulator (D16).
import { type ChildProcess, spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import type { StepResult, TestOutput } from '@qa-army-platform/contracts';
import type { EvidenceFacts } from '../../status/run-status.ts';
import { type Engine, type EngineContext, EngineError, type EngineResult, type RunJob } from '../engine.ts';
import type { EvidenceStore } from '../evidence.ts';
import { toOutputSteps, toStepResults } from '../steps.ts';
import { keepE2eEvidence } from './evidence.ts';
import { classify, parseReport } from './report.ts';
import { withE2eCauseEnv } from './runner-cause.mjs';

/** run-ci-suite.sh's own exit codes; anything else is e2e's. All are infrastructure: the test never got a verdict. */
const RUNNER_EXIT: Record<number, { code: string; message: string; retryable: boolean }> = {
  10: { code: 'E2E_INSTALL_FAILED', message: 'The build could not be installed on the emulator', retryable: true },
  11: { code: 'E2E_CONFIGURE_FAILED', message: 'The emulator or the run could not be configured', retryable: false },
  20: { code: 'KAPE_NOT_READY', message: 'Kape did not confirm its fixture set (is the build Kape-gated?)', retryable: true },
  30: { code: 'KAPE_FIXTURE_PUSH_FAILED', message: 'Kape fixtures could not be pushed to the app', retryable: true },
  40: { code: 'DEVICE_LOST', message: 'The emulator stopped responding mid-run', retryable: true },
};

export const KAPE_FACTS = (set: string): EvidenceFacts => ({
  mocked: { backend: true, device: true, data: true },
  mockedDetail: [`backend: Kape ${set}`, 'device: Android emulator', 'data: Kape fixtures'],
  retries: 0,
  modelCalls: null,
});

/** Starts a process in its own process group and resolves its exit code. Cancelling escalates SIGTERM → SIGTERM → SIGKILL. */
export interface SpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  logFile: string;
  graceMs: number;
  /**
   * The progress watchdog: e2e prints a line as each step ends, so this long with no output means
   * it's stuck, not slow. The run is interrupted (e2e still writes its report) and ends STALLED_EXIT.
   */
  stallMs?: number;
  /** The same, while the last line says a device is being leased: a lease that hangs ends sooner. */
  leaseMs?: number;
  /** Each line the child prints, as it prints it: the activity heartbeats with the latest. */
  onLine?: (line: string) => void;
}

export type SpawnRunner = (command: string, args: string[], options: SpawnOptions) => Promise<number>;

/** The exit code spawnRunner reports when its watchdog interrupted a child that stopped making progress. */
export const STALLED_EXIT = 124;
/** The line e2e prints while it waits for a device lease. */
export const LEASING = /\bleasing \d+ .*device/i;
/** How long an interrupted e2e child gets between the rungs of its ladder (interruptGroup). */
export const DEFAULT_GRACE_MS = 30_000;

/**
 * e2e's ladder, for a child in its own process group (spawned detached): the first SIGTERM interrupts and
 * still writes the report, the second (after graceMs) forces it, and SIGKILL (after twice graceMs) ends
 * whatever is left. The timers are the caller's to clear once the child has closed.
 */
export function interruptGroup(child: ChildProcess, graceMs: number): NodeJS.Timeout[] {
  const kill = (sig: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, sig);
    } catch {
      // already gone
    }
  };
  kill('SIGTERM');
  return [setTimeout(() => kill('SIGTERM'), graceMs), setTimeout(() => kill('SIGKILL'), graceMs * 2)];
}

export const spawnRunner: SpawnRunner = (command, args, { cwd, env, signal, logFile, graceMs, stallMs, leaseMs, onLine }) =>
  new Promise((resolveExit, reject) => {
    const log = createWriteStream(logFile, { flags: 'a' });
    const child = spawn(command, args, { cwd, env: withE2eCauseEnv(env), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    const timers: NodeJS.Timeout[] = [];
    let lastOutput = Date.now();
    let lastLine = '';
    let pending = '';
    let stalled = false;
    const seen = (chunk: Buffer) => {
      lastOutput = Date.now();
      pending += chunk.toString('utf8');
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
        if (!line) continue;
        lastLine = line;
        onLine?.(line);
      }
    };
    child.stdout.on('data', seen);
    child.stderr.on('data', seen);
    const onAbort = () => {
      timers.push(...interruptGroup(child, graceMs));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const watchdog =
      stallMs || leaseMs
        ? setInterval(() => {
            const limit = (LEASING.test(lastLine) ? leaseMs : undefined) ?? stallMs;
            if (stalled || !limit || Date.now() - lastOutput < limit) return;
            stalled = true;
            log.write(`\n[qaarmy] no output for ${Math.round(limit / 1000)} s (last: ${lastLine || 'nothing'}); interrupting\n`);
            onAbort();
          }, Math.min(5_000, stallMs ?? Infinity, leaseMs ?? Infinity))
        : undefined;
    child.on('error', reject);
    child.on('close', (code, sig) => {
      signal.removeEventListener('abort', onAbort);
      if (watchdog) clearInterval(watchdog);
      for (const t of timers) clearTimeout(t);
      log.end();
      resolveExit(stalled ? STALLED_EXIT : (code ?? (sig === 'SIGKILL' ? 137 : 130)));
    });
  });

export interface E2eSuiteEngineOptions {
  /** The repo checkout holding e2e/mobile and e2e/maestro (the e2e branch's worktree). */
  e2eRoot: string;
  /** The Kape-gated APK, or how to fetch it. */
  apk: string | (() => Promise<string>);
  /** The emulator this engine drives, e.g. emulator-5554. */
  serial: string;
  evidence: EvidenceStore;
  /** Where each attempt's runner output goes: <workDir>/<runId>/attempt-<n>. */
  workDir: string;
  /** Extra environment for the runner, e.g. PATH with the Android SDK's platform-tools. */
  env?: NodeJS.ProcessEnv;
  spawn?: SpawnRunner;
  /** How long a cancelled run gets to write its report before it's forced. */
  graceMs?: number;
}

/** A test path from a binding, kept inside e2e/mobile/tests. */
export function resolveTest(e2eRoot: string, test: string): string {
  const mobile = resolve(e2eRoot, 'e2e/mobile');
  const clean = normalize(test.replace(/^e2e\/mobile\//, ''));
  const full = resolve(mobile, clean);
  const rel = relative(resolve(mobile, 'tests'), full);
  if (isAbsolute(test) || rel.startsWith('..') || !clean.endsWith('.e2e.ts')) {
    throw new EngineError('E2E_BINDING_INVALID', `The e2e test must be a .e2e.ts file under e2e/mobile/tests (got ${JSON.stringify(test)})`, { stage: 'dispatch' });
  }
  return full;
}

export class E2eSuiteEngine implements Engine {
  readonly name = 'e2e-kape';
  readonly #o: E2eSuiteEngineOptions;
  #attempts = 0;

  constructor(options: E2eSuiteEngineOptions) {
    this.#o = options;
  }

  async execute(job: RunJob, context: EngineContext): Promise<EngineResult> {
    // The mock lane installs its Kape APK, never a FAD release: a pinned run here would test the wrong build.
    if (job.build) throw new EngineError('BUILD_PIN_UNSUPPORTED', `The mock lane installs the Kape APK, not a pinned build (${job.build.displayVersion}, ${job.build.buildVersion}): a pinned run needs the real lane`, { stage: 'dispatch' });
    const binding = job.e2e;
    if (!binding) throw new EngineError('E2E_BINDING_MISSING', 'This test has no settings.e2e, so the e2e engine has nothing to run', { stage: 'dispatch' });
    const testFile = resolveTest(this.#o.e2eRoot, binding.test);
    if (!existsSync(testFile)) throw new EngineError('E2E_TEST_NOT_FOUND', `${binding.test} is not in the e2e checkout`, { stage: 'dispatch' });
    const kapeSet = binding.kapeSet ?? (await contractSet(testFile));
    if (!kapeSet) throw new EngineError('KAPE_SET_MISSING', `${binding.test} has no Kape set: give settings.e2e.kapeSet or a contract.json with "set"`, { stage: 'dispatch' });

    await context.record?.({ facts: KAPE_FACTS(kapeSet), input: { e2e: { ...binding, kapeSet } } });

    const apk = typeof this.#o.apk === 'string' ? this.#o.apk : await this.#o.apk();
    const outDir = join(this.#o.workDir, job.runId, `attempt-${++this.#attempts}-${Date.now()}`);
    await mkdir(outDir, { recursive: true });
    const exit = await (this.#o.spawn ?? spawnRunner)('bash', [join(this.#o.e2eRoot, 'e2e/mobile/scripts/run-ci-suite.sh')], {
      cwd: this.#o.e2eRoot,
      env: {
        ...process.env,
        ...this.#o.env,
        ANDROID_SERIAL: this.#o.serial,
        APK: apk,
        MAESTRO_FLOWS: testFile,
        OUT_DIR: outDir,
        KAPE_SET: kapeSet,
        QAARMY_VIDEO: 'on',
        E2E_TELEMETRY_DISABLED: '1',
        DO_NOT_TRACK: '1',
      },
      signal: context.signal,
      logFile: join(outDir, 'runner.log'),
      graceMs: this.#o.graceMs ?? 30_000,
    });
    if (context.signal.aborted) throw new EngineError('CANCELLED', 'The run was cancelled', { stage: 'execute' });
    const runnerError = RUNNER_EXIT[exit];
    if (runnerError) throw new EngineError(runnerError.code, `${runnerError.message} (runner exit ${exit}; see runner.log)`, { stage: 'setup', retryable: runnerError.retryable });

    const name = basename(testFile, '.e2e.ts');
    const reportDir = join(outDir, 'artifacts', name);
    const report = parseReport(await readFile(join(reportDir, 'report.json'), 'utf8').catch(() => ''));
    if (!report) throw new EngineError('E2E_NO_REPORT', `e2e wrote no report for ${name} (exit ${exit})`, { stage: 'execute', retryable: true });
    const result = classify(report);
    if (result.kind === 'error') throw new EngineError(result.code, result.message, { stage: 'execute', retryable: result.retryable });

    const stored = await keepE2eEvidence(this.#o.evidence, job, { reportDir, logcatFile: join(outDir, 'logcat', `${name}.txt`), flow: binding.test, steps: result.steps, video: result.video, videoStartedAt: result.videoStartedAt, attemptScreenshots: result.attemptScreenshots, attemptLogs: result.attemptLogs });
    await context.record?.({ facts: { ...KAPE_FACTS(kapeSet), modelCalls: result.modelCalls } });
    const stepResults: StepResult[] = toStepResults(stored, result.failure);
    for (const step of stepResults) await context.onStepResult(step);
    const output: TestOutput = {
      featureName: result.title,
      result: result.verdict,
      description: result.verdict === 'PASS' ? `Passed on the Kape mock lane (${kapeSet})` : (result.failure ?? result.verdict),
      screenshots: [],
      issues: [],
      steps: toOutputSteps(stored, result.failure),
    };
    return { output, stepResults };
  }
}

/** The Kape set a journey's contract names (QA.army-Soldier writes <journey>.contract.json beside the test). */
async function contractSet(testFile: string): Promise<string | undefined> {
  const text = await readFile(testFile.replace(/\.e2e\.ts$/, '.contract.json'), 'utf8').catch(() => null);
  if (!text) return undefined;
  try {
    const set = (JSON.parse(text) as { set?: unknown }).set;
    return typeof set === 'string' && set.length > 0 && set.length <= 200 ? set : undefined;
  } catch {
    return undefined;
  }
}
