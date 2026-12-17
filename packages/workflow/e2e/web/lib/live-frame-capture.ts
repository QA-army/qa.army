import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, CDPSession, Page } from 'playwright';
import { viewportFromJobEnv } from './run-job-viewport.ts';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_MIN_INTERVAL_MS = 750;
const HEARTBEAT_REFRESH_MS = 5_000;
const FALLBACK_DELAY_MS = 2_500;
const FALLBACK_INTERVAL_MS = 1_000;
const SURFACE_SYMBOL = Symbol.for('qa.army.web.activeSurface');

export interface WebLiveSurface {
  page(): Page;
  context(): BrowserContext;
}

export function setActiveWebSurface(getter: (() => WebLiveSurface | undefined) | undefined): void {
  (globalThis as Record<symbol, unknown>)[SURFACE_SYMBOL] = getter;
}

export function getActiveWebSurface(): WebLiveSurface | undefined {
  const getter = (globalThis as Record<symbol, unknown>)[SURFACE_SYMBOL];
  if (typeof getter !== 'function') return undefined;
  try {
    return (getter as () => WebLiveSurface | undefined)();
  } catch {
    return undefined;
  }
}

export interface LiveFrameCaptureHandle {
  stop(): Promise<void>;
}

export interface LiveFrameCaptureOptions {
  readonly outputDir?: string;
  readonly minIntervalMs?: number;
  readonly maxBytes?: number;
  readonly fallbackDelayMs?: number;
  readonly fallbackIntervalMs?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export function parsePngGeometry(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (bytes.length < 45) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  const type = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (type !== 'IHDR') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(8);
  if (length !== 13) return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || width > 4096 || height < 1 || height > 4096) {
    return null;
  }
  return { width, height };
}

export async function attachLiveFrameCapture(
  context: BrowserContext | undefined | null,
  pageOrGetter: Page | (() => Page | undefined) | undefined | null,
  options: LiveFrameCaptureOptions = {},
): Promise<LiveFrameCaptureHandle> {
  const env = options.env ?? process.env;
  const outputDir = options.outputDir ?? env.E2E_OUTPUT;
  if (env.QAARMY_LIVE_VIEW === 'off' || !outputDir || !context || !pageOrGetter) {
    return { stop: async () => {} };
  }

  const resolvePage = (): Page | undefined => {
    if (typeof pageOrGetter === 'function') {
      try {
        return pageOrGetter();
      } catch {
        return undefined;
      }
    }
    return pageOrGetter;
  };

  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const fallbackDelayMs = options.fallbackDelayMs ?? FALLBACK_DELAY_MS;
  const fallbackIntervalMs = options.fallbackIntervalMs ?? FALLBACK_INTERVAL_MS;
  const startedAtMs = Date.now();
  let sequence = 0;
  let lastSha = '';
  let lastWrittenAtMs = 0;
  let lastAttemptAtMs = 0;
  let stopped = false;
  let cdpFrames = 0;
  let cdpSession: CDPSession | null = null;
  let fallbackDelayTimer: ReturnType<typeof setTimeout> | undefined;
  let fallbackTimer: ReturnType<typeof setInterval> | undefined;
  let capturingFallback = false;

  const pngFile = join(outputDir, 'live-frame.png');
  const pngTmp = join(outputDir, 'live-frame.png.tmp');
  const metaFile = join(outputDir, 'live-frame.meta.json');
  const metaTmp = join(outputDir, 'live-frame.meta.json.tmp');

  const writeFrame = (bytes: Buffer) => {
    if (stopped || bytes.byteLength < 45 || bytes.byteLength > maxBytes) return;
    const geometry = parsePngGeometry(bytes);
    if (!geometry) return;
    const nowMs = Date.now();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 === lastSha && nowMs - lastWrittenAtMs < HEARTBEAT_REFRESH_MS) {
      return;
    }
    sequence = Math.min(900_000, sequence + 1);
    const offsetMs = Math.min(900_000, Math.max(0, nowMs - startedAtMs));
    const capturedAt = new Date(nowMs).toISOString();
    try {
      mkdirSync(outputDir, { recursive: true });
      writeFileSync(pngTmp, bytes);
      renameSync(pngTmp, pngFile);
      writeFileSync(
        metaTmp,
        JSON.stringify({
          sequence,
          offsetMs,
          width: geometry.width,
          height: geometry.height,
          mediaType: 'image/png',
          sha256,
          capturedAt,
        }),
      );
      renameSync(metaTmp, metaFile);
      lastSha = sha256;
      lastWrittenAtMs = nowMs;
    } catch {
      // Live frame capture must never disrupt test execution.
    }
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

  const startFallbackPolling = () => {
    if (stopped || fallbackTimer) return;
    const captureOnce = async () => {
      if (stopped || capturingFallback || cdpFrames > 0) return;
      const page = resolvePage();
      if (!page || typeof page.screenshot !== 'function') return;
      capturingFallback = true;
      try {
        const bytes = await page.screenshot({ type: 'png', timeout: 2_000 });
        if (!stopped && cdpFrames === 0 && Buffer.isBuffer(bytes)) {
          lastAttemptAtMs = Date.now();
          writeFrame(bytes);
        }
      } catch {
        // Ignore transient navigation/close errors.
      } finally {
        capturingFallback = false;
      }
    };
    void captureOnce();
    fallbackTimer = setInterval(() => {
      void captureOnce();
    }, fallbackIntervalMs);
    fallbackTimer.unref?.();
  };

  try {
    const initialPage = resolvePage();
    if (initialPage && typeof context.newCDPSession === 'function') {
      cdpSession = await context.newCDPSession(initialPage);
      cdpSession.on('Page.screencastFrame', (payload: { data?: string; sessionId?: number }) => {
        if (typeof payload.sessionId === 'number') {
          void cdpSession?.send('Page.screencastFrameAck', { sessionId: payload.sessionId }).catch(() => {});
        }
        if (stopped || typeof payload.data !== 'string') return;
        cdpFrames += 1;
        stopFallback();
        const nowMs = Date.now();
        if (nowMs - lastAttemptAtMs < minIntervalMs) return;
        lastAttemptAtMs = nowMs;
        writeFrame(Buffer.from(payload.data, 'base64'));
      });
      const runViewport = viewportFromJobEnv(env.QAARMY_VIEWPORT);
      await cdpSession.send('Page.startScreencast', {
        format: 'png',
        ...(runViewport ? { maxWidth: runViewport.width, maxHeight: runViewport.height } : {}),
        everyNthFrame: 2,
      });
      fallbackDelayTimer = setTimeout(() => {
        if (!stopped && cdpFrames === 0) startFallbackPolling();
      }, fallbackDelayMs);
      fallbackDelayTimer.unref?.();
    } else {
      startFallbackPolling();
    }
  } catch {
    startFallbackPolling();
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
        await session.detach().catch(() => {});
      }
    },
  };
}
