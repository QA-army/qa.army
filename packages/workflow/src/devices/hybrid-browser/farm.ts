// SPDX-License-Identifier: MIT
// Option B (Hybrid) browser farm:
//   - Slots 1..LOCAL_CHROMIUM_CONCURRENCY (or QA_ARMY_LOCAL_BROWSER_SLOTS) per host acquire local Chromium immediately (< 500ms, $0 browser cost)
//     via a non-blocking semaphore (`tryAcquireLocal`).
//   - Slots localSlots+1..localSlots+ODR_REMOTE_CDP_CONCURRENCY spill instantly (< 1ms decision, < 2s acquire) to `createOdrCloudBrowserPool`
//     (Hyperbrowser + BYOK Browserbase/Steel/Kernel pools ordered by `priority`, bounded by `maxConcurrent`,
//     with `odr.receipt/v1` closure verification and `sweep()` leak protection).
//
// Note on `cloudflare-browser-rendering`: currently registry-only in `open-device-router` and deferred here
// because Cloudflare Browser Run requires `accountId` + `Authorization: Bearer` headers on the WebSocket
// handshake rather than URL-embedded tokens and does not expose `provider_api` `state()`/`stop()` closure
// endpoints compatible with `open-device-router/src/session/drivers/cloud-browser.ts`.
import { join } from 'node:path';
import {
  createOdrCloudBrowserPool,
  type OdrCloudBrowserPool,
  type OdrCloudPoolEntry,
  type OdrPoolStats,
  type OdrReceipt,
  type OdrSpendPolicy,
} from '@qa-army/runner/odr-cloud-pool';
import type { FetchedBuild } from '../../qa-army/builds.ts';
import { EngineError, type RunJob } from '../../runs/engine.ts';
import { viewportFromRunJob, webViewportEnv } from '../../runs/web-viewport.ts';
import type { EvidenceStore } from '../../runs/evidence.ts';
import type { DeviceFarm, FarmCollectInput, FarmDevice, FarmSession } from '../farm.ts';
import {
  LocalChromiumFarm,
  type PreviewHeaderResolver,
  resolveValidatedVercelBypassSecret,
  WEB_TARGET,
} from '../local-chromium/farm.ts';

const DEFAULT_LOCAL_SLOTS_WITH_SPILLOVER = 3;
const DEFAULT_ODR_MINUTES = 10;
const DEFAULT_ODR_MAX_USD_MONTH = 200;
const DEFAULT_ODR_SESSION_MAX_USD = 1;

const SCRUBBED_KEYS = new Set([
  'QA_ARMY_TEST_USERS',
  'QAARMY_VERCEL_BYPASS_SECRET',
  'QAARMY_CDP_ENDPOINT',
  'QA_ARMY_ODR_BROWSER_POOLS',
  'HYPERBROWSER_API_KEY',
  'BROWSERBASE_API_KEY',
  'BROWSERBASE_PROJECT_ID',
  'STEEL_API_KEY',
  'KERNEL_API_KEY',
]);

export interface HybridBrowserFarmOptions {
  /** The e2e project the engine runs (<e2eRoot>/e2e/mobile -> e2e/web). */
  readonly projectDir: string;
  readonly evidence: EvidenceStore;
  readonly ffmpeg?: string;
  readonly workDir: string;
  readonly resolvePreviewHeaders?: PreviewHeaderResolver;
  /** The address guard's settings for a Run's local browser. Remote browsers run in their provider's network and take none. */
  readonly guardEnv?: (runId: string) => Promise<Readonly<Record<string, string>>>;
  readonly env?: NodeJS.ProcessEnv;
  /** Per-host local Chromium semaphore capacity (defaults to LOCAL_CHROMIUM_CONCURRENCY or QA_ARMY_LOCAL_BROWSER_SLOTS). */
  readonly localSlots?: number;
  /** Remote ODR CDP spillover concurrency cap (0..50; defaults to ODR_REMOTE_CDP_CONCURRENCY when set). */
  readonly odrRemoteSlots?: number;
  /** Alias for odrRemoteSlots (0..50). */
  readonly maxRemoteConcurrent?: number;
  /** Total worker concurrency ceiling (used as local fallback when ODR spillover is unconfigured). */
  readonly deviceSlots?: number;
  /** Enables instant spillover when local slots are busy (default true when ODR pools exist). */
  readonly spilloverEnabled?: boolean;
  /** Explicit ODR pools (overrides QA_ARMY_ODR_BROWSER_POOLS / individual API key env vars). */
  readonly providerPools?: readonly OdrCloudPoolEntry[];
  readonly minutes?: number;
  readonly spend?: OdrSpendPolicy;
  readonly maxTotalConcurrent?: number;
  readonly capture?: (cdpEndpoint: string) => Promise<Buffer>;
  readonly createOdrPool?: typeof createOdrCloudBrowserPool;
  readonly onReceipt?: (receipt: OdrReceipt, meta: { readonly runId: string; readonly provider?: string }) => void;
  readonly log?: (line: string) => void;
  /** Optional shared local-Chromium occupancy counter (e.g. active + opening step-level sessions). */
  readonly externalLocalActive?: () => number;
}

export interface HybridBrowserFarmStats {
  readonly localActive: number;
  readonly localCapacity: number;
  readonly odrActive: number;
  readonly odrMaxConcurrent: number;
  readonly pools: OdrPoolStats['pools'];
}

interface RawEnvPoolEntry {
  readonly id?: string;
  readonly providerId?: string;
  readonly maxConcurrent?: number;
  readonly priority?: number;
  readonly plan?: string;
  readonly maxUsdMonth?: number;
  readonly spend?: OdrSpendPolicy;
  readonly apiKeyEnv?: string;
  readonly projectIdEnv?: string;
  readonly baseUrl?: string;
  readonly credentials?: {
    readonly apiKey?: string;
    readonly projectId?: string;
  };
}

function positiveNum(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function defaultEnvKeyForProvider(providerId: string): string | undefined {
  if (providerId === 'hyperbrowser') return 'HYPERBROWSER_API_KEY';
  if (providerId === 'browserbase') return 'BROWSERBASE_API_KEY';
  if (providerId === 'steel') return 'STEEL_API_KEY';
  if (providerId === 'kernel') return 'KERNEL_API_KEY';
  return undefined;
}

function defaultSpendForProvider(providerId: string, env: NodeJS.ProcessEnv): OdrSpendPolicy {
  const explicitMode = env.QA_ARMY_ODR_SPEND_MODE?.trim().toLowerCase();
  const maxUsd = positiveNum(env.QA_ARMY_ODR_SESSION_MAX_USD, DEFAULT_ODR_SESSION_MAX_USD);
  if (explicitMode === 'budget') return { mode: 'budget', max_usd: maxUsd };
  if (explicitMode === 'free-only') return { mode: 'free-only' };
  // Hyperbrowser (startup plan) and Kernel free credits carry `overage: bills` in ODR's registry,
  // which requires a bounded budget spend policy + max_usd_month ceiling.
  if (providerId === 'hyperbrowser' || providerId === 'kernel') {
    return { mode: 'budget', max_usd: maxUsd };
  }
  return { mode: 'free-only' };
}

/**
 * Resolves ODR cloud browser spillover pools from `QA_ARMY_ODR_BROWSER_POOLS` JSON or individual
 * vendor API key env vars (`BROWSERBASE_API_KEY`, `STEEL_API_KEY`, `KERNEL_API_KEY`, `HYPERBROWSER_API_KEY`).
 * Entries missing credentials or naming deferred providers (like `cloudflare-browser-rendering`) are skipped safely.
 */
export function resolveOdrPoolsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  log: (line: string) => void = console.warn,
): OdrCloudPoolEntry[] {
  const maxUsdMonth = positiveNum(env.QA_ARMY_ODR_MAX_USD_MONTH, DEFAULT_ODR_MAX_USD_MONTH);
  const rawJson = env.QA_ARMY_ODR_BROWSER_POOLS?.trim();
  if (rawJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch (error) {
      throw new Error(`Invalid QA_ARMY_ODR_BROWSER_POOLS JSON: ${(error as Error).message}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error('QA_ARMY_ODR_BROWSER_POOLS must be a JSON array');
    }
    const out: OdrCloudPoolEntry[] = [];
    for (const [idx, raw] of (parsed as RawEnvPoolEntry[]).entries()) {
      const providerId = typeof raw?.providerId === 'string' ? raw.providerId.trim().toLowerCase() : '';
      if (providerId === 'cloudflare-browser-rendering') {
        log('qa-army hybrid-browser: skipping cloudflare-browser-rendering (deferred until WS header auth + provider_api closure land in open-device-router)');
        continue;
      }
      if (providerId !== 'hyperbrowser' && providerId !== 'browserbase' && providerId !== 'steel' && providerId !== 'kernel') {
        log(`qa-army hybrid-browser: skipping unsupported ODR pool provider "${providerId || 'unknown'}" at index ${idx}`);
        continue;
      }
      const fallbackEnvKey = raw.apiKeyEnv?.trim() || defaultEnvKeyForProvider(providerId);
      const apiKey = raw.credentials?.apiKey?.trim() || (fallbackEnvKey ? env[fallbackEnvKey]?.trim() : undefined) || '';
      if (!apiKey) {
        log(`qa-army hybrid-browser: skipping ODR pool "${raw.id ?? providerId}" (no API key present)`);
        continue;
      }
      const projectId = providerId === 'browserbase'
        ? raw.credentials?.projectId?.trim() || (raw.projectIdEnv ? env[raw.projectIdEnv]?.trim() : undefined) || env.BROWSERBASE_PROJECT_ID?.trim()
        : undefined;
      const spend = raw.spend ?? defaultSpendForProvider(providerId, env);
      out.push({
        ...(raw.id ? { id: raw.id } : { id: `${providerId}-${idx + 1}` }),
        providerId,
        credentials: { apiKey, ...(projectId ? { projectId } : {}) },
        ...(Number.isSafeInteger(raw.maxConcurrent) && raw.maxConcurrent! >= 1 ? { maxConcurrent: raw.maxConcurrent } : {}),
        ...(Number.isSafeInteger(raw.priority) ? { priority: raw.priority } : {}),
        ...(raw.plan ? { plan: raw.plan } : {}),
        ...(spend.mode === 'budget' ? { maxUsdMonth: raw.maxUsdMonth ?? maxUsdMonth } : {}),
        spend,
        ...(raw.baseUrl ? { baseUrl: raw.baseUrl } : {}),
      });
    }
    return out;
  }

  const out: OdrCloudPoolEntry[] = [];
  const bbKey = env.BROWSERBASE_API_KEY?.trim();
  if (bbKey) {
    const bbProjectId = env.BROWSERBASE_PROJECT_ID?.trim();
    out.push({
      id: 'browserbase-free',
      providerId: 'browserbase',
      priority: 1,
      maxConcurrent: 3,
      spend: defaultSpendForProvider('browserbase', env),
      credentials: { apiKey: bbKey, ...(bbProjectId ? { projectId: bbProjectId } : {}) },
    });
  }
  const steelKey = env.STEEL_API_KEY?.trim();
  if (steelKey) {
    out.push({
      id: 'steel-free',
      providerId: 'steel',
      priority: 2,
      maxConcurrent: 10,
      spend: defaultSpendForProvider('steel', env),
      credentials: { apiKey: steelKey },
    });
  }
  const kernelKey = env.KERNEL_API_KEY?.trim();
  if (kernelKey) {
    const kernelSpend = defaultSpendForProvider('kernel', env);
    out.push({
      id: 'kernel-free',
      providerId: 'kernel',
      priority: 3,
      maxConcurrent: 5,
      spend: kernelSpend,
      ...(kernelSpend.mode === 'budget' ? { maxUsdMonth } : {}),
      credentials: { apiKey: kernelKey },
    });
  }
  const hbKey = env.HYPERBROWSER_API_KEY?.trim();
  if (hbKey) {
    const hbSpend = defaultSpendForProvider('hyperbrowser', env);
    out.push({
      id: 'hyperbrowser-primary',
      providerId: 'hyperbrowser',
      priority: env.QA_ARMY_ODR_PREFER_HYPERBROWSER === 'true' ? 1 : 10,
      maxConcurrent: Math.max(1, Math.floor(positiveNum(env.QA_ARMY_HYPERBROWSER_MAX_CONCURRENT, 25))),
      plan: 'startup',
      spend: hbSpend,
      ...(hbSpend.mode === 'budget' ? { maxUsdMonth } : {}),
      credentials: { apiKey: hbKey },
    });
  }
  return out;
}

export function resolveLocalBrowserSlots(
  options: Pick<HybridBrowserFarmOptions, 'localSlots' | 'deviceSlots'>,
  env: NodeJS.ProcessEnv,
  hasSpilloverPools: boolean,
): number {
  if (typeof options.localSlots === 'number' && Number.isFinite(options.localSlots)) {
    return Math.max(0, Math.floor(options.localSlots));
  }
  const rawLocal = env.LOCAL_CHROMIUM_CONCURRENCY?.trim();
  if (rawLocal !== undefined && rawLocal !== '') {
    const parsed = Number(rawLocal);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`Invalid LOCAL_CHROMIUM_CONCURRENCY: ${rawLocal}`);
    }
    return Math.max(0, Math.min(50, Math.floor(parsed)));
  }
  const raw = env.QA_ARMY_LOCAL_BROWSER_SLOTS?.trim();
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`Invalid QA_ARMY_LOCAL_BROWSER_SLOTS: ${raw}`);
    }
    return Math.max(0, Math.min(50, Math.floor(parsed)));
  }
  if (hasSpilloverPools) {
    return DEFAULT_LOCAL_SLOTS_WITH_SPILLOVER;
  }
  return Math.max(1, Math.floor(options.deviceSlots ?? 6));
}

export function resolveOdrRemoteBrowserSlots(
  options: Pick<HybridBrowserFarmOptions, 'odrRemoteSlots' | 'maxRemoteConcurrent'>,
  env: NodeJS.ProcessEnv,
): number | undefined {
  const explicit = options.maxRemoteConcurrent ?? options.odrRemoteSlots;
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    return Math.max(0, Math.min(50, Math.floor(explicit)));
  }
  const raw = env.ODR_REMOTE_CDP_CONCURRENCY?.trim();
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`Invalid ODR_REMOTE_CDP_CONCURRENCY: ${raw}`);
    }
    return Math.max(0, Math.min(50, Math.floor(parsed)));
  }
  return undefined;
}

export class HybridBrowserFarm implements DeviceFarm {
  readonly name = 'hybrid-browser';
  readonly localCapacity: number;
  readonly odrRemoteCapacity: number | undefined;
  readonly spilloverEnabled: boolean;

  readonly #local: LocalChromiumFarm;
  readonly #options: HybridBrowserFarmOptions;
  readonly #poolsConfig: readonly OdrCloudPoolEntry[];
  readonly #env: NodeJS.ProcessEnv;
  readonly #log: (line: string) => void;
  readonly #localActive = new Set<string>();
  readonly #assignments = new Map<string, 'local' | 'odr'>();
  readonly #odrDevices = new Map<string, FarmDevice>();
  #poolPromise: Promise<OdrCloudBrowserPool | null> | null = null;
  #externalLocalActive?: () => number;

  constructor(options: HybridBrowserFarmOptions) {
    this.#options = options;
    this.#env = options.env ?? process.env;
    this.#log = options.log ?? ((line: string) => console.warn(line));
    this.#externalLocalActive = options.externalLocalActive;
    this.#local = new LocalChromiumFarm({
      projectDir: options.projectDir,
      evidence: options.evidence,
      workDir: options.workDir,
      ...(options.ffmpeg ? { ffmpeg: options.ffmpeg } : {}),
      ...(options.resolvePreviewHeaders ? { resolvePreviewHeaders: options.resolvePreviewHeaders } : {}),
      ...(options.guardEnv ? { guardEnv: options.guardEnv } : {}),
    });
    this.#poolsConfig = options.providerPools ?? resolveOdrPoolsFromEnv(this.#env, this.#log);
    const envSpillover = this.#env.QA_ARMY_ODR_SPILLOVER_ENABLED?.trim().toLowerCase();
    const explicitSpillover = options.spilloverEnabled !== undefined
      ? options.spilloverEnabled
      : envSpillover === 'true' || envSpillover === '1'
        ? true
        : envSpillover === 'false' || envSpillover === '0'
          ? false
          : undefined;
    const remoteSlots = resolveOdrRemoteBrowserSlots(options, this.#env);
    this.odrRemoteCapacity = remoteSlots;
    const wantsSpillover = explicitSpillover ?? (remoteSlots === 0 ? false : true);
    this.spilloverEnabled = wantsSpillover && this.#poolsConfig.length > 0;
    this.localCapacity = resolveLocalBrowserSlots(options, this.#env, this.spilloverEnabled);
  }

  get localActiveCount(): number {
    return this.#localActive.size;
  }

  setExternalLocalActive(counter: (() => number) | undefined): void {
    this.#externalLocalActive = counter;
  }

  /** Non-blocking local semaphore acquire (`< 1ms`). Returns `false` immediately when local slots are busy. */
  tryAcquireLocal(runId: string): boolean {
    if (this.#localActive.has(runId)) return true;
    const external = Math.max(0, this.#externalLocalActive?.() ?? 0);
    if (this.#localActive.size + external >= this.localCapacity) return false;
    this.#localActive.add(runId);
    return true;
  }

  async #getOdrPool(): Promise<OdrCloudBrowserPool | null> {
    if (!this.spilloverEnabled || this.#poolsConfig.length === 0) return null;
    if (!this.#poolPromise) {
      const factory = this.#options.createOdrPool ?? createOdrCloudBrowserPool;
      const minutes = Math.max(1, Math.round(this.#options.minutes ?? positiveNum(this.#env.QA_ARMY_ODR_MINUTES, DEFAULT_ODR_MINUTES)));
      const configuredRemoteCap = this.odrRemoteCapacity !== undefined && this.odrRemoteCapacity > 0
        ? this.odrRemoteCapacity
        : undefined;
      const maxTotalConcurrent = this.#options.maxTotalConcurrent
        ?? configuredRemoteCap
        ?? (this.#options.deviceSlots ? Math.max(1, this.#options.deviceSlots) : 50);
      this.#poolPromise = factory({
        providerPools: this.#poolsConfig,
        scratchPath: join(this.#options.workDir, 'odr-pool'),
        tenant: 'prcheck',
        minutes,
        spend: this.#options.spend ?? { mode: 'free-only' },
        maxTotalConcurrent,
        ...(this.#options.capture ? { capture: this.#options.capture } : {}),
        onReceipt: (receipt) => {
          this.#log(JSON.stringify({
            event: 'odr_lease_receipt',
            leaseId: receipt.id,
            provider: receipt.route?.provider ?? null,
            closureStatus: receipt.closure?.status ?? 'unknown',
            usdReserved: receipt.route?.usd_reserved ?? 0,
          }));
          this.#options.onReceipt?.(receipt, { runId: receipt.id, provider: receipt.route?.provider });
        },
      }).catch((err) => {
        this.#poolPromise = null;
        throw err;
      });
    }
    return this.#poolPromise;
  }

  async preflight(): Promise<void> {
    await this.#local.preflight();
    if (this.spilloverEnabled) {
      await this.#getOdrPool();
    }
  }

  async prepare(job: RunJob, build: FetchedBuild): Promise<FarmSession> {
    // Idempotent: clear any prior local slot, runner pgid, or ODR lease for this runId before starting.
    await this.sweep(job.runId);
    if (job.platform !== 'web') {
      throw new EngineError('PLATFORM_UNSUPPORTED', `The Web lane runs web tests only (this one is ${job.platform})`, { stage: 'dispatch' });
    }
    if (!job.targetUrl) {
      throw new EngineError('TARGET_URL_MISSING', 'The run has no target URL, so the Web lane has nothing to open', { stage: 'dispatch' });
    }

    const decisionStartMs = Date.now();
    if (this.tryAcquireLocal(job.runId)) {
      this.#assignments.set(job.runId, 'local');
      try {
        const session = await this.#local.prepare(job, build);
        this.#log(JSON.stringify({
          event: 'hybrid_browser_slot_acquired',
          runId: job.runId,
          lane: 'local-chromium',
          localActive: this.#localActive.size,
          localCapacity: this.localCapacity,
          decisionMs: Date.now() - decisionStartMs,
        }));
        const viewport = viewportFromRunJob(job);
        return {
          ...session,
          env: viewport ? { ...session.env, QAARMY_VIEWPORT: webViewportEnv(viewport) } : session.env,
          liveView: {
            provider: 'local-chromium',
            ...session.liveView,
            ...(viewport ? { viewport } : {}),
          },
        };
      } catch (error) {
        this.#localActive.delete(job.runId);
        this.#assignments.delete(job.runId);
        throw error;
      }
    }

    const decisionMs = Date.now() - decisionStartMs;
    const pool = await this.#getOdrPool();
    if (!pool) {
      throw new EngineError(
        'DEVICE_BUSY',
        `All ${this.localCapacity} local browser slots are busy and no ODR spillover pool is configured`,
        { stage: 'dispatch', retryable: true },
      );
    }

    const acquireStartMs = Date.now();
    let acquired;
    try {
      acquired = await pool.acquireSlot(job.runId, { targetName: WEB_TARGET });
    } catch (error) {
      throw new EngineError(
        'DEVICE_UNAVAILABLE',
        `ODR spillover browser pool could not allocate a slot: ${(error as Error).message}`,
        { stage: 'dispatch', retryable: true },
      );
    }

    this.#assignments.set(job.runId, 'odr');
    try {
      const bypassSecret = await resolveValidatedVercelBypassSecret(this.#options.resolvePreviewHeaders, {
        runId: job.runId,
        teamId: job.teamId,
        projectId: job.projectId,
        targetUrl: job.targetUrl,
      });
      const device: FarmDevice = {
        provider: acquired.provider,
        name: `Remote Chromium (${acquired.poolId})`,
        os: 'Linux (cloud)',
        kind: 'real',
      };
      this.#odrDevices.set(job.runId, device);
      const stats = pool.stats();
      this.#log(JSON.stringify({
        event: 'hybrid_browser_slot_acquired',
        runId: job.runId,
        lane: 'odr-spillover',
        provider: acquired.provider,
        poolId: acquired.poolId,
        localActive: this.#localActive.size,
        localCapacity: this.localCapacity,
        odrActive: stats.totalActive,
        decisionMs,
        acquireMs: Date.now() - acquireStartMs,
      }));
      const liveProvider =
        acquired.provider === 'hyperbrowser' || acquired.provider === 'kernel' || acquired.provider === 'browserbase' || acquired.provider === 'steel'
          ? acquired.provider
          : 'local-chromium';
      const viewport = viewportFromRunJob(job);
      return {
        target: WEB_TARGET,
        env: {
          QAARMY_TARGET_URL: job.targetUrl,
          QAARMY_CDP_ENDPOINT: acquired.lease.cdpEndpoint,
          ...(viewport ? { QAARMY_VIEWPORT: webViewportEnv(viewport) } : {}),
          ...(bypassSecret ? { QAARMY_VERCEL_BYPASS_SECRET: bypassSecret } : {}),
        },
        device,
        appRef: job.targetUrl,
        liveView: {
          provider: liveProvider,
          sessionId: acquired.lease.id,
          ...(acquired.liveViewUrl ? { url: acquired.liveViewUrl } : {}),
          ...(viewport ? { viewport } : {}),
        },
      };
    } catch (error) {
      this.#assignments.delete(job.runId);
      this.#odrDevices.delete(job.runId);
      await pool.sweepRun(job.runId).catch(() => {});
      throw error;
    }
  }

  async collect(job: RunJob, input: FarmCollectInput): Promise<FarmDevice | void> {
    await this.#local.collect(job, input);
    return this.#odrDevices.get(job.runId);
  }

  async sweepRunnerProcesses(runId: string): Promise<void> {
    await this.#local.sweepRunnerProcesses(runId);
  }

  async sweep(runId: string): Promise<void> {
    const assignment = this.#assignments.get(runId);
    this.#assignments.delete(runId);
    this.#odrDevices.delete(runId);
    this.#localActive.delete(runId);

    let firstError: unknown;
    try {
      await this.#local.sweep(runId);
    } catch (error) {
      firstError ??= error;
    }

    if (this.spilloverEnabled && assignment !== 'local') {
      try {
        const pool = await this.#getOdrPool();
        await pool?.sweepRun(runId);
      } catch (error) {
        firstError ??= error;
      }
    }

    if (firstError !== undefined) {
      throw firstError;
    }
  }

  scrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return Object.fromEntries(
      Object.entries(env).filter(([key]) => !SCRUBBED_KEYS.has(key) && !key.startsWith('QA_ARMY_USER_')),
    );
  }

  async stats(): Promise<HybridBrowserFarmStats> {
    const pool = this.spilloverEnabled && this.#poolPromise ? await this.#poolPromise.catch(() => null) : null;
    const poolStats = pool?.stats();
    const external = Math.max(0, this.#externalLocalActive?.() ?? 0);
    return {
      localActive: this.#localActive.size + external,
      localCapacity: this.localCapacity,
      odrActive: poolStats?.totalActive ?? 0,
      odrMaxConcurrent: poolStats?.maxTotalConcurrent ?? (this.spilloverEnabled ? (this.odrRemoteCapacity ?? 0) : 0),
      pools: poolStats?.pools ?? [],
    };
  }
}
