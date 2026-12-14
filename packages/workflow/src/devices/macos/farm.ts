// macOS (`desktop-macos-arm64`) and custom desktop DeviceFarm adapter (`@qa-army/workflow`).
// Routes macOS / custom desktop builds (`.dmg`, `.app.zip`, `.pkg`, `.html`, `.zip`) without exposing
// credentials to child runners, and guarantees `odr sweep` closure cleanup in `sweep(runId)`.

import {
  MACOS_DESKTOP_PROFILE_ID,
  type DesktopTargetInput,
  detectMacosHost,
  resolveDesktopTarget,
  sweepOdrMacosSessions,
  validateDesktopBuildFilename,
} from '@qa-army/runner/macos';
import type { FetchedBuild } from '../../qa-army/builds.ts';
import type { DeviceFarm, FarmCollectInput, FarmDevice, FarmSession } from '../farm.ts';
import { EngineError, type RunJob } from '../../runs/engine.ts';

const FORBIDDEN_ENV_KEYS =
  /HYPERBROWSER|BROWSERSTACK|APPETIZE|TEST_ACCOUNT_PASSWORD|VERCEL_AUTOMATION_BYPASS|DATABASE_URL|PGPASSWORD|QA_ARMY_API_KEY|QA_ARMY_ACCESS_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|GITHUB_TOKEN|TEMPORAL_API_KEY|NANGO_SECRET_KEY|STRIPE_SECRET_KEY|FIREBASE_TOKEN|APPLE_.*P8|PRIVATE_KEY/i;

export interface MacosDesktopFarmOptions {
  readonly workDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly allowHostPlatformMismatch?: boolean;
  readonly detectHost?: typeof detectMacosHost;
  readonly sweepOdr?: typeof sweepOdrMacosSessions;
}

export class MacosDesktopFarm implements DeviceFarm {
  readonly name = 'Mac mini desktop';
  readonly #o: MacosDesktopFarmOptions;
  readonly #activeRuns = new Map<string, { target: ReturnType<typeof resolveDesktopTarget>; appRef: string }>();

  constructor(options: MacosDesktopFarmOptions) {
    this.#o = options;
  }

  scrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const clean: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) continue;
      if (FORBIDDEN_ENV_KEYS.test(key)) continue;
      clean[key] = value;
    }
    return clean;
  }

  async preflight(): Promise<void> {
    const host = await (this.#o.detectHost ?? detectMacosHost)();
    if (!this.#o.allowHostPlatformMismatch && host.platform !== 'darwin') {
      throw new EngineError('MACOS_HOST_UNAVAILABLE', `macOS desktop farm requires Darwin host (got ${host.platform}/${host.arch}).`, {
        stage: 'setup',
        retryable: false,
      });
    }
  }

  async prepare(job: RunJob, build: FetchedBuild): Promise<FarmSession> {
    const platform = String(job.platform ?? '').toLowerCase();
    if (!['desktop', 'macos', 'web'].includes(platform) && !job.desktopTarget) {
      throw new EngineError('PLATFORM_UNSUPPORTED', `macOS desktop farm runs desktop targets only (got ${job.platform}).`, {
        stage: 'dispatch',
        retryable: false,
      });
    }
    const targetInput: DesktopTargetInput = {
      profileId: job.desktopTarget?.profileId ?? MACOS_DESKTOP_PROFILE_ID,
      ...(job.desktopTarget ?? {}),
      ...(build.app ? { bundleId: job.desktopTarget?.bundleId ?? build.app } : {}),
    };
    const resolved = resolveDesktopTarget(targetInput);
    if (build.path) {
      validateDesktopBuildFilename(build.path.split('/').pop() ?? build.path);
    } else if (job.desktopTarget?.buildFilename) {
      validateDesktopBuildFilename(job.desktopTarget.buildFilename);
    }

    const appRef = build.path || `macos://${resolved.bundleId ?? 'army.qa.desktop'}`;
    this.#activeRuns.set(job.runId, { target: resolved, appRef });

    const device: FarmDevice = {
      provider: resolved.os === 'macos' ? 'Mac mini' : 'Linux Desktop',
      name: resolved.os === 'macos' ? `Apple Silicon Mac (${resolved.arch})` : `Linux Desktop (${resolved.arch})`,
      os: resolved.os === 'macos' ? `macOS ${resolved.osVersion} ${resolved.arch}` : `Linux ${resolved.osVersion} ${resolved.arch}`,
      kind: 'real',
    };

    return {
      target: 'desktop',
      env: {
        QA_ARMY_DESKTOP_PROFILE: resolved.profileId,
        QA_ARMY_DESKTOP_OS: resolved.os,
        QA_ARMY_DESKTOP_ARCH: resolved.arch,
        ...(resolved.bundleId ? { QA_ARMY_DESKTOP_BUNDLE_ID: resolved.bundleId } : {}),
      },
      device,
      appRef,
    };
  }

  async collect(job: RunJob, _input: FarmCollectInput): Promise<FarmDevice | void> {
    const recorded = this.#activeRuns.get(job.runId);
    if (!recorded) return undefined;
    return {
      provider: recorded.target.os === 'macos' ? 'Mac mini' : 'Linux Desktop',
      name: recorded.target.os === 'macos' ? `Apple Silicon Mac (${recorded.target.arch})` : `Linux Desktop (${recorded.target.arch})`,
      os: `${recorded.target.os === 'macos' ? 'macOS' : 'Linux'} ${recorded.target.osVersion} ${recorded.target.arch}`,
      kind: 'real',
    };
  }

  async sweep(runId: string): Promise<void> {
    this.#activeRuns.delete(runId);
    const result = await (this.#o.sweepOdr ?? sweepOdrMacosSessions)({ runId });
    if (result.closureStatus !== 'verified') {
      throw new EngineError('ODR_SWEEP_UNVERIFIED', `macOS ODR sweep failed closure verification: ${result.error ?? 'unknown error'}`, {
        stage: 'teardown',
        retryable: true,
      });
    }
  }
}
