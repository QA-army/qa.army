import type { BrowserDebuggerRecord, BrowserMetrics } from "./model";

/** Captured rows are immutable. Request IDs group traffic, not record identity. */
/** By time first: a browser restarted inside the Run numbers its records from 1 again. */
export function byCapture(a: BrowserDebuggerRecord, b: BrowserDebuggerRecord): number {
  return Date.parse(a.observedAt) - Date.parse(b.observedAt) || a.sequence - b.sequence;
}

export function mergeCapturedRecords(previous: readonly BrowserDebuggerRecord[] | null, incoming: readonly BrowserDebuggerRecord[]): readonly BrowserDebuggerRecord[] {
  const identity = (record: BrowserDebuggerRecord) => JSON.stringify([record.pageId, record.sequence, record.monotonicMs, record.observedAt, record.kind]);
  const captured = new Map((previous ?? []).map(record => [identity(record), record]));
  for (const record of incoming) if (!captured.has(identity(record))) captured.set(identity(record), record);
  return [...captured.values()].sort(byCapture);
}

export function mergeMetrics(previous: BrowserMetrics | null, incoming: BrowserMetrics): BrowserMetrics {
  return {
    creditsUsed: incoming.creditsUsed ?? previous?.creditsUsed ?? null,
    browserTimeCreditsUsed: incoming.browserTimeCreditsUsed ?? previous?.browserTimeCreditsUsed ?? null,
    proxyDataCreditsUsed: incoming.proxyDataCreditsUsed ?? previous?.proxyDataCreditsUsed ?? null,
  };
}
