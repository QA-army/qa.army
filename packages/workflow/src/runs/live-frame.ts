import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FarmSession } from '../devices/farm.ts';
import type { EngineContext, RunJob } from './engine.ts';
import type { EvidenceStore } from './evidence.ts';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const HEARTBEAT_REFRESH_MS = 5_000;
/** A browser this old with no picture is a broken Live View, not a slow start. */
const NO_FRAMES_AFTER_MS = 15_000;
/** One lost frame is noise; the next one replaces it a second later. */
const MIN_FAILURES = 3;

/**
 * Counts what Live View did for one attempt and logs one line when it ends. Publishing stays best-effort and never
 * breaks a Run, so this line is the only sign of a Run nobody could watch. Alarms match LIVE_VIEW_NO_FRAMES and
 * LIVE_VIEW_FRAMES_FAILED: keep both spellings.
 */
export function liveViewReport(options: {
  readonly runId: string;
  readonly attempt: number;
  readonly expectFrames?: boolean;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
}): { published(stored: void | boolean): void; failed(error: unknown): void; finish(): void } {
  const { runId, attempt, expectFrames = true, log = console.warn, now = Date.now } = options;
  const startedAtMs = now();
  let published = 0;
  let refused = 0;
  let failed = 0;
  let firstFrameMs: number | undefined;
  let lastError = '';
  let finished = false;
  return {
    // False means the store took no frame, so nobody could see it.
    published(stored) {
      if (stored === false) {
        refused += 1;
        return;
      }
      published += 1;
      firstFrameMs ??= now() - startedAtMs;
    },
    failed(error) {
      failed += 1;
      // The name only: a storage error's message can carry a bucket or key.
      lastError = error instanceof Error ? error.name : 'unknown';
    },
    finish() {
      if (finished) return;
      finished = true;
      const watchedMs = now() - startedAtMs;
      const code = published === 0 && (failed >= MIN_FAILURES || (expectFrames && watchedMs >= NO_FRAMES_AFTER_MS)) ? ' LIVE_VIEW_NO_FRAMES'
        : failed >= MIN_FAILURES && failed > published ? ' LIVE_VIEW_FRAMES_FAILED'
        : '';
      if (published + refused + failed === 0 && !code) return;
      log(`qa-army worker: run ${runId} attempt ${attempt} live view${code}: published=${published} refused=${refused} failed=${failed} `
        + `first_frame_ms=${firstFrameMs ?? 'none'} watched_ms=${watchedMs}${lastError ? ` last_error=${lastError}` : ''}`);
    },
  };
}

export function parsePngGeometry(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (bytes.length < 45) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  const type = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (type !== 'IHDR') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13) return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || width > 4096 || height < 1 || height > 4096) {
    return null;
  }
  return { width, height };
}

export async function publishSessionLiveCapability(
  evidence: EvidenceStore,
  job: Pick<RunJob, 'teamId' | 'runId'>,
  context: Pick<EngineContext, 'attempt'>,
  session: Pick<FarmSession, 'liveView'>,
): Promise<void> {
  const live = session.liveView;
  if (!live?.url || live.provider === 'local-chromium' || !evidence.putLiveCapability || !live.viewport) return;
  await evidence
    .putLiveCapability(job.teamId, job.runId, {
      attempt: context.attempt ?? 1,
      provider: live.provider,
      sessionId: live.sessionId ?? job.runId,
      url: live.url,
      viewport: live.viewport,
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    })
    .catch(() => {});
}

interface DiskLiveFrameMeta {
  readonly sequence?: unknown;
  readonly offsetMs?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly mediaType?: unknown;
  readonly sha256?: unknown;
  readonly capturedAt?: unknown;
}

export function startDirLiveFrameForwarder(options: {
  readonly outDir: string;
  readonly evidence: EvidenceStore;
  readonly teamId: string;
  readonly runId: string;
  readonly attempt: number;
  readonly pollMs?: number;
  /** False where the runner writes no frames (a phone the device provider shows itself). */
  readonly expectFrames?: boolean;
  readonly log?: (line: string) => void;
}): { stop(): Promise<void> } {
  const { outDir, evidence, teamId, runId, attempt, pollMs = 600 } = options;
  if (!evidence.putLiveFrame) return { stop: async () => {} };
  const report = liveViewReport(options);

  const metaFile = join(outDir, 'live-frame.meta.json');
  const pngFile = join(outDir, 'live-frame.png');
  let stopped = false;
  let lastSequence = 0;
  let lastFrameKey = '';
  let inFlight: Promise<void> | null = null;

  const tick = async () => {
    if (stopped || inFlight) return;
    inFlight = (async () => {
      try {
        const metaRaw = await readFile(metaFile, 'utf8').catch(() => null);
        if (!metaRaw || stopped) return;
        const meta = JSON.parse(metaRaw) as DiskLiveFrameMeta;
        if (
          typeof meta.sequence !== 'number'
          || !Number.isSafeInteger(meta.sequence)
          || meta.sequence < 1
          || meta.sequence > 900_000
          || typeof meta.offsetMs !== 'number'
          || !Number.isSafeInteger(meta.offsetMs)
          || meta.offsetMs < 0
          || meta.offsetMs > 900_000
          || meta.mediaType !== 'image/png'
          || typeof meta.sha256 !== 'string'
          || !/^[a-f0-9]{64}$/.test(meta.sha256)
          || typeof meta.capturedAt !== 'string'
        ) {
          return;
        }
        // A browser restarted inside the attempt counts from 1 again, so a frame is new when it differs, not when its number is higher.
        const frameKey = `${meta.sequence}/${meta.capturedAt}`;
        if (frameKey === lastFrameKey) return;
        const bytes = await readFile(pngFile).catch(() => null);
        if (!bytes || stopped || bytes.byteLength < 45 || bytes.byteLength > MAX_FRAME_BYTES) return;
        const geometry = parsePngGeometry(bytes);
        if (!geometry) return;
        const actualSha = createHash('sha256').update(bytes).digest('hex');
        if (actualSha !== meta.sha256) return;
        const sequence = Math.min(900_000, Math.max(meta.sequence, lastSequence + 1));
        const stored = await evidence.putLiveFrame!(teamId, runId, {
          attempt,
          sequence,
          offsetMs: meta.offsetMs,
          width: geometry.width,
          height: geometry.height,
          mediaType: 'image/png',
          sha256: actualSha,
          bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          capturedAt: meta.capturedAt,
        });
        lastSequence = sequence;
        lastFrameKey = frameKey;
        report.published(stored);
      } catch (error) {
        // Live frame forwarding is best-effort and never breaks test runs.
        report.failed(error);
      } finally {
        inFlight = null;
      }
    })();
    await inFlight;
  };

  const timer = setInterval(() => {
    void tick();
  }, pollMs);
  timer.unref?.();

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      if (inFlight) {
        await Promise.race([inFlight, new Promise((resolve) => setTimeout(resolve, 2_000))]).catch(() => {});
      }
      report.finish();
    },
  };
}

interface CdpSessionLike {
  on(event: string, listener: (payload: { data?: string; sessionId?: number }) => void): void;
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  detach?(): Promise<void>;
}

interface ContextLike {
  newCDPSession?(page: unknown): Promise<CdpSessionLike>;
}

interface PageLike {
  screenshot?(options: { type: 'png'; timeout?: number }): Promise<Buffer>;
}

export async function startPageLiveFramePublisher(options: {
  readonly context: ContextLike | undefined | null;
  readonly page: PageLike | undefined | null;
  readonly evidence: EvidenceStore;
  readonly teamId: string;
  readonly runId: string;
  readonly attempt: number;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly minIntervalMs?: number;
  readonly fallbackDelayMs?: number;
  readonly fallbackIntervalMs?: number;
  readonly log?: (line: string) => void;
}): Promise<{ stop(): Promise<void> }> {
  const {
    context,
    page,
    evidence,
    teamId,
    runId,
    attempt,
    maxWidth,
    maxHeight,
    minIntervalMs = 750,
    fallbackDelayMs = 2_500,
    fallbackIntervalMs = 1_000,
  } = options;
  if (!evidence.putLiveFrame || !page) return { stop: async () => {} };
  const report = liveViewReport(options);

  const startedAtMs = Date.now();
  let stopped = false;
  let sequence = 0;
  let lastSha = '';
  let lastUploadedAtMs = 0;
  let lastAttemptAtMs = 0;
  let cdpFrames = 0;
  let cdpSession: CdpSessionLike | null = null;
  let fallbackDelayTimer: ReturnType<typeof setTimeout> | undefined;
  let fallbackTimer: ReturnType<typeof setInterval> | undefined;
  let inFlight: Promise<void> | null = null;

  const publishBytes = (raw: Buffer) => {
    if (stopped || inFlight || raw.byteLength < 45 || raw.byteLength > MAX_FRAME_BYTES) return;
    const geometry = parsePngGeometry(raw);
    if (!geometry) return;
    const nowMs = Date.now();
    const sha256 = createHash('sha256').update(raw).digest('hex');
    if (sha256 === lastSha && nowMs - lastUploadedAtMs < HEARTBEAT_REFRESH_MS) return;
    const nextSeq = Math.min(900_000, sequence + 1);
    const offsetMs = Math.min(900_000, Math.max(0, nowMs - startedAtMs));
    inFlight = evidence
      .putLiveFrame!(teamId, runId, {
        attempt,
        sequence: nextSeq,
        offsetMs,
        width: geometry.width,
        height: geometry.height,
        mediaType: 'image/png',
        sha256,
        bytes: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
        capturedAt: new Date(nowMs).toISOString(),
      })
      .then((stored) => {
        sequence = nextSeq;
        lastSha = sha256;
        lastUploadedAtMs = nowMs;
        report.published(stored);
      })
      .catch((error) => report.failed(error))
      .finally(() => {
        inFlight = null;
      });
  };

  const stopFallback = () => {
    if (fallbackDelayTimer) {
      clearTimeout(fallbackDelayTimer);
      fallbackDelayTimer = undefined;
    }
    if (fallbackTimer) {
      clearInterval(fallbackTimer);
      fallbackTimer = undefined;
    }
  };

  const startFallback = () => {
    if (stopped || fallbackTimer || typeof page.screenshot !== 'function') return;
    let capturing = false;
    const sample = async () => {
      if (stopped || capturing || cdpFrames > 0 || inFlight) return;
      capturing = true;
      try {
        const buf = await page.screenshot!({ type: 'png', timeout: 2_000 });
        if (!stopped && cdpFrames === 0 && Buffer.isBuffer(buf)) {
          lastAttemptAtMs = Date.now();
          publishBytes(buf);
        }
      } catch {
        // Ignore transient navigation/close failures.
      } finally {
        capturing = false;
      }
    };
    void sample();
    fallbackTimer = setInterval(() => {
      void sample();
    }, fallbackIntervalMs);
    fallbackTimer.unref?.();
  };

  try {
    if (context && typeof context.newCDPSession === 'function') {
      cdpSession = await context.newCDPSession(page);
      cdpSession.on('Page.screencastFrame', (payload) => {
        if (typeof payload.sessionId === 'number') {
          void cdpSession?.send('Page.screencastFrameAck', { sessionId: payload.sessionId }).catch(() => {});
        }
        if (stopped || typeof payload.data !== 'string') return;
        cdpFrames += 1;
        stopFallback();
        const nowMs = Date.now();
        if (nowMs - lastAttemptAtMs < minIntervalMs) return;
        lastAttemptAtMs = nowMs;
        publishBytes(Buffer.from(payload.data, 'base64'));
      });
      await cdpSession.send('Page.startScreencast', {
        format: 'png',
        ...(maxWidth !== undefined && maxHeight !== undefined ? { maxWidth, maxHeight } : {}),
        everyNthFrame: 2,
      });
      fallbackDelayTimer = setTimeout(() => {
        if (!stopped && cdpFrames === 0) startFallback();
      }, fallbackDelayMs);
      fallbackDelayTimer.unref?.();
    } else {
      startFallback();
    }
  } catch {
    startFallback();
  }

  return {
    async stop() {
      if (stopped) return;
      stopped = true;
      stopFallback();
      const session = cdpSession;
      cdpSession = null;
      if (session) {
        await session.send('Page.stopScreencast').catch(() => {});
        await session.detach?.().catch(() => {});
      }
      if (inFlight) {
        await Promise.race([inFlight, new Promise((resolve) => setTimeout(resolve, 2_000))]).catch(() => {});
      }
      report.finish();
    },
  };
}
