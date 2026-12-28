import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page, BrowserContext } from 'playwright';
import { attachPerfMemorySensor } from '../../../../runner/perf-memory-sensor.js';

export interface StepSensorHandle {
  beginStep(meta?: { consoleCount?: number; networkCount?: number; consoleSeq?: number; networkSeq?: number }): Promise<unknown>;
  endActionWindow?(): Promise<unknown>;
  endStep(beginState: unknown, stepInfo: {
    stepId?: string;
    stepSequence: number;
    stepLabel: string;
    status: 'passed' | 'failed' | 'error';
    observed: string;
    observedUrl?: string;
    replayOffsetMs?: number;
    screenshotEvidenceId?: string;
    isProtectedAccount?: boolean;
    actionWindow?: unknown;
    isLlmOrchestrated?: boolean;
  }): Promise<void>;
  flushToOutputDir(outputDir?: string): void;
}

function safePathUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '';
  }
}

function redact(text: string): string {
  return String(text ?? '')
    .replace(/(authorization["']?\s*:\s*["'])(?:bearer\s+)?[^"']+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|password|secret)["']?\s*:\s*["'])[^"']+/gi, '$1[REDACTED]')
    .slice(0, 2000);
}

export const NOOP_STEP_SENSOR: StepSensorHandle = {
  beginStep: async () => ({}),
  endActionWindow: async () => undefined,
  endStep: async () => {},
  flushToOutputDir: () => {},
};

export async function createE2ePerfMemorySensor(
  context: BrowserContext | undefined | null,
  page: Page | unknown,
  projectId?: string,
): Promise<StepSensorHandle> {
  const pageHasOn = Boolean(page && typeof (page as { on?: unknown }).on === 'function');
  const contextPages = typeof (context as { pages?: unknown } | null | undefined)?.pages === 'function'
    ? (context as BrowserContext).pages()
    : [];
  const contextHasOn = typeof (context as { on?: unknown } | null | undefined)?.on === 'function';
  if (!pageHasOn && contextPages.length === 0 && !contextHasOn) {
    return NOOP_STEP_SENSOR;
  }

  const MAX_CONSOLE_LOGS = 2000;
  const MAX_NETWORK_LOGS = 4000;
  const startedAtMs = Date.now();
  const consoleLogs: Array<{ sequence: number; pageId: string; monotonicMs: number; observedAt: string; payload: { level: string; text: string; source: string } }> = [];
  const networkLogs: Array<{ sequence: number; pageId: string; requestId: string; monotonicMs: number; observedAt: string; kind: string; payload: Record<string, unknown> }> = [];
  let reqCounter = 0;
  let consoleSeq = 0;
  let networkSeq = 0;
  let pageCounter = 0;
  let changed = false;
  const reqIds = new WeakMap<object, { id: string; startedMs: number }>();
  const attachedPages = new WeakSet<object>();
  let primaryPage: Page | undefined = pageHasOn ? (page as Page) : contextPages[0];
  const nextReqId = () => `req_${createHash('sha256').update(`${startedAtMs}:${++reqCounter}`).digest('hex').slice(0, 24)}`;

  const pushConsole = (entry: { pageId: string; monotonicMs: number; observedAt: string; payload: { level: string; text: string; source: string } }) => {
    if (consoleLogs.length >= MAX_CONSOLE_LOGS) consoleLogs.shift();
    consoleLogs.push({ sequence: ++consoleSeq, ...entry });
    changed = true;
  };
  const pushNetwork = (entry: { pageId: string; requestId: string; monotonicMs: number; observedAt: string; kind: string; payload: Record<string, unknown> }) => {
    if (networkLogs.length >= MAX_NETWORK_LOGS) networkLogs.shift();
    networkLogs.push({ sequence: ++networkSeq, ...entry });
    changed = true;
  };

  const consoleRecord = (entry: (typeof consoleLogs)[number]) => ({
    schema_version: 'browser-debugger-record.v1',
    stream: 'console',
    sequence: entry.sequence,
    observed_at: entry.observedAt,
    monotonic_ms: entry.monotonicMs,
    kind: 'console',
    page_id: entry.pageId,
    correlation: {},
    payload: entry.payload,
  });
  const networkRecord = (entry: (typeof networkLogs)[number]) => ({
    schema_version: 'browser-debugger-record.v1',
    stream: 'network',
    sequence: entry.sequence,
    observed_at: entry.observedAt,
    monotonic_ms: entry.monotonicMs,
    kind: entry.kind,
    page_id: entry.pageId,
    correlation: { request_id: entry.requestId },
    payload: entry.payload,
  });

  // The newest records for viewers while the Run is going. The worker redacts them again before it publishes them.
  const writeLiveActivity = () => {
    const outputDir = process.env.E2E_OUTPUT;
    if (!changed || !outputDir) return;
    changed = false;
    try {
      const file = join(outputDir, 'live-activity.json');
      writeFileSync(`${file}.tmp`, JSON.stringify({
        console: consoleLogs.slice(-200).map(consoleRecord),
        network: networkLogs.slice(-400).map(networkRecord),
      }));
      renameSync(`${file}.tmp`, file);
    } catch {
      // Live activity must never disrupt the Test.
    }
  };
  const liveTimer = process.env.QAARMY_LIVE_VIEW === 'off' ? undefined : setInterval(writeLiveActivity, 1_000);
  liveTimer?.unref();

  const attachPageListeners = (target: unknown) => {
    if (!target || typeof target !== 'object' || typeof (target as { on?: unknown }).on !== 'function') return;
    if (attachedPages.has(target)) return;
    attachedPages.add(target);
    const pwPage = target as Page;
    const pageId = `page_${++pageCounter}`;
    if (!primaryPage) primaryPage = pwPage;
    pwPage.on('console', (msg) => {
      const loc = typeof msg.location === 'function' ? msg.location() : undefined;
      pushConsole({
        pageId,
        monotonicMs: Math.max(0, Date.now() - startedAtMs),
        observedAt: new Date().toISOString(),
        payload: { level: msg.type(), text: redact(msg.text()), source: loc?.url ? safePathUrl(loc.url) : 'page' },
      });
    });
    pwPage.on('pageerror', (err) => {
      pushConsole({
        pageId,
        monotonicMs: Math.max(0, Date.now() - startedAtMs),
        observedAt: new Date().toISOString(),
        payload: { level: 'error', text: redact((err as Error | undefined)?.message ?? String(err)), source: 'pageerror' },
      });
    });
    pwPage.on('request', (req) => {
      const id = nextReqId();
      const monotonicMs = Math.max(0, Date.now() - startedAtMs);
      reqIds.set(req, { id, startedMs: monotonicMs });
      pushNetwork({
        pageId,
        requestId: id,
        monotonicMs,
        observedAt: new Date().toISOString(),
        kind: 'network.request',
        payload: { url: safePathUrl(req.url()), method: req.method(), resource_type: req.resourceType() },
      });
    });
    pwPage.on('response', (res) => {
      const req = res.request();
      const monotonicMs = Math.max(0, Date.now() - startedAtMs);
      const tracked = reqIds.get(req);
      const id = tracked?.id ?? nextReqId();
      const headers = typeof res.headers === 'function' ? res.headers() : {};
      pushNetwork({
        pageId,
        requestId: id,
        monotonicMs,
        observedAt: new Date().toISOString(),
        kind: 'network.response',
        payload: {
          url: safePathUrl(res.url()),
          method: req.method(),
          status: res.status(),
          resource_type: req.resourceType(),
          ...(headers['content-type'] ? { mime_type: headers['content-type'].split(';')[0]!.trim() } : {}),
          ...(tracked ? { duration_ms: Math.max(0, monotonicMs - tracked.startedMs) } : {}),
        },
      });
    });
    pwPage.on('requestfailed', (req) => {
      const monotonicMs = Math.max(0, Date.now() - startedAtMs);
      const tracked = reqIds.get(req);
      const id = tracked?.id ?? nextReqId();
      pushNetwork({
        pageId,
        requestId: id,
        monotonicMs,
        observedAt: new Date().toISOString(),
        kind: 'network.failed',
        payload: {
          url: safePathUrl(req.url()),
          method: req.method(),
          resource_type: req.resourceType(),
          outcome: 'TRANSPORT_FAILED',
          ...(req.failure()?.errorText ? { error: redact(req.failure()!.errorText) } : {}),
          ...(tracked ? { duration_ms: Math.max(0, monotonicMs - tracked.startedMs) } : {}),
        },
      });
    });
  };

  try {
    if (pageHasOn) attachPageListeners(page);
    for (const existing of contextPages) attachPageListeners(existing);
    if (contextHasOn) {
      (context as BrowserContext).on('page', (newPage) => {
        attachPageListeners(newPage);
      });
    }

    let inner: {
      beginStep: (meta?: { consoleCount?: number; networkCount?: number; consoleSeq?: number; networkSeq?: number }) => Promise<unknown>;
      endActionWindow?: () => Promise<unknown>;
      endStep: (beginState: unknown, info: Record<string, unknown>) => Promise<void>;
      summary: () => { bugCandidates: unknown[]; stepTelemetry: unknown[] };
    } = {
      beginStep: async () => ({}),
      endActionWindow: async () => undefined,
      endStep: async () => {},
      summary: () => ({ bugCandidates: [], stepTelemetry: [] }),
    };

    if (context && typeof (context as { newCDPSession?: unknown }).newCDPSession === 'function') {
      try {
        inner = await attachPerfMemorySensor({
          context,
          getPage: () => primaryPage as Page,
          redactText: redact,
          safePathUrl,
          startedAtMs,
          projectId,
        });
      } catch {
        // CDP perf/memory sensor is optional; keep console and network log capture active.
      }
    }

    return {
      beginStep: () =>
        inner.beginStep({
          consoleCount: consoleLogs.length,
          networkCount: networkLogs.length,
          consoleSeq,
          networkSeq,
        }),
      endActionWindow: () => inner.endActionWindow ? inner.endActionWindow() : Promise.resolve(undefined),
      endStep: async (beginState, info) => {
        await inner.endStep(beginState, { ...info, consoleLogs, networkLogs });
      },
      flushToOutputDir(outputDir = process.env.E2E_OUTPUT) {
        clearInterval(liveTimer);
        if (!outputDir) return;
        mkdirSync(outputDir, { recursive: true });
        const summary = inner.summary();
        writeFileSync(
          join(outputDir, 'bug-candidates.json'),
          JSON.stringify({ schemaVersion: 'bug-candidates.v1', bugs: summary.bugCandidates }, null, 2),
        );
        writeFileSync(
          join(outputDir, 'step-telemetry.ndjson'),
          summary.stepTelemetry.map((s) => JSON.stringify(s)).join('\n') + (summary.stepTelemetry.length ? '\n' : ''),
        );
        const consoleNdjson = consoleLogs.map((entry) => JSON.stringify(consoleRecord(entry))).join('\n');
        writeFileSync(join(outputDir, 'console.ndjson'), consoleNdjson ? `${consoleNdjson}\n` : '');
        const networkNdjson = networkLogs.map((entry) => JSON.stringify(networkRecord(entry))).join('\n');
        writeFileSync(join(outputDir, 'network.ndjson'), networkNdjson ? `${networkNdjson}\n` : '');
      },
    };
  } catch {
    clearInterval(liveTimer);
    return NOOP_STEP_SENSOR;
  }
}
