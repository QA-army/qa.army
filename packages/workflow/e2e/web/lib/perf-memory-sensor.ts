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
  const consoleLogs: Array<{ monotonicMs: number; payload: { level: string; text: string; source: string } }> = [];
  const networkLogs: Array<{ requestId: string; monotonicMs: number; kind: string; payload: Record<string, unknown> }> = [];
  let reqCounter = 0;
  const reqIds = new WeakMap<object, string>();

  try {
    playwrightPage.on('console', (msg) => {
      const loc = msg.location();
      consoleLogs.push({
        monotonicMs: Math.max(0, Date.now() - startedAtMs),
        payload: { level: msg.type(), text: redact(msg.text()), source: loc?.url ? safePathUrl(loc.url) : 'page' },
      });
    });
    playwrightPage.on('pageerror', (err) => {
      consoleLogs.push({
        monotonicMs: Math.max(0, Date.now() - startedAtMs),
        payload: { level: 'error', text: redact(err?.message ?? String(err)), source: 'pageerror' },
      });
    });
    playwrightPage.on('request', (req) => {
      const id = `req_${++reqCounter}`;
      reqIds.set(req, id);
      networkLogs.push({
        requestId: id,
        monotonicMs: Math.max(0, Date.now() - startedAtMs),
        kind: 'network.request',
        payload: { url: safePathUrl(req.url()), method: req.method() },
      });
    });
    playwrightPage.on('response', (res) => {
      const req = res.request();
      const id = reqIds.get(req) ?? `req_${++reqCounter}`;
      networkLogs.push({
        requestId: id,
        monotonicMs: Math.max(0, Date.now() - startedAtMs),
        kind: 'network.response',
        payload: { url: safePathUrl(res.url()), method: req.method(), status: res.status() },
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
      },
    };
  } catch {
    return NOOP_STEP_SENSOR;
  }
}
