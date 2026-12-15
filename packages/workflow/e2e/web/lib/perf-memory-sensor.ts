import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page, BrowserContext } from 'playwright';
import { attachPerfMemorySensor } from '../../../../runner/perf-memory-sensor.js';

export interface StepSensorHandle {
  beginStep(meta?: { consoleCount?: number; networkCount?: number }): Promise<unknown>;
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
  endStep: async () => {},
  flushToOutputDir: () => {},
};

export async function createE2ePerfMemorySensor(
  context: BrowserContext | undefined | null,
  page: Page | unknown,
  projectId?: string,
): Promise<StepSensorHandle> {
  if (
    !context
    || !page
    || typeof (page as { on?: unknown }).on !== 'function'
    || typeof (context as { newCDPSession?: unknown }).newCDPSession !== 'function'
  ) {
    return NOOP_STEP_SENSOR;
  }
  const playwrightPage = page as Page;
  const startedAtMs = Date.now();
  const consoleLogs: Array<{ monotonicMs: number; observedAt: string; payload: { level: string; text: string; source: string } }> = [];
  const networkLogs: Array<{ requestId: string; monotonicMs: number; observedAt: string; kind: string; payload: Record<string, unknown> }> = [];
  let reqCounter = 0;
  const reqIds = new WeakMap<object, { id: string; startedMs: number }>();
  const nextReqId = () => `req_${createHash('sha256').update(`${startedAtMs}:${++reqCounter}`).digest('hex').slice(0, 24)}`;

  try {
    playwrightPage.on('console', (msg) => {
      const loc = msg.location();
      consoleLogs.push({
        monotonicMs: Math.max(0, Date.now() - startedAtMs),
        observedAt: new Date().toISOString(),
        payload: { level: msg.type(), text: redact(msg.text()), source: loc?.url ? safePathUrl(loc.url) : 'page' },
      });
    });
    playwrightPage.on('pageerror', (err) => {
      consoleLogs.push({
        monotonicMs: Math.max(0, Date.now() - startedAtMs),
        observedAt: new Date().toISOString(),
        payload: { level: 'error', text: redact(err?.message ?? String(err)), source: 'pageerror' },
      });
    });
    playwrightPage.on('request', (req) => {
      const id = nextReqId();
      const monotonicMs = Math.max(0, Date.now() - startedAtMs);
      reqIds.set(req, { id, startedMs: monotonicMs });
      networkLogs.push({
        requestId: id,
        monotonicMs,
        observedAt: new Date().toISOString(),
        kind: 'network.request',
        payload: { url: safePathUrl(req.url()), method: req.method(), resource_type: req.resourceType() },
      });
    });
    playwrightPage.on('response', (res) => {
      const req = res.request();
      const monotonicMs = Math.max(0, Date.now() - startedAtMs);
      const tracked = reqIds.get(req);
      const id = tracked?.id ?? nextReqId();
      const headers = res.headers();
      networkLogs.push({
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
    playwrightPage.on('requestfailed', (req) => {
      const monotonicMs = Math.max(0, Date.now() - startedAtMs);
      const tracked = reqIds.get(req);
      const id = tracked?.id ?? nextReqId();
      networkLogs.push({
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

    const inner = await attachPerfMemorySensor({
      context,
      getPage: () => playwrightPage,
      redactText: redact,
      safePathUrl,
      startedAtMs,
      projectId,
    });

    return {
      beginStep: () => inner.beginStep({ consoleCount: consoleLogs.length, networkCount: networkLogs.length }),
      endStep: async (beginState, info) => {
        await inner.endStep(beginState, { ...info, consoleLogs, networkLogs });
      },
      flushToOutputDir(outputDir = process.env.E2E_OUTPUT) {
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
        const consoleNdjson = consoleLogs
          .slice(-2000)
          .map((entry, idx) =>
            JSON.stringify({
              schema_version: 'browser-debugger-record.v1',
              stream: 'console',
              sequence: idx + 1,
              observed_at: entry.observedAt,
              monotonic_ms: entry.monotonicMs,
              kind: 'console',
              page_id: 'page_1',
              correlation: {},
              payload: entry.payload,
            }),
          )
          .join('\n');
        writeFileSync(join(outputDir, 'console.ndjson'), consoleNdjson ? `${consoleNdjson}\n` : '');
        const networkNdjson = networkLogs
          .slice(-4000)
          .map((entry, idx) =>
            JSON.stringify({
              schema_version: 'browser-debugger-record.v1',
              stream: 'network',
              sequence: idx + 1,
              observed_at: entry.observedAt,
              monotonic_ms: entry.monotonicMs,
              kind: entry.kind,
              page_id: 'page_1',
              correlation: { request_id: entry.requestId },
              payload: entry.payload,
            }),
          )
          .join('\n');
        writeFileSync(join(outputDir, 'network.ndjson'), networkNdjson ? `${networkNdjson}\n` : '');
      },
    };
  } catch {
    return NOOP_STEP_SENSOR;
  }
}
