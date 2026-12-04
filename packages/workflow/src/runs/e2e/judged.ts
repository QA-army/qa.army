// The frame each check was judged on, first on its row. e2e judges a check (agent.assert,
// agent.waitFor) from one fresh observation's screenshot and keeps none of it: agent.assert's own
// screenshot is taken after the model answered, agent.waitFor keeps none, and the generic test's
// screenshot after the step is later still. On a screen that changes by itself (OLY-1652's Jackpots
// card rotates every few seconds) that later frame contradicted the verdict: the judge read the MINI
// card, the stored screenshot showed NEW JACKPOT.
//
// So the agent's judge writes every image it is sent beside the report (e2e/mobile/lib/judged.ts):
// <E2E_OUTPUT>/judged/<sha256>.png and judged/ledger.jsonl, one line per call, in order, with when it
// was sent. A check's deciding frame is the last one sent within its row's time (a wait judges once
// per round; its last round is the one its verdict, or its timeout, reports). It goes first on the
// row as `judgedScreenshot`: keepE2eEvidence stores it as step-<n>-judged.png, the row's `screenshot`,
// and every other screenshot of the row after it as step-<n>-<k>.png, extras that decided nothing.
// A frame whose bytes don't match its sha256, or a row with no frame in its time (judged from the
// elements alone), is left as it was.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CHECK_APIS } from '../steps.ts';
import type { ParsedStep } from './report.ts';

/** Beside the report, under E2E_OUTPUT. */
export const JUDGED_DIR = 'judged';
export const JUDGED_LEDGER = `${JUDGED_DIR}/ledger.jsonl`;

/** A ledger line, as e2e/mobile/lib/judged.ts writes it. */
export interface JudgedFrame {
  version: 1;
  /** When the call was sent (ISO). */
  at: string;
  /** Relative to E2E_OUTPUT. */
  file: string;
  sha256: string;
  mediaType: string;
  /** The structured answer the call asked for (e2e's judgment: agent-judgment-2). */
  schema: string | null;
}

/** A judged frame the worker can use: its bytes were read and match its sha256. */
export interface KeptFrame {
  atMs: number;
  /** Relative to E2E_OUTPUT. */
  file: string;
  sha256: string;
}

/** A frame the agent's judge wrote: judged/<sha256>.<png|jpg|webp>, nothing outside judged/. */
const FRAME_FILE = /^judged\/([0-9a-f]{64})\.(png|jpg|webp)$/;

function isFrame(value: unknown): value is JudgedFrame {
  const f = value as Partial<JudgedFrame> | null;
  return typeof f === 'object' && f !== null && f.version === 1 && typeof f.at === 'string' && Number.isFinite(Date.parse(f.at)) && typeof f.file === 'string' && FRAME_FILE.exec(f.file)?.[1] === f.sha256;
}

/**
 * The judge's frames of an attempt, in the order they were sent: each ledger line that names a file
 * under judged/ whose bytes hash to its sha256. A line cut short, or a frame missing or changed, is
 * skipped: it costs that frame, never the run's evidence.
 */
export async function readJudgedFrames(outDir: string): Promise<KeptFrame[]> {
  const text = await readFile(join(outDir, JUDGED_LEDGER), 'utf8').catch(() => '');
  const frames: KeptFrame[] = [];
  const checked = new Map<string, boolean>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isFrame(value)) continue;
    if (!checked.has(value.file)) {
      const bytes = await readFile(join(outDir, value.file)).catch(() => null);
      checked.set(value.file, bytes !== null && createHash('sha256').update(bytes).digest('hex') === value.sha256);
    }
    if (checked.get(value.file)) frames.push({ atMs: Date.parse(value.at), file: value.file, sha256: value.sha256 });
  }
  return frames;
}

/**
 * Each check row with its deciding frame: the last judged frame sent within the row's time, as
 * `judgedScreenshot` (relative to the report's directory, as a row's screenshots are, by
 * `toReportPath`). Only checks (CHECK_APIS): a login's extract also reads the screen, but claims nothing.
 */
export function withJudgedFrames(rows: readonly ParsedStep[], frames: readonly KeptFrame[], toReportPath: (file: string) => string): ParsedStep[] {
  return rows.map((row) => {
    if (!row.api || !CHECK_APIS.has(row.api)) return row;
    const fromMs = Date.parse(row.startedAt);
    const toMs = fromMs + row.durationMs;
    if (!Number.isFinite(toMs)) return row;
    const deciding = frames.filter((f) => f.atMs >= fromMs && f.atMs <= toMs).at(-1);
    return deciding ? { ...row, judgedScreenshot: toReportPath(deciding.file) } : row;
  });
}
