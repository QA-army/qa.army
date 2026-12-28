// The console and network lines a Run captured while one step ran, for that step's attempt on the Run page.
// Records carry monotonic_ms from the start of the recording, as attempts carry replay offsets, so a step's
// window is its attempt's start to its end. Errors and warnings come first, then failed requests.
import type { BrowserDebuggerRecord } from "./model.ts";

export interface StepLogs {
  readonly console: number;
  readonly network: number;
  /** At most `limit` lines worth reading, already in words: '0:53.2 warn [canvas] history trimmed'. */
  readonly lines: readonly string[];
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

function offset(ms: number): string {
  const whole = Math.max(0, Math.floor(ms));
  return `${Math.floor(whole / 60_000)}:${String(Math.floor(whole / 1000) % 60).padStart(2, "0")}.${Math.floor((whole % 1000) / 100)}`;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname || url;
  } catch {
    return url;
  }
}

export function stepLogsOf(
  records: { readonly console: readonly BrowserDebuggerRecord[]; readonly network: readonly BrowserDebuggerRecord[] },
  from: number | null,
  to: number | null,
  limit = 5,
): StepLogs | null {
  if (from === null) return null;
  const end = to ?? Number.POSITIVE_INFINITY;
  const inside = (record: BrowserDebuggerRecord) => record.monotonicMs >= from && record.monotonicMs <= end;
  const consoleRows = records.console.filter(inside);
  const networkRows = records.network.filter(inside);
  const requests = networkRows.filter((record) => record.kind === "network.request").length || networkRows.length;
  const rank = (level: string) => (level === "error" ? 0 : level === "warn" || level === "warning" ? 1 : 2);
  const consoleLines = consoleRows
    .map((record) => ({ record, level: (text(record.payload.level) ?? text(record.payload.type) ?? "log").toLowerCase() }))
    .filter(({ level }) => rank(level) < 2)
    .sort((a, b) => rank(a.level) - rank(b.level) || a.record.monotonicMs - b.record.monotonicMs)
    .map(({ record, level }) => `${offset(record.monotonicMs)}  ${level === "warning" ? "warn" : level}  ${(text(record.payload.text) ?? text(record.payload.message) ?? "").slice(0, 160)}`);
  const failed = networkRows
    .filter((record) => record.kind === "network.failed" || (typeof record.payload.status === "number" && record.payload.status >= 400))
    .map((record) => {
      const status = record.kind === "network.failed" ? "failed" : String(record.payload.status);
      return `${offset(record.monotonicMs)}  ${text(record.payload.method) ?? "GET"} ${pathOf(text(record.payload.url) ?? "")}  ${status}`;
    });
  if (consoleRows.length === 0 && networkRows.length === 0) return null;
  return { console: consoleRows.length, network: requests, lines: [...consoleLines, ...failed].slice(0, limit) };
}
