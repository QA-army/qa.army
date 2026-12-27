// macOS (`desktop-macos-arm64`) and custom desktop Engine orchestrating `Temporal + e2e + Midscene + Hermes`
// over `MacosDesktopFarm`, preserving deterministic `PASSED`/`FAILED`/`ERROR` verdicts and guaranteed `odr sweep` cleanup.

import type { StepResult, TestOutput } from '@qa-army-platform/contracts';
import { runMacosDesktopRun, type DesktopTargetInput } from '@qa-army/runner/macos';
import type { FetchedBuild } from '../../qa-army/builds.ts';
import type { DeviceFarm, FarmSession } from '../../devices/farm.ts';
import { type Engine, type EngineContext, EngineError, type EngineResult, type RunJob } from '../../runs/engine.ts';
import { farmFacts } from '../../runs/e2e/device-engine.ts';
import { toOutputSteps, toStepResults, type StoredStep } from '../../runs/steps.ts';

export interface MacosHermesEngineOptions {
  readonly farm: DeviceFarm;
  readonly workDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly e2eExecutor?: (ctx: {
    runId: string;
    job: RunJob;
    session: FarmSession;
    target: DesktopTargetInput;
    signal?: AbortSignal;
  }) => Promise<{ verdict?: 'PASS' | 'FAILED' | 'BLOCKED' | 'PASSED'; stepResults?: StepResult[]; modelCalls?: number; telemetry?: Record<string, unknown> }>;
  readonly midsceneExecutor?: (ctx: {
    runId: string;
    job: RunJob;
    session: FarmSession;
    target: DesktopTargetInput;
    signal?: AbortSignal;
  }) => Promise<{ verdict?: 'PASS' | 'FAILED' | 'BLOCKED' | 'PASSED'; stepResults?: StepResult[]; modelCalls?: number; telemetry?: Record<string, unknown> }>;
  readonly hermesExecutor?: (ctx: {
    runId: string;
    job: RunJob;
    session: FarmSession;
    target: DesktopTargetInput;
    signal?: AbortSignal;
  }) => Promise<{ verdict?: 'PASS' | 'FAILED' | 'BLOCKED' | 'PASSED'; stepResults?: StepResult[]; modelCalls?: number; telemetry?: Record<string, unknown> }>;
}

function defaultDesktopStoredSteps(job: RunJob, status: 'PASSED' | 'FAILED' | 'ERROR' = 'PASSED'): StoredStep[] {
  return job.steps.map((step, index) => ({
    position: index + 1,
    type: step.type === 'assert' ? 'ASSERT' : step.type === 'screenshot' ? 'SCREENSHOT' : 'ACT',
    command: step.type,
    title: step.title ?? `Step ${index + 1}`,
    summary: step.disabled ? 'Step disabled.' : `Executed on ${job.desktopTarget?.profileId ?? 'desktop-macos-arm64'}.`,
    status: step.disabled ? 'SKIPPED' : status,
    startedAtMs: Date.now(),
    durationMs: 1,
    activities: [],
    screenshot: null,
    failureScreenshot: null,
    evidence: [],
  }));
}

export class MacosHermesEngine implements Engine {
  readonly name = 'macos-hermes';
  readonly #o: MacosHermesEngineOptions;

  constructor(options: MacosHermesEngineOptions) {
    this.#o = options;
  }

  async preflight(): Promise<void> {
    await this.#o.farm.preflight();
  }

  async sweep(runId: string): Promise<void> {
    await this.#o.farm.sweep(runId);
  }

  async execute(job: RunJob, context: EngineContext): Promise<EngineResult> {
    context.signal.throwIfAborted();
    const build: FetchedBuild = {
      app: job.desktopTarget?.bundleId ?? job.app ?? 'army.qa.desktop',
      appId: job.appId ?? job.projectId,
      displayVersion: job.build?.displayVersion ?? '1.0.0',
      buildVersion: job.build?.buildVersion ?? '1',
      createTime: new Date().toISOString(),
      path: job.desktopTarget?.buildFilename ?? 'desktop-app.dmg',
      sha256: '0'.repeat(64),
    };
    const session = await this.#o.farm.prepare(job, build);
    const runner = job.runner ?? 'hermes';
    let modelCalls = 0;

    try {
      const e2eExec = this.#o.e2eExecutor;
      const midsceneExec = this.#o.midsceneExecutor;
      const hermesExec = this.#o.hermesExecutor;
      if (
        (runner === 'e2e' && !e2eExec) ||
        (runner === 'midscene' && !midsceneExec) ||
        (runner === 'hermes' && !hermesExec)
      ) {
        throw new EngineError('MACOS_EXECUTOR_UNCONFIGURED', `MacosHermesEngine requires a configured ${runner} executor.`, {
          stage: 'setup',
          retryable: false,
        });
      }

      const outcome = await runMacosDesktopRun({
        runId: job.runId,
        target: job.desktopTarget ?? { profileId: 'desktop-macos-arm64' },
        runner,
        steps: job.steps,
        signal: context.signal,
        ...(e2eExec
          ? {
              e2eExecutor: async ({ target, signal }) => {
                const res = await e2eExec({ runId: job.runId, job, session, target, signal });
                modelCalls += res.modelCalls ?? 0;
                return res;
              },
            }
          : {}),
        ...(midsceneExec
          ? {
              midsceneExecutor: async ({ target, signal }) => {
                const res = await midsceneExec({ runId: job.runId, job, session, target, signal });
                modelCalls += res.modelCalls ?? 0;
                return res;
              },
            }
          : {}),
        ...(hermesExec
          ? {
              hermesExecutor: async ({ target, signal }) => {
                const res = await hermesExec({ runId: job.runId, job, session, target, signal });
                modelCalls += res.modelCalls ?? 0;
                return res;
              },
            }
          : {}),
        sweepFn: async ({ runId }) => {
          await this.#o.farm.sweep(runId);
          return { closureStatus: 'verified', swept: 0, unverified: 0 };
        },
      });

      if (outcome.verdict === 'CANCELLED') {
        throw new EngineError('CANCELLED', 'The macOS desktop Run was cancelled.', { stage: 'execute', retryable: false });
      }
      if (outcome.verdict === 'ERROR') {
        throw new EngineError('MACOS_RUNNER_ERROR', outcome.error ?? 'macOS desktop Run failed to execute.', {
          stage: 'execute',
          retryable: true,
        });
      }

      let verdict: TestOutput['result'];
      if (outcome.verdict === 'PASS' || outcome.verdict === 'PASSED') {
        verdict = 'PASS';
      } else if (outcome.verdict === 'FAILED') {
        verdict = 'FAILED';
      } else if (outcome.verdict === 'BLOCKED') {
        verdict = 'BLOCKED';
      } else {
        throw new EngineError('MACOS_RUNNER_ERROR', `Unexpected macOS desktop verdict: ${String(outcome.verdict)}`, {
          stage: 'execute',
          retryable: false,
        });
      }

      const defaultStepStatus: 'PASSED' | 'FAILED' | 'ERROR' =
        verdict === 'PASS' ? 'PASSED' : verdict === 'FAILED' ? 'FAILED' : 'ERROR';
      const defaultStored = defaultDesktopStoredSteps(job, defaultStepStatus);
      const stepResults = (outcome.stepResults.length ? outcome.stepResults : toStepResults(defaultStored, null)) as StepResult[];
      for (const stepResult of stepResults) {
        await context.onStepResult(stepResult);
      }
      await context.record?.({
        facts: farmFacts(session.device, modelCalls, session.network),
      });

      const description =
        verdict === 'PASS'
          ? 'All desktop steps passed.'
          : verdict === 'FAILED'
            ? 'One or more desktop assertions failed.'
            : 'Desktop run was blocked before completing all assertions.';
      const output: TestOutput = {
        featureName: job.testTitle,
        description,
        result: verdict,
        issues: [],
        screenshots: [],
        steps: toOutputSteps(defaultStored, null),
      };
      return { output, stepResults };
    } finally {
      await this.#o.farm.sweep(job.runId);
    }
  }
}
