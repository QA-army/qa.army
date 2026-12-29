// The frame each check was judged on, kept as the bytes the judge was sent.
//
// e2e judges a check (agent.assert, agent.waitFor) from one fresh observation's screenshot, but keeps
// none of it: agent.assert's evidence is a second screenshot taken after the model has answered
// (e2e agent/index.js captureEvidence), agent.waitFor keeps none, and the generic test's screenshot
// after the step is later still. On a screen that changes by itself (the Jackpots card rotates MEGA,
// NEW, MINOR, MINI every few seconds) that later frame can show something else than the judge read:
// OLY-1652's judge read "MINI $0.97 … 0 Today • $0.00 Won Today" while the step's screenshot shows
// the NEW JACKPOT card with no social proof line.
//
// e2e has no way to attach a file to a step, nor to hand out the observation it judged. So the
// agent's `judge` (the model e2e uses for judgments only; acts use `model`) is its model with this
// middleware, which writes the image of every call that carries one beside the report, before the
// call goes out:
//   <E2E_OUTPUT>/judged/<sha256>.png   the image part, byte for byte (a frame sent twice is one file)
//   <E2E_OUTPUT>/judged/ledger.jsonl   one line per call, in order: when it was sent, its file, its schema
// The worker puts the last one sent during each check's step first on that step's row (backend
// src/runs/e2e/judged.ts), so steps.json's `screenshot` is the deciding frame and every other
// screenshot of the step is kept after it. Best effort: a frame that can't be written never costs
// the judgment.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type LanguageModel, type LanguageModelMiddleware, wrapLanguageModel } from 'ai';
import { withoutPrivateValues } from './page-fields.ts';
import { type Judgment, WaitGate } from './wait-gate.ts';

export const JUDGED_DIR = 'judged';
export const JUDGED_LEDGER = `${JUDGED_DIR}/ledger.jsonl`;
export const SETTLED_CHECKS = `${JUDGED_DIR}/checks.jsonl`;

/** One judgment call that carried an image: what backend/src/runs/e2e/judged.ts reads. */
export interface JudgedFrame {
  version: 1;
  /** When the call was sent (ISO), on the clock e2e's report times its steps on. */
  at: string;
  /** Relative to E2E_OUTPUT: judged/<sha256>.png. */
  file: string;
  sha256: string;
  mediaType: string;
  /** The structured answer the call asked for (e2e's judgment is agent-judgment-2), or null. */
  schema: string | null;
}

type CallParams = Parameters<NonNullable<LanguageModelMiddleware['wrapGenerate']>>[0]['params'];
type WrappableModel = Parameters<typeof wrapLanguageModel>[0]['model'];

/** The bytes of an image part: a tagged { type: 'data' } part, or (an older spec) bare data. */
function imageBytes(part: unknown): { bytes: Uint8Array; mediaType: string } | null {
  const p = part as { type?: unknown; mediaType?: unknown; data?: unknown } | null;
  if (p?.type !== 'file' || typeof p.mediaType !== 'string' || !p.mediaType.startsWith('image')) return null;
  const tagged = p.data as { type?: unknown; data?: unknown } | null;
  const data = typeof tagged === 'object' && tagged !== null && !(tagged instanceof Uint8Array) && 'type' in tagged ? (tagged.type === 'data' ? tagged.data : undefined) : p.data;
  if (data instanceof Uint8Array) return { bytes: data, mediaType: p.mediaType };
  if (typeof data === 'string') return { bytes: new Uint8Array(Buffer.from(data, 'base64')), mediaType: p.mediaType };
  return null;
}

/** The last image a call's prompt carries: the observation a judgment quotes. */
export function judgedImage(params: Pick<CallParams, 'prompt'>): { bytes: Uint8Array; mediaType: string } | null {
  let found: { bytes: Uint8Array; mediaType: string } | null = null;
  for (const message of params.prompt) {
    if (message.role !== 'user') continue;
    for (const part of message.content) found = imageBytes(part) ?? found;
  }
  return found;
}

/** The prompt with `png` for the image judgedImage() finds in it. */
function withPicture(prompt: CallParams['prompt'], png: Uint8Array): CallParams['prompt'] {
  const at = prompt.map((message) => message.role === 'user' && message.content.some((part) => imageBytes(part) !== null)).lastIndexOf(true);
  return prompt.map((message, i) => {
    if (i !== at || message.role !== 'user') return message;
    const last = message.content.map((part) => imageBytes(part) !== null).lastIndexOf(true);
    return { ...message, content: message.content.map((part, k) => (k === last && part.type === 'file' ? { ...part, mediaType: 'image/png', data: { type: 'data' as const, data: png } } : part)) };
  });
}

const extension = (mediaType: string) => (mediaType === 'image/jpeg' ? 'jpg' : mediaType === 'image/webp' ? 'webp' : 'png');

/** Writes the frame and its ledger line; null when it couldn't. */
export function writeFrame(outDir: string, image: { bytes: Uint8Array; mediaType: string }, at: number, schema: string | null): JudgedFrame | null {
  try {
    const sha256 = createHash('sha256').update(image.bytes).digest('hex');
    const file = `${JUDGED_DIR}/${sha256}.${extension(image.mediaType)}`;
    mkdirSync(join(outDir, JUDGED_DIR), { recursive: true });
    if (!existsSync(join(outDir, file))) writeFileSync(join(outDir, file), image.bytes);
    const frame: JudgedFrame = { version: 1, at: new Date(at).toISOString(), file, sha256, mediaType: image.mediaType, schema };
    appendFileSync(join(outDir, JUDGED_LEDGER), `${JSON.stringify(frame)}\n`);
    return frame;
  } catch {
    return null;
  }
}

/** How a check ended, with everything that judged it: what backend/src/runs/e2e/judged.ts reads. */
export interface SettledCheck {
  version: 1;
  /** When its first judgment began and its last one ended (ISO), on the clock e2e's report times its steps on. */
  from: string;
  to: string;
  check: string;
  verdict: 'holds' | 'fails' | 'inconclusive';
  reason: string | null;
  /** The frame a second look decided it on, relative to E2E_OUTPUT. */
  decidedOn: string | null;
}

/** Notes how a check ended. e2e reports each judgment of a check as a step of its own, the ones overruled too. */
export function writeSettledCheck(outDir: string, check: Omit<SettledCheck, 'version'>): void {
  try {
    mkdirSync(join(outDir, JUDGED_DIR), { recursive: true });
    appendFileSync(join(outDir, SETTLED_CHECKS), `${JSON.stringify({ version: 1, ...check } satisfies SettledCheck)}\n`);
  } catch {
    // The rows then show each judgment as e2e reported it; the verdict is the same.
  }
}

type Generated = Awaited<ReturnType<NonNullable<LanguageModelMiddleware['wrapGenerate']>>>;

/** A judgment whose explanation quotes no private field: e2e puts it into its report, its errors and its logs. */
async function withoutPrivate(answer: Generated): Promise<Generated> {
  const content = await Promise.all(answer.content.map(async (part) => {
    if (part.type !== 'text') return part;
    let said: Partial<Judgment> | null;
    try {
      said = JSON.parse(part.text) as Partial<Judgment> | null;
    } catch {
      return part;
    }
    return typeof said?.explanation === 'string' ? { ...part, text: JSON.stringify({ ...said, explanation: await withoutPrivateValues(said.explanation) }) } : part;
  }));
  return { ...answer, content };
}

/** The middleware: each call's image is written before the call goes out, then the call runs as it was. */
export function judgedFramesMiddleware(outDir: string, { now = Date.now }: { now?: () => number } = {}): LanguageModelMiddleware {
  return {
    wrapGenerate: async ({ doGenerate, params, model }) => {
      const format = params.responseFormat as { type?: string; name?: string } | undefined;
      const schema = format?.type === 'json' && typeof format.name === 'string' ? format.name : null;
      const ask = async (png?: Uint8Array) => {
        const asked = png ? { ...params, prompt: withPicture(params.prompt, png) } : params;
        const image = judgedImage(asked);
        if (image) writeFrame(outDir, image, now(), schema);
        const answer = await (png ? model.doGenerate(asked) : doGenerate());
        return schema === 'agent-judgment-2' ? await withoutPrivate(answer) : answer;
      };
      const gate = schema === 'agent-judgment-2' ? WaitGate.current() : undefined;
      return gate ? gate.through(ask, judgedImage(params)?.bytes ?? null, params.abortSignal) : ask();
    },
  };
}

/** `model` with every judged frame recorded under `outDir`; the same provider and model id. */
export function recordJudgedFrames(model: WrappableModel, outDir: string, options: { now?: () => number } = {}): Exclude<LanguageModel, string> {
  return wrapLanguageModel({ model, middleware: judgedFramesMiddleware(outDir, options) });
}

/** Every line of the ledger under `outDir`, in order; a line cut short is skipped. */
export function readLedger(outDir: string): JudgedFrame[] {
  let text: string;
  try {
    text = readFileSync(join(outDir, JUDGED_LEDGER), 'utf8');
  } catch {
    return [];
  }
  const frames: JudgedFrame[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      frames.push(JSON.parse(line) as JudgedFrame);
    } catch {
      // The attempt killed mid-write: that line's frame is lost, never the others.
    }
  }
  return frames;
}
