// SPDX-License-Identifier: MIT
// Worker-local Chromium session manager built on `@qa-army/runner/local-chromium`
// (`DevToolsActivePort` `ws://127.0.0.1:<port>/devtools/browser/<uuid>`, `--odr-local-reservation=<id>`,
// and PGID ownership verification).
//
// Owns one continuous Playwright persistent context, video recording (`recordingStartEpochMs`),
// `console.ndjson`, `network.ndjson`, and `startPageLiveFramePublisher` across all steps in a Run —
// including mid-run `e2e -> Midscene` handoffs — so `ReplayBar.svelte` keeps one unbroken `replayOffsetMs` timeline.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { arch, hostname, platform } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  acquireBrowser as defaultAcquireBrowser,
  recoverBrowser as defaultRecoverBrowser,
  sweepAttemptOdr as defaultSweepAttemptOdr,
  type LocalChromiumOdrSession,
} from '@qa-army/runner/local-chromium';
import { chromium, type Browser, type BrowserContext, type Page } from '@qa-army/runner/midscene';
import { attachPerfMemorySensor } from '@qa-army/runner/perf-memory-sensor';
import { parse } from 'tldts';
import { EngineError, type RunJob } from '../../runs/engine.ts';
import { type EvidenceStore, redactLogLine } from '../../runs/evidence.ts';
import { liveViewHiddenFor, resolveEffectiveCapturePolicy, type TestUser } from '../../runs/e2e/device-engine.ts';
import { BUG_CANDIDATES_FILE, CONSOLE_NDJSON_FILE, NETWORK_NDJSON_FILE, STEP_TELEMETRY_FILE, VIDEO_FILE } from '../../runs/e2e/evidence.ts';
import { emailPatterns, scrubText as scrubPatternText, secretPatterns } from '../../runs/e2e/substeps.ts';
import { pushNewest, startLiveActivityPublisher } from '../../runs/live-activity.ts';
import { startPageLiveFramePublisher } from '../../runs/live-frame.ts';
import {
  assertSafeSessionHandle,
  type FinalizedSessionArtifacts,
  type ResolvedSessionEndpoint,
  type SessionEndpointResolver,
  type SessionHandle,
} from '../../runs/session-handle.ts';
import { screenshotReplayFilter, viewportFromRunJob } from '../../runs/web-viewport.ts';
import {
  resolveValidatedVercelBypassSecret,
  WEB_RECORDING_FILE,
  type PreviewHeaderResolver,
} from './farm.ts';

const execFileAsync = promisify(execFile);

const MAX_CONSOLE_RECORDS = 2_000;
const MAX_NETWORK_RECORDS = 4_000;
const DEFAULT_VIEWPORT = { width: 1440, height: 900 } as const;

export interface LocalChromiumSessionManagerOptions {
  readonly workDir: string;
  readonly evidence: EvidenceStore;
  /** Worker identity suffix used to form `stickyTaskQueue = "qaarmy-session-<workerId>"`. */
  readonly workerId?: string;
  readonly ffmpeg?: string;
  readonly resolvePreviewHeaders?: PreviewHeaderResolver;
  readonly acquireBrowser?: typeof defaultAcquireBrowser;
  readonly recoverBrowser?: typeof defaultRecoverBrowser;
  readonly sweepAttemptOdr?: typeof defaultSweepAttemptOdr;
  readonly launcher?: Pick<typeof chromium, 'connectOverCDP'>;
  readonly startLiveFramePublisher?: typeof startPageLiveFramePublisher;
  readonly now?: () => number;
}

export interface OpenLocalChromiumSessionInput {
  readonly job: RunJob;
  readonly lane?: 'real' | 'mock';
  readonly attemptId?: string;
  readonly disableVideo?: boolean;
  readonly hideLiveView?: boolean;
  /** Sends all of this browser's traffic through this proxy. */
  readonly proxyServer?: string;
  readonly secrets?: readonly (string | undefined)[];
  readonly user?: Pick<TestUser, 'email' | 'password' | 'otp'>;
}

export interface FinalizeSessionOptions {
  readonly status?: 'ok' | 'error' | 'cancelled';
  /** 'after': return once the browser is closed and its slot is free, and save the recording in the background. `disposeAll` waits for it. */
  readonly recording?: 'before' | 'after';
  readonly signal?: AbortSignal;
}

interface ActiveLocalSession {
  readonly handle: SessionHandle;
  readonly job: RunJob;
  readonly sessionRoot: string;
  readonly videoDir: string;
  readonly cdpEndpoint: string;
  readonly vercelBypassSecret?: string;
  readonly extraHTTPHeaders?: Readonly<Record<string, string>>;
  readonly odrSession: LocalChromiumOdrSession;
  readonly disableVideo: boolean;
  readonly secrets: (string | undefined)[];
  hostContext?: BrowserContext;
  cdpBrowser?: Browser;
  livePage?: Page;
  livePublisher?: { stop(): Promise<void> };
  activityPublisher?: { stop(): Promise<void> };
  readonly consoleLines: string[];
  readonly networkLines: string[];
  readonly fallbackFrames: Buffer[];
  /** Watches each step for the site's own faults: uncaught errors, server errors, slow or unstable pages. */
  sensor?: Awaited<ReturnType<typeof attachPerfMemorySensor>>;
  /** Saves the logs every LOG_FLUSH_MS while the session runs, so a worker that dies mid-Run still leaves them. */
  logFlush?: ReturnType<typeof setInterval>;
  /** The record counts last saved, so an unchanged log isn't written again. */
  logsSaved?: { console: number; network: number };
  finalizing?: Promise<FinalizedSessionArtifacts>;
  finalized?: FinalizedSessionArtifacts;
}

/** What a step sensor may take. A page that hangs must not hold the step with it. */
const SENSOR_TIMEOUT_MS = 2_000;
const PUBLISHER_STOP_TIMEOUT_MS = 3_000;

async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); })]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** The site's own hosts, its API's included. A fault on somebody else's host is not this site's bug. */
function sameSite(url: string, targetOrigin: string): boolean {
  const own = parse(targetOrigin, { allowPrivateDomains: true });
  const other = parse(url, { allowPrivateDomains: true });
  return other.hostname !== null && (other.hostname === own.hostname || (own.domain !== null && other.domain === own.domain));
}

/** How often a running session saves its console and network logs. */
const LOG_FLUSH_MS = 15_000;
/** Each log upload is tried this many times, waiting 250 ms then 1 s between tries. */
const LOG_PUT_DELAYS_MS = [250, 1_000] as const;

function sanitizeWorkerId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return cleaned || `w-${process.pid}`;
}

function scrubText(value: string, secrets: readonly (string | undefined)[]): string {
  let out = value;
  for (const secret of secrets) {
    if (secret && secret.length > 0) out = out.replaceAll(secret, '[REDACTED]');
  }
  const patterns = [
    ...secretPatterns(secrets),
    ...secrets.flatMap((secret) => (secret && secret.includes('@') ? emailPatterns(secret) : [])),
  ];
  if (patterns.length > 0) {
    out = scrubPatternText(out, patterns);
  }
  return out.slice(0, 1_000);
}

function safePathUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '';
  }
}

function pickActivePage(context: BrowserContext | undefined): Page | null {
  if (!context || typeof context.pages !== 'function') return null;
  const pages = context.pages();
  for (let i = pages.length - 1; i >= 0; i -= 1) {
    const candidate = pages[i];
    if (candidate && (typeof candidate.isClosed !== 'function' || !candidate.isClosed())) {
      return candidate;
    }
  }
  return null;
}

export class LocalChromiumSessionManager implements SessionEndpointResolver {
  readonly workerId: string;
  readonly stickyTaskQueue: string;

  readonly #o: LocalChromiumSessionManagerOptions;
  readonly #byEndpointRef = new Map<string, ActiveLocalSession>();
  readonly #bySessionId = new Map<string, ActiveLocalSession>();
  readonly #finalizedBySessionId = new Map<string, FinalizedSessionArtifacts>();
  /** Recordings of closed sessions still being saved, one after the other. */
  #recordings: Promise<void> = Promise.resolve();
  readonly #now: () => number;

  constructor(options: LocalChromiumSessionManagerOptions) {
    this.#o = options;
    this.workerId = sanitizeWorkerId(options.workerId ?? `${hostname()}-${process.pid}`);
    this.stickyTaskQueue = `qaarmy-session-${this.workerId}`;
    this.#now = options.now ?? (() => Date.now());
  }

  activeSessionCount(): number {
    return this.#bySessionId.size;
  }

  /**
   * Opens one persistent local Chromium session via `packages/runner/local-chromium.js`, starts
   * host-owned continuous recording + console/network debugger streams + live frame publishing,
   * and returns a Temporal-safe `<2 KB` `SessionHandle` with an opaque `endpointRef`.
   */
  async openSession(input: OpenLocalChromiumSessionInput): Promise<SessionHandle> {
    const { job } = input;
    if (job.platform !== 'web') {
      throw new EngineError('PLATFORM_UNSUPPORTED', `LocalChromiumSessionManager supports web runs only (got ${job.platform})`, {
        stage: 'dispatch',
      });
    }
    if (!job.targetUrl) {
      throw new EngineError('TARGET_URL_MISSING', 'The run has no target URL, so local Chromium cannot open a session', {
        stage: 'dispatch',
      });
    }

    let targetOrigin: string;
    try {
      const parsed = new URL(job.targetUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('non-http protocol');
      }
      targetOrigin = parsed.origin;
    } catch {
      throw new EngineError('TARGET_URL_INVALID', `Invalid targetUrl for local Chromium session: ${job.targetUrl.slice(0, 120)}`, {
        stage: 'dispatch',
      });
    }

    const viewport = viewportFromRunJob(job) ?? { ...DEFAULT_VIEWPORT };
    const bypassSecret = await resolveValidatedVercelBypassSecret(this.#o.resolvePreviewHeaders, {
      runId: job.runId,
      teamId: job.teamId,
      projectId: job.projectId,
      targetUrl: job.targetUrl,
    });
    const extraHTTPHeaders = bypassSecret
      ? {
          'x-vercel-protection-bypass': bypassSecret,
          'x-vercel-set-bypass-cookie': 'samesite',
        }
      : undefined;

    const capturePolicy = resolveEffectiveCapturePolicy(job);
    const hideByPolicy = liveViewHiddenFor(capturePolicy);
    const disableVideo = input.disableVideo ?? capturePolicy === 'ENTIRE_ATTEMPT_NO_VIDEO';
    const hideLiveView =
      input.hideLiveView ??
      // Same rule as the device engine: only a Run with no video (explicit or via verify_link) hides Live View.
      hideByPolicy;

    const sessionId = `sess_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const attemptId = input.attemptId ?? sessionId;
    const sessionRoot = join(this.#o.workDir, 'sessions', job.runId, sessionId);
    const videoDir = join(sessionRoot, 'video');
    await mkdir(videoDir, { recursive: true });

    let hostContext: BrowserContext | undefined;
    const recordingStartEpochMs = this.#now();
    const acquireFn = this.#o.acquireBrowser ?? defaultAcquireBrowser;

    let odrSession: LocalChromiumOdrSession;
    try {
      odrSession = await acquireFn(
        sessionRoot,
        {
          runId: job.runId,
          attemptId,
          workspaceId: job.teamId,
          projectId: job.projectId,
        },
        {
          viewport,
          ...(!disableVideo ? { recordVideo: { dir: videoDir, size: viewport } } : {}),
          ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
          ...(input.proxyServer ? { proxyServer: input.proxyServer } : {}),
          onContext: (ctx) => {
            hostContext = ctx;
          },
        },
      );
    } catch (error) {
      await rm(sessionRoot, { recursive: true, force: true }).catch(() => {});
      throw new EngineError('LOCAL_CHROMIUM_START_FAILED', (error as Error).message, {
        stage: 'setup',
        retryable: true,
      });
    }

    const leaseId = odrSession.id;
    const cdpEndpoint = odrSession.handle().cdpEndpoint;
    const endpointRef = `local-chromium:${leaseId}`;
    const secrets = [
      ...(input.secrets ?? []),
      input.user?.password,
      input.user?.otp,
      input.user?.email,
      job.disposableInbox?.address,
      bypassSecret,
      cdpEndpoint,
    ];

    let cdpBrowser: Browser | undefined;
    try {
      if (!hostContext) {
        const launcher = this.#o.launcher ?? chromium;
        cdpBrowser = await launcher.connectOverCDP(cdpEndpoint);
        hostContext = cdpBrowser.contexts()[0];
      }
      let livePage = pickActivePage(hostContext) ?? undefined;
      if (!livePage && hostContext && typeof hostContext.newPage === 'function') {
        livePage = await hostContext.newPage();
      }

      const handle = assertSafeSessionHandle({
        sessionId,
        leaseId,
        runId: job.runId,
        teamId: job.teamId,
        lane: input.lane ?? 'real',
        stickyTaskQueue: this.stickyTaskQueue,
        endpointRef,
        provider: 'local-chromium',
        device: {
          provider: 'OpenDeviceRouter (local Chromium)',
          name: 'Chromium',
          os: `${platform()} ${arch()}`,
          kind: 'browser',
        },
        viewport,
        recordingStartEpochMs,
        targetOrigin,
      });

      const entry: ActiveLocalSession = {
        handle,
        job,
        sessionRoot,
        videoDir,
        cdpEndpoint,
        ...(bypassSecret ? { vercelBypassSecret: bypassSecret } : {}),
        ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        odrSession,
        disableVideo,
        secrets,
        hostContext,
        cdpBrowser,
        livePage,
        consoleLines: [],
        networkLines: [],
        fallbackFrames: [],
      };

      if (hostContext) {
        this.#attachDebuggerListeners(entry, hostContext);
        entry.sensor = await within(attachPerfMemorySensor({
          context: hostContext,
          getPage: () => this.getLivePage(sessionId),
          redactText: (text) => scrubText(redactLogLine(text), secrets),
          safePathUrl,
          startedAtMs: recordingStartEpochMs,
          ...(job.projectId ? { projectId: job.projectId } : {}),
        }), SENSOR_TIMEOUT_MS);
        entry.logFlush = setInterval(() => { void this.#saveLogs(entry, false); }, LOG_FLUSH_MS);
        entry.logFlush.unref?.();
      }
      if (!hideLiveView && livePage) {
        const startPublisher = this.#o.startLiveFramePublisher ?? startPageLiveFramePublisher;
        entry.livePublisher = await startPublisher({
          context: hostContext as unknown as Parameters<typeof startPageLiveFramePublisher>[0]['context'],
          page: livePage as unknown as Parameters<typeof startPageLiveFramePublisher>[0]['page'],
          evidence: this.#o.evidence,
          teamId: job.teamId,
          runId: job.runId,
          attempt: 1,
          maxWidth: viewport.width,
          maxHeight: viewport.height,
        });
      }

      if (!hideLiveView) {
        entry.activityPublisher = startLiveActivityPublisher({
          read: () => ({ console: entry.consoleLines, network: entry.networkLines }),
          evidence: this.#o.evidence,
          teamId: job.teamId,
          runId: job.runId,
        });
      }

      this.#byEndpointRef.set(endpointRef, entry);
      this.#bySessionId.set(sessionId, entry);
      return handle;
    } catch (error) {
      await cdpBrowser?.close().catch(() => {});
      await odrSession.release('error').catch(() => {});
      await rm(sessionRoot, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  /** Values the Run was given after the session opened: kept out of its console and network records from here on. */
  addSecrets(sessionId: string, values: readonly string[]): void {
    const secrets = this.#bySessionId.get(sessionId)?.secrets;
    secrets?.push(...values.filter((value) => !secrets.includes(value)));
  }

  /** Resolves an opaque `endpointRef` from the worker-local lease table without exposing it in Temporal history. */
  resolveEndpoint(endpointRef: string): ResolvedSessionEndpoint {
    const entry = this.#byEndpointRef.get(endpointRef);
    if (!entry) {
      throw new EngineError('SESSION_ENDPOINT_NOT_FOUND', `No active local Chromium session registered for endpointRef "${endpointRef}"`, {
        stage: 'execute',
        retryable: true,
      });
    }
    return {
      cdpEndpoint: entry.cdpEndpoint,
      ...(entry.vercelBypassSecret ? { vercelBypassSecret: entry.vercelBypassSecret } : {}),
      ...(entry.extraHTTPHeaders ? { extraHTTPHeaders: entry.extraHTTPHeaders } : {}),
    };
  }

  /** Returns the active non-closed live Playwright `Page` for this session, or `null` if unavailable. */
  getLivePage(sessionIdOrEndpointRef: string): Page | null {
    const entry = this.#lookup(sessionIdOrEndpointRef);
    if (!entry) return null;
    const active = pickActivePage(entry.hostContext);
    if (active) {
      entry.livePage = active;
      return active;
    }
    if (entry.livePage && (typeof entry.livePage.isClosed !== 'function' || !entry.livePage.isClosed())) {
      return entry.livePage;
    }
    return null;
  }

  /** Returns the host-owned `BrowserContext` for this session, or `null` if unavailable. */
  getLiveContext(sessionIdOrEndpointRef: string): BrowserContext | null {
    return this.#lookup(sessionIdOrEndpointRef)?.hostContext ?? null;
  }

  /**
   * Starts watching one step. Call the returned function when the step ends: what the site did wrong in between is
   * kept for bug-candidates.json. It never throws and never fails a step.
   */
  async watchStep(
    sessionId: string,
    step: { readonly stepId: string; readonly stepOrdinal: number; readonly title: string; readonly isProtectedAccount?: boolean },
  ): Promise<() => Promise<void>> {
    const entry = this.#lookup(sessionId);
    const sensor = entry?.sensor;
    if (!entry || !sensor) return async () => {};
    const sequence = (lines: readonly string[]) => (lines.length > 0 ? (JSON.parse(lines.at(-1)!) as { sequence: number }).sequence : 0);
    const consoleSeq = sequence(entry.consoleLines);
    const networkSeq = sequence(entry.networkLines);
    const replayOffsetMs = Math.max(0, this.#now() - entry.handle.recordingStartEpochMs);
    const begun = await within(sensor.beginStep({ consoleSeq, networkSeq }), SENSOR_TIMEOUT_MS);
    return async () => {
      if (!begun) return;
      try {
        const actionWindow = (await within(sensor.endActionWindow(), SENSOR_TIMEOUT_MS)) ?? { endedAt: this.#now(), endMetrics: undefined, browserPerf: { events: [], longTasks: [], loafs: [], shifts: [] } };
        const origin = entry.handle.targetOrigin;
        type Row = { sequence: number; monotonic_ms: number; kind: string; correlation: { request_id?: string }; payload: Record<string, unknown> };
        const rows = (lines: readonly string[]) => lines.map((line) => JSON.parse(line) as Row);
        await sensor.endStep(begun, {
          stepId: step.stepId,
          stepSequence: step.stepOrdinal,
          stepLabel: scrubText(step.title, entry.secrets),
          // The verdict of a check files its own bug when the Run ends, so the sensor reports only what it saw itself.
          status: 'passed',
          observed: '',
          observedUrl: this.getLivePage(sessionId)?.url() ?? origin,
          replayOffsetMs,
          // A console line can be a tracker or a refused sign-in probe. An uncaught error is the page breaking.
          consoleLogs: rows(entry.consoleLines)
            .filter((row) => row.payload.source === 'pageerror')
            .map((row) => ({ sequence: row.sequence, monotonicMs: row.monotonic_ms, payload: row.payload })),
          networkLogs: rows(entry.networkLines)
            .filter((row) => sameSite(String(row.payload.url ?? ''), origin))
            .map((row) => ({ sequence: row.sequence, requestId: row.correlation.request_id ?? '', monotonicMs: row.monotonic_ms, kind: row.kind, payload: row.payload })),
          actionWindow,
          isLlmOrchestrated: true,
          ...(step.isProtectedAccount ? { isProtectedAccount: true } : {}),
        });
      } catch (error) {
        console.warn(`qa-army-platform worker: run ${entry.job.runId}: step ${step.stepOrdinal} was not watched for bugs: ${String(error).slice(0, 200)}`);
      }
    };
  }

  /** Records a PNG screenshot frame as a fallback if continuous WebM recording is unavailable. */
  recordFallbackFrame(sessionIdOrEndpointRef: string, pngBytes: Buffer): void {
    const entry = this.#lookup(sessionIdOrEndpointRef);
    if (!entry || entry.disableVideo || pngBytes.byteLength === 0) return;
    if (entry.fallbackFrames.length < 120) {
      entry.fallbackFrames.push(Buffer.from(pngBytes));
    }
  }

  /**
   * Stops host-owned live view, uploads continuous `console.ndjson` and `network.ndjson`,
   * closes and verifies ODR local Chromium closure, transcodes the single continuous WebM recording
   * into `video.mp4`, and removes the lease. Idempotent across retries.
   */
  async finalizeSession(
    sessionOrId: SessionHandle | string,
    options: FinalizeSessionOptions = {},
  ): Promise<FinalizedSessionArtifacts> {
    const key = typeof sessionOrId === 'string' ? sessionOrId : sessionOrId.sessionId;
    const cached = this.#finalizedBySessionId.get(key);
    if (cached) return cached;

    const entry =
      this.#lookup(key) ??
      (typeof sessionOrId !== 'string' ? this.#lookup(sessionOrId.endpointRef) : undefined);

    if (!entry) {
      const recordingStartEpochMs =
        typeof sessionOrId === 'string' ? this.#now() : sessionOrId.recordingStartEpochMs;
      return {
        sessionId: typeof sessionOrId === 'string' ? sessionOrId : sessionOrId.sessionId,
        leaseId: typeof sessionOrId === 'string' ? '' : sessionOrId.leaseId,
        recordingStartEpochMs,
        durationMs: 0,
        closureVerified: true,
      };
    }

    if (entry.finalizing) return entry.finalizing;

    entry.finalizing = this.#doFinalize(entry, options);
    return entry.finalizing;
  }

  /**
   * Sweeps an active or orphaned local Chromium session by `sessionId`, `endpointRef`, `leaseId`, or `runId`.
   * Safe to call in `CancellationScope.nonCancellable` cleanup paths and after worker crashes.
   */
  async sweepSession(sessionOrRunId: string): Promise<void> {
    const matching = new Set<ActiveLocalSession>();
    const direct = this.#lookup(sessionOrRunId);
    if (direct) matching.add(direct);
    for (const entry of this.#bySessionId.values()) {
      if (
        entry.handle.runId === sessionOrRunId ||
        entry.handle.leaseId === sessionOrRunId ||
        entry.handle.sessionId === sessionOrRunId ||
        entry.handle.endpointRef === sessionOrRunId
      ) {
        matching.add(entry);
      }
    }
    for (const entry of matching) {
      await this.finalizeSession(entry.handle, { status: 'cancelled' }).catch(() => {});
    }

    // Also recover any orphaned on-disk session folders for this runId left behind by a crashed worker.
    const runSessionsDir = join(this.#o.workDir, 'sessions', sessionOrRunId);
    // A closed session whose recording is still being saved is not an orphan.
    if (existsSync(runSessionsDir)) await this.recordingsSaved();
    const dirs = await readdir(runSessionsDir).catch(() => [] as string[]);
    const recoverFn = this.#o.recoverBrowser ?? defaultRecoverBrowser;
    const sweepOdrFn = this.#o.sweepAttemptOdr ?? defaultSweepAttemptOdr;
    for (const dir of dirs) {
      const root = join(runSessionsDir, dir);
      await recoverFn(root, { runId: sessionOrRunId, attemptId: dir }).catch(() => {});
      await sweepOdrFn(root).catch(() => {});
      await rm(root, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Releases and sweeps every active local Chromium session owned by this manager.
   * Called on graceful worker shutdown so no Chromium processes or ODR reservations leak.
   */
  async disposeAll(): Promise<void> {
    const active = [...this.#bySessionId.values()];
    await Promise.all(
      active.map((entry) => this.finalizeSession(entry.handle, { status: 'cancelled' }).catch(() => {})),
    );
    await this.recordingsSaved();
  }

  /**
   * Saves the session's console.ndjson and network.ndjson. While the session runs it writes only logs that grew;
   * at the end it always writes both, empty or not, so every Run has them. Each upload is tried three times; a
   * final failure is logged with the Run and returned, never thrown: the verdict never waits on the logs.
   */
  async #saveLogs(entry: ActiveLocalSession, final: boolean): Promise<{ console: boolean; network: boolean; error?: string }> {
    const { job } = entry;
    const counts = { console: entry.consoleLines.length, network: entry.networkLines.length };
    if (!final && entry.logsSaved && entry.logsSaved.console === counts.console && entry.logsSaved.network === counts.network) {
      return { console: true, network: true };
    }
    const put = async (name: string, lines: readonly string[]): Promise<string | null> => {
      const body = new TextEncoder().encode(lines.length > 0 ? `${lines.join('\n')}\n` : '');
      let last: unknown;
      for (let attempt = 0; attempt <= LOG_PUT_DELAYS_MS.length; attempt++) {
        try {
          await this.#o.evidence.put(job.teamId, job.runId, name, body, { mediaType: 'application/x-ndjson' });
          return null;
        } catch (error) {
          last = error;
          const delay = LOG_PUT_DELAYS_MS[attempt];
          if (delay !== undefined) await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
      return last instanceof Error ? last.message : String(last);
    };
    const [consoleError, networkError] = await Promise.all([
      put(CONSOLE_NDJSON_FILE, [...entry.consoleLines]),
      put(NETWORK_NDJSON_FILE, [...entry.networkLines]),
    ]);
    const error = [consoleError && `${CONSOLE_NDJSON_FILE}: ${consoleError}`, networkError && `${NETWORK_NDJSON_FILE}: ${networkError}`].filter(Boolean).join('; ');
    if (error) {
      console.warn(`qa-army-platform worker: run ${job.runId}: logs not saved${final ? '' : ' (periodic)'}: ${error.slice(0, 300)}`);
    } else {
      entry.logsSaved = counts;
    }
    return { console: !consoleError, network: !networkError, ...(error ? { error: error.slice(0, 300) } : {}) };
  }

  /** Saves what the steps' sensor found. A failed upload is logged and never fails the Run. */
  async #saveBugs(entry: ActiveLocalSession): Promise<void> {
    if (!entry.sensor) return;
    const { bugCandidates, stepTelemetry } = entry.sensor.summary();
    const put = (name: string, body: string, mediaType: string) =>
      this.#o.evidence.put(entry.job.teamId, entry.job.runId, name, new TextEncoder().encode(body), { mediaType });
    await Promise.all([
      put(BUG_CANDIDATES_FILE, JSON.stringify({ schemaVersion: 'bug-candidates.v1', bugs: bugCandidates }, null, 2), 'application/json'),
      put(STEP_TELEMETRY_FILE, stepTelemetry.map((row) => `${JSON.stringify(row)}\n`).join(''), 'application/x-ndjson'),
    ]).catch((error: unknown) => {
      console.warn(`qa-army-platform worker: run ${entry.job.runId}: bug evidence not saved: ${String(error).slice(0, 200)}`);
    });
  }

  #lookup(idOrRef: string): ActiveLocalSession | undefined {
    return this.#bySessionId.get(idOrRef) ?? this.#byEndpointRef.get(idOrRef);
  }

  #attachDebuggerListeners(entry: ActiveLocalSession, context: BrowserContext): void {
    const attached = new WeakSet<object>();
    const runStartMs = entry.handle.recordingStartEpochMs;
    const secrets = entry.secrets;
    let consoleSeq = 0;
    let networkSeq = 0;
    let reqCounter = 0;
    let pageCounter = 0;
    const reqTrack = new WeakMap<object, { id: string; startedMs: number }>();
    const nextReqId = () =>
      `req_${createHash('sha256').update(`${runStartMs}:${++reqCounter}`).digest('hex').slice(0, 24)}`;

    const attachPage = (targetPage: Page) => {
      if (!targetPage || typeof targetPage.on !== 'function' || attached.has(targetPage)) return;
      attached.add(targetPage);
      entry.livePage = targetPage;
      const pageId = `page_${++pageCounter}`;

      targetPage.on('console', (msg) => {
        const loc = typeof msg.location === 'function' ? msg.location() : undefined;
        pushNewest(
          entry.consoleLines,
          JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'console',
            sequence: ++consoleSeq,
            observed_at: new Date(this.#now()).toISOString(),
            monotonic_ms: Math.max(0, this.#now() - runStartMs),
            kind: 'console',
            page_id: pageId,
            correlation: {},
            payload: {
              level: msg.type(),
              text: scrubText(redactLogLine(msg.text()), secrets),
              source: loc?.url ? safePathUrl(loc.url) : 'page',
            },
          }),
          MAX_CONSOLE_RECORDS,
        );
      });

      targetPage.on('pageerror', (err) => {
        pushNewest(
          entry.consoleLines,
          JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'console',
            sequence: ++consoleSeq,
            observed_at: new Date(this.#now()).toISOString(),
            monotonic_ms: Math.max(0, this.#now() - runStartMs),
            kind: 'console',
            page_id: pageId,
            correlation: {},
            payload: {
              level: 'error',
              text: scrubText(redactLogLine(err?.message ?? String(err)), secrets),
              source: 'pageerror',
            },
          }),
          MAX_CONSOLE_RECORDS,
        );
      });

      targetPage.on('request', (req) => {
        const id = nextReqId();
        const monotonicMs = Math.max(0, this.#now() - runStartMs);
        reqTrack.set(req, { id, startedMs: monotonicMs });
        pushNewest(
          entry.networkLines,
          JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'network',
            sequence: ++networkSeq,
            observed_at: new Date(this.#now()).toISOString(),
            monotonic_ms: monotonicMs,
            kind: 'network.request',
            page_id: pageId,
            correlation: { request_id: id },
            payload: {
              url: safePathUrl(req.url()),
              method: req.method(),
              resource_type: req.resourceType(),
            },
          }),
          MAX_NETWORK_RECORDS,
        );
      });

      targetPage.on('response', (res) => {
        const req = res.request();
        const monotonicMs = Math.max(0, this.#now() - runStartMs);
        const tracked = reqTrack.get(req);
        const id = tracked?.id ?? nextReqId();
        const headers = res.headers();
        pushNewest(
          entry.networkLines,
          JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'network',
            sequence: ++networkSeq,
            observed_at: new Date(this.#now()).toISOString(),
            monotonic_ms: monotonicMs,
            kind: 'network.response',
            page_id: pageId,
            correlation: { request_id: id },
            payload: {
              url: safePathUrl(res.url()),
              method: req.method(),
              status: res.status(),
              resource_type: req.resourceType(),
              ...(headers['content-type'] ? { mime_type: headers['content-type'].split(';')[0]!.trim() } : {}),
              ...(tracked ? { duration_ms: Math.max(0, monotonicMs - tracked.startedMs) } : {}),
            },
          }),
          MAX_NETWORK_RECORDS,
        );
      });

      targetPage.on('requestfailed', (req) => {
        const monotonicMs = Math.max(0, this.#now() - runStartMs);
        const tracked = reqTrack.get(req);
        const id = tracked?.id ?? nextReqId();
        pushNewest(
          entry.networkLines,
          JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'network',
            sequence: ++networkSeq,
            observed_at: new Date(this.#now()).toISOString(),
            monotonic_ms: monotonicMs,
            kind: 'network.failed',
            page_id: pageId,
            correlation: { request_id: id },
            payload: {
              url: safePathUrl(req.url()),
              method: req.method(),
              resource_type: req.resourceType(),
              outcome: 'TRANSPORT_FAILED',
              ...(req.failure()?.errorText ? { error: scrubText(redactLogLine(req.failure()!.errorText), secrets) } : {}),
              ...(tracked ? { duration_ms: Math.max(0, monotonicMs - tracked.startedMs) } : {}),
            },
          }),
          MAX_NETWORK_RECORDS,
        );
      });
    };

    if (typeof context.pages === 'function') {
      for (const page of context.pages()) attachPage(page);
    }
    if (typeof context.on === 'function') {
      context.on('page', attachPage);
    }
  }

  async #doFinalize(entry: ActiveLocalSession, options: FinalizeSessionOptions): Promise<FinalizedSessionArtifacts> {
    const { handle, job } = entry;
    let closureVerified = false;
    let videoKey: string | undefined;
    let webmKey: string | undefined;
    let consoleKey: string | undefined;
    let networkKey: string | undefined;
    let savingLater = false;
    let logsReport: FinalizedSessionArtifacts['logs'];

    try {
      // A frozen page answers no browser command, so neither stop may wait for it.
      await Promise.all(
        [entry.livePublisher, entry.activityPublisher].map((publisher) => publisher && within(publisher.stop(), PUBLISHER_STOP_TIMEOUT_MS)),
      );
      entry.livePublisher = undefined;
      entry.activityPublisher = undefined;

      // Upload host-owned continuous console & network debugger logs concurrently with browser close
      // and video persistence. `#saveLogs` snapshots and encodes both arrays synchronously before its
      // first await, so snapshotting counts here keeps `logsReport` exact even while closing Chromium.
      if (entry.logFlush) clearInterval(entry.logFlush);
      entry.logFlush = undefined;
      const logCounts = { console: entry.consoleLines.length, network: entry.networkLines.length };
      const logsPromise = this.#saveLogs(entry, true);
      const bugsPromise = this.#saveBugs(entry);

      let persistError: unknown;
      let hasPersistError = false;
      try {
        // Disconnect any attached CDP client, then release the ODR-owned persistent Chromium context
        // so Playwright flushes its single continuous `.webm` file and ODR verifies PGID closure.
        if (entry.cdpBrowser) {
          const cdpBrowser = entry.cdpBrowser;
          entry.cdpBrowser = undefined;
          await cdpBrowser.close().catch(() => {});
        }
        const receipt = await entry.odrSession.release(options.status ?? 'ok').catch(() => null);
        closureVerified = receipt?.closure?.status === 'verified' && !receipt.error && !receipt.health?.dropped;

        if (!entry.disableVideo && options.recording === 'after') {
          this.#saveRecordingLater(entry);
          savingLater = true;
        } else if (!entry.disableVideo) {
          const persisted = await this.#persistContinuousVideo(entry, options.signal);
          videoKey = persisted.videoKey;
          webmKey = persisted.webmKey;
        }
      } catch (error) {
        persistError = error;
        hasPersistError = true;
      }

      const saved = await logsPromise;
      await bugsPromise;
      if (saved.console) consoleKey = CONSOLE_NDJSON_FILE;
      if (saved.network) networkKey = NETWORK_NDJSON_FILE;
      logsReport = { console: logCounts.console, network: logCounts.network, ...(saved.error ? { error: saved.error } : {}) };

      if (hasPersistError) {
        throw persistError;
      }
    } finally {
      if (entry.logFlush) clearInterval(entry.logFlush);
      entry.logFlush = undefined;
      this.#byEndpointRef.delete(handle.endpointRef);
      this.#bySessionId.delete(handle.sessionId);
      await Promise.all([
        this.#o.evidence.clearLiveView?.(job.teamId, job.runId).catch(() => {}),
        ...(!savingLater ? [rm(entry.sessionRoot, { recursive: true, force: true }).catch(() => {})] : []),
      ]);
    }

    const durationMs = Math.max(0, this.#now() - handle.recordingStartEpochMs);
    const finalized: FinalizedSessionArtifacts = {
      sessionId: handle.sessionId,
      leaseId: handle.leaseId,
      ...(videoKey ? { videoKey } : {}),
      ...(webmKey ? { webmKey } : {}),
      ...(consoleKey ? { consoleKey } : {}),
      ...(networkKey ? { networkKey } : {}),
      ...(logsReport ? { logs: logsReport } : {}),
      recordingStartEpochMs: handle.recordingStartEpochMs,
      durationMs,
      closureVerified,
    };
    entry.finalized = finalized;
    this.#finalizedBySessionId.set(handle.sessionId, finalized);
    return finalized;
  }

  /** Queues the recording of a closed session. One transcode at a time, so it doesn't starve the browsers still running. */
  #saveRecordingLater(entry: ActiveLocalSession): void {
    const saving = this.#recordings
      .then(() => this.#persistContinuousVideo(entry))
      .then(() => {})
      .catch((error: unknown) => {
        console.warn(`qa-army-platform worker: recording of session ${entry.handle.sessionId} was not saved: ${String(error).slice(0, 200)}`);
      })
      .then(() => rm(entry.sessionRoot, { recursive: true, force: true }).catch(() => {}));
    this.#recordings = saving;
  }

  /** Resolves when every recording queued so far is saved. */
  async recordingsSaved(): Promise<void> {
    await this.#recordings;
  }

  async #persistContinuousVideo(
    entry: ActiveLocalSession,
    signal?: AbortSignal,
  ): Promise<{ videoKey?: string; webmKey?: string }> {
    const ffmpeg = this.#o.ffmpeg ?? 'ffmpeg';
    const mp4Path = join(entry.sessionRoot, 'replay.mp4');
    const files = (await readdir(entry.videoDir).catch(() => [] as string[])).filter((f) => f.endsWith('.webm'));
    const webmPath = files[0] ? join(entry.videoDir, files[0]) : null;
    const webmSize = webmPath ? await stat(webmPath).then((s) => s.size, () => 0) : 0;

    let webmKey: string | undefined;
    let webmUploadPromise: Promise<void> = Promise.resolve();
    if (webmPath && webmSize > 0) {
      // Overlap raw WebM upload with ffmpeg WebM->MP4 transcode + MP4 upload; WebM upload failure
      // remains non-fatal while MP4 upload errors propagate identically after both branches settle.
      webmUploadPromise = readFile(webmPath)
        .catch(() => null)
        .then((webmBytes) => {
          if (!webmBytes || webmBytes.byteLength === 0) return;
          return this.#o.evidence
            .put(entry.job.teamId, entry.job.runId, WEB_RECORDING_FILE, webmBytes, { mediaType: 'video/webm' })
            .then(() => {
              webmKey = WEB_RECORDING_FILE;
            })
            .catch(() => {});
        });
    }

    const transcodeAndUploadMp4 = async (): Promise<string | undefined> => {
      if (webmPath && webmSize > 0) {
        await execFileAsync(
          ffmpeg,
          [
            '-y',
            '-loglevel',
            'error',
            '-i',
            webmPath,
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-crf',
            '28',
            '-threads',
            '2',
            '-pix_fmt',
            'yuv420p',
            '-movflags',
            '+faststart',
            '-an',
            mp4Path,
          ],
          { timeout: 180_000, ...(signal ? { signal } : {}) },
        ).catch(() => {});
      }

      let mp4Bytes = await readFile(mp4Path).catch(() => null);
      if ((!mp4Bytes || mp4Bytes.byteLength === 0) && entry.fallbackFrames.length > 0) {
        const framesDir = join(entry.sessionRoot, 'frames');
        await mkdir(framesDir, { recursive: true });
        const lines: string[] = [];
        for (const [idx, buf] of entry.fallbackFrames.entries()) {
          const frame = join(framesDir, `frame-${idx}.png`);
          await writeFile(frame, buf);
          lines.push(`file '${frame.replace(/'/g, "'\\''")}'`, 'duration 1.5');
        }
        const last = join(framesDir, `frame-${entry.fallbackFrames.length - 1}.png`);
        lines.push(`file '${last.replace(/'/g, "'\\''")}'`);
        const concatFile = join(entry.sessionRoot, 'concat.txt');
        await writeFile(concatFile, `${lines.join('\n')}\n`, 'utf8');
        await execFileAsync(
          ffmpeg,
          [
            '-y',
            '-loglevel',
            'error',
            '-f',
            'concat',
            '-safe',
            '0',
            '-i',
            concatFile,
            '-vf',
            screenshotReplayFilter(entry.handle.viewport),
            '-c:v',
            'libx264',
            '-preset',
            'ultrafast',
            '-crf',
            '28',
            '-threads',
            '2',
            '-pix_fmt',
            'yuv420p',
            '-movflags',
            '+faststart',
            '-an',
            mp4Path,
          ],
          { timeout: 180_000, ...(signal ? { signal } : {}) },
        ).catch(() => {});
        mp4Bytes = await readFile(mp4Path).catch(() => null);
      }

      if (mp4Bytes && mp4Bytes.byteLength > 0) {
        await this.#o.evidence.put(entry.job.teamId, entry.job.runId, VIDEO_FILE, mp4Bytes, { mediaType: 'video/mp4' });
        return VIDEO_FILE;
      }
      return undefined;
    };

    const [mp4Result] = await Promise.allSettled([transcodeAndUploadMp4(), webmUploadPromise]);
    if (mp4Result.status === 'rejected') {
      throw mp4Result.reason;
    }
    const videoKey = mp4Result.value;
    return { ...(videoKey ? { videoKey } : {}), ...(webmKey ? { webmKey } : {}) };
  }
}
