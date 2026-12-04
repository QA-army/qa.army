// A "Watch: …" Verify step's frames, put on its row. The generic test judges a claim about motion from
// a burst of screenshots taken straight from the phone (e2e/mobile/lib/watch.ts), which e2e's report
// can't hold: e2e has no way to attach a file to a step. So the test writes them beside the report,
// <E2E_OUTPUT>/watch/<step>-<frame>.png and <step>.json, then takes one app.screenshot labelled with the
// step's title, which gives the watch its row in the report at the right place. Here that row gets the
// frames before its own screenshot, becomes a check (api "watch") that starts with the burst, and
// carries the judge's verdict; keepE2eEvidence then keeps every frame as step-<n>-<k>.png.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type StepActivity, WATCH_API } from '../steps.ts';
import type { ParsedStep } from './report.ts';

/** Beside the report, under E2E_OUTPUT. */
export const WATCH_DIR = 'watch';

/** What e2e/mobile/lib/watch.ts writeWatchRecord writes. */
export interface WatchRecord {
  version: 1;
  /** The plan step, 1-based. */
  step: number;
  /** The step's title: the label of the app.screenshot row it goes on. */
  title: string;
  claim: string;
  /** When the first frame was asked for (ISO). */
  startedAt: string;
  durationMs: number;
  /** Relative to E2E_OUTPUT, in order; atMs after the first frame. */
  frames: Array<{ file: string; atMs: number }>;
  /** Null when the judge never answered. */
  verdict: { passed: boolean; reason: string } | null;
}

/** A frame the test wrote: watch/<step>-<frame>.png, nothing outside watch/. */
const FRAME_FILE = /^watch\/\d+-\d+\.png$/;

function isRecord(value: unknown): value is WatchRecord {
  const r = value as Partial<WatchRecord> | null;
  return (
    typeof r === 'object' &&
    r !== null &&
    r.version === 1 &&
    Number.isSafeInteger(r.step) &&
    typeof r.title === 'string' &&
    typeof r.claim === 'string' &&
    typeof r.startedAt === 'string' &&
    Number.isFinite(r.durationMs) &&
    Array.isArray(r.frames) &&
    r.frames.every((f) => typeof f?.file === 'string' && FRAME_FILE.test(f.file) && Number.isFinite(f.atMs)) &&
    (r.verdict === null || (typeof r.verdict?.passed === 'boolean' && typeof r.verdict.reason === 'string'))
  );
}

/** Every watch record the attempt wrote, in step order; one that doesn't read as a record is skipped. */
export async function readWatches(outDir: string): Promise<WatchRecord[]> {
  const names = await readdir(join(outDir, WATCH_DIR)).catch(() => [] as string[]);
  const records: WatchRecord[] = [];
  for (const name of names.filter((n) => /^\d+\.json$/.test(n))) {
    try {
      const value: unknown = JSON.parse(await readFile(join(outDir, WATCH_DIR, name), 'utf8'));
      if (isRecord(value)) records.push(value);
    } catch {
      // A record cut short (the attempt killed mid-write) costs its frames, never the run's evidence.
    }
  }
  return records.sort((a, b) => a.step - b.step);
}

/**
 * The rows with each watch's frames on its row: the first app.screenshot row labelled with its title
 * that no earlier watch took. `toReportPath` turns a record's file (relative to E2E_OUTPUT) into a path
 * relative to the report's directory, as a row's screenshots are. A record with no row changes nothing.
 */
export function withWatches(rows: readonly ParsedStep[], records: readonly WatchRecord[], toReportPath: (file: string) => string): ParsedStep[] {
  const out = [...rows];
  const taken = new Set<number>();
  for (const record of records) {
    const at = out.findIndex((row, i) => !taken.has(i) && row.kind === 'app' && (row.api ?? 'app.screenshot') === 'app.screenshot' && row.label === record.title);
    const anchor = out[at];
    if (!anchor) continue;
    taken.add(at);
    const startMs = Date.parse(record.startedAt);
    const endMs = Date.parse(anchor.startedAt) + anchor.durationMs;
    const timed = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs;
    const verdict = record.verdict;
    const times = record.frames.map((f) => `+${f.atMs}`).join(', ');
    const span = ((record.frames.at(-1)?.atMs ?? 0) / 1000).toFixed(1);
    const check: StepActivity = {
      kind: 'assertion',
      type: 'ASSERT',
      command: WATCH_API,
      summary: `Watched ${record.frames.length} frames over ${span} s (${times} ms)`,
      expectation: record.claim,
      ...(verdict ? { reason: verdict.reason } : {}),
      judgedFrom: { screenshot: true, dom: false, degraded: null, logs: null },
      status: verdict ? (verdict.passed ? 'PASSED' : 'FAILED') : 'ERROR',
      startedAtMs: Number.isFinite(startMs) ? startMs : null,
      durationMs: record.durationMs,
    };
    out[at] = {
      ...anchor,
      kind: WATCH_API,
      api: WATCH_API,
      screenshots: [...record.frames.map((f) => toReportPath(f.file)), ...anchor.screenshots],
      ...(timed ? { startedAt: record.startedAt, durationMs: endMs - startMs } : {}),
      activities: [check, ...(anchor.activities ?? [])],
      ...(verdict?.passed === false ? { status: 'failed' as const, error: verdict.reason } : {}),
    };
  }
  return out;
}
