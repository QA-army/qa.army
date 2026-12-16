// Where a run's device comes from: one adapter per vendor (BrowserStack's real phones today; a
// simulator vendor's iOS simulators, the local emulator next). The engine (who drives the device:
// e2e's agent or code, later Maestro) is the other seam (runs/engine.ts); a run picks one of each.
//
// A farm owns everything vendor-specific: its credentials, getting the build onto it, how the
// engine's session reaches it, its network (a tunnel to TEST, a GPS location), its own evidence (the
// session link, its video) and cleaning up after a run. Nothing outside a farm adapter names a vendor.
import type { FetchedBuild } from '../qa-army/builds.ts';
import type { EngineContext, RunJob } from '../runs/engine.ts';

/** What kind of device a farm hands out: a simulator or an emulator is a mocked device for the status rules. */
export type DeviceKind = 'real' | 'simulator' | 'emulator';

export interface FarmDevice {
  /** The vendor, as the run page names it: "BrowserStack". */
  provider: string;
  /** The device: "Google Pixel 8". */
  name: string;
  /** Its OS: "Android 14.0". */
  os: string;
  kind: DeviceKind;
}

export type LiveViewProvider = 'hyperbrowser' | 'kernel' | 'browserbase' | 'steel' | 'local-chromium';

export interface FarmSessionLiveView {
  readonly provider: LiveViewProvider;
  readonly sessionId?: string;
  readonly url?: string;
  readonly viewport?: { readonly width: number; readonly height: number };
}

/** What the engine needs to open a session on the farm for one attempt. */
export interface FarmSession {
  /** The e2e target whose DeviceProvider leases this farm's devices. */
  target: string;
  /** Environment for the engine's child: how it reaches the farm. Never a vendor credential. */
  env: Record<string, string>;
  device: FarmDevice;
  /** The farm's own id for the build it now holds, e.g. a bs:// url. */
  appRef: string;
  /** Set when the phone is on the public internet and reaches no TEST (Device Farm): the run's backend is then unknown. */
  network?: 'public';
  /** Optional Live View metadata for the current attempt. Never log `url` as it may contain a bearer token. */
  liveView?: FarmSessionLiveView;
}

export interface FarmCollectInput {
  /** The device service's recording, when the engine's report names one by URL. */
  videoUrl: string | null;
  signal: AbortSignal;
  record: EngineContext['record'];
}

export interface DeviceFarm {
  readonly name: string;
  /** Whether a device can be had now. Throws a retryable EngineError when it can't (relay down, tunnel down). */
  preflight(): Promise<void>;
  /** Gets the build onto the farm and says how the engine's session reaches a device: the job's deviceProfile, else the farm's default. */
  prepare(job: RunJob, build: FetchedBuild): Promise<FarmSession>;
  /**
   * After an attempt, the farm's own evidence: the session link, its video. Never changes the verdict.
   * Answers with the device the farm says the session ran on, when it says: the run records that one.
   */
  collect(job: RunJob, input: FarmCollectInput): Promise<FarmDevice | void>;
  /** Ends anything a run left open on the farm. Idempotent; the run's sweep calls it too. */
  sweep(runId: string): Promise<void>;
  /** Stops lingering local runner child processes without releasing an active device lease or slot. */
  sweepRunnerProcesses?(runId: string): Promise<void>;
  /** The engine child's environment with the farm's credentials taken out: only the farm's own process holds them. */
  scrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
}
