// The judge of a wait, with a gate in front of it. agent.waitFor watches a page until its judge passes a condition, and
// can't be paused or ended from outside. The gate does both through the judge's answers, so that a page can be looked
// down while the wait for it goes on (second-look.ts, earlyLook()): what the judge is sent while the page is scrolled
// is never judged but the page as it is right after, and once the look has passed the check the wait is told so. All else
// goes to the judge as it was.

import type { LanguageModelMiddleware } from 'ai';

type Generated = Awaited<ReturnType<NonNullable<LanguageModelMiddleware['wrapGenerate']>>>;

/** e2e's judgment, as its judge answers it (agent-judgment-2). */
export interface Judgment { protocolVersion: string; verdict: 'holds' | 'fails' | 'inconclusive'; explanation: string }

/** Asks the judge what the wait asks it, about this picture (PNG) instead of the wait's own when there is one. */
type Ask = (png?: Uint8Array) => PromiseLike<Generated>;

/** The config that builds the judge and the test that waits can load this file separately. */
const OPEN = Symbol.for('qa-army.wait-gate');
const held = globalThis as unknown as Record<symbol, WaitGate | undefined>;

/** How long the page is kept scrolled for the wait to see that, when it has not yet. It looks every 500 ms and judges at most every 3 s. */
const SEEN_MS = 4_000;

const judgmentIn = (result: Generated): Judgment | null => {
  try {
    const text = result.content.find((part) => part.type === 'text');
    const said = JSON.parse(text?.type === 'text' ? text.text : '') as Judgment;
    return ['holds', 'fails', 'inconclusive'].includes(said.verdict) && typeof said.explanation === 'string' ? said : null;
  } catch {
    return null;
  }
};

export class WaitGate {
  /** The judge's first answer to this wait. */
  readonly first: Promise<Judgment>;
  /** When the wait has asked its judge again after the look passed the check. */
  readonly #told: Promise<void>;
  #onFirst!: (said: Judgment) => void;
  #onTold!: () => void;
  #last: Judgment | null = null;
  /** The picture that #last is about. */
  #lastPicture: Uint8Array | null = null;
  #asking = 0;
  readonly #picture: () => Promise<Uint8Array | null>;
  #scrolled: Promise<void> | null = null;
  #held = false;
  /** The next picture may still be of the scrolled page. */
  #unsure = false;
  #moved: Promise<void> | null = null;
  #passed: { explanation: string; still: () => Promise<boolean> } | null = null;

  /** `picture` is the screen as it is now, or null when none can be taken or kept. */
  constructor(picture: () => Promise<Uint8Array | null>) {
    this.#picture = picture;
    this.first = new Promise((resolve) => (this.#onFirst = resolve));
    this.#told = new Promise((resolve) => (this.#onTold = resolve));
  }

  /** The gate in front of the judge from now until close(). */
  static open(picture: () => Promise<Uint8Array | null>): WaitGate {
    return (held[OPEN] = new WaitGate(picture));
  }

  static current(): WaitGate | undefined {
    return held[OPEN];
  }

  close(): void {
    if (held[OPEN] === this) delete held[OPEN];
  }

  /**
   * Lets the wait end as passed the next time that it asks its judge, if `still` finds the page as it was judged. The
   * wait asks only when the screen changes, so `move` moves the page until `told` and puts it back.
   */
  async pass(explanation: string, still: () => Promise<boolean>, move: (told: Promise<void>) => Promise<void>): Promise<void> {
    this.#passed = { explanation, still };
    await (this.#moved = move(this.#told));
  }

  /** Something the picture need not show has changed: the judge's last answer is no answer to the same picture any more. */
  changed(): void {
    this.#lastPicture = null;
  }

  /** What the look said, while that goes for the page as it is now. Once it does not, the judge has the word again. */
  async passed(): Promise<string | null> {
    if (this.#passed && !(await this.#passed.still())) this.#passed = null;
    return this.#passed?.explanation ?? null;
  }

  /**
   * Runs `look`, which scrolls the page and puts it back. It has to call `seen` before it does: the wait takes its next
   * picture only when its judge has answered, so once it is held here no picture of the scrolled page is on its way.
   * A message that comes and goes before the page is back can be missed, when the look does not pass the check.
   */
  async whileScrolled<T>(look: (seen: () => Promise<void>) => Promise<T>, signal: AbortSignal): Promise<T> {
    let back!: () => void;
    this.#held = false;
    this.#scrolled = new Promise((resolve) => (back = resolve));
    // What the judge is on already was photographed before the page was scrolled.
    const settled = () => this.#held || this.#asking > 0;
    try {
      return await look(async () => {
        for (const until = Date.now() + SEEN_MS; !settled() && !signal.aborted && Date.now() < until; ) await new Promise((resolve) => setTimeout(resolve, 50));
      });
    } finally {
      this.#unsure = !settled();
      this.#scrolled = null;
      back();
    }
  }

  /** Answers a call of the wait's judge. `picture` is the one in the call. */
  async through(ask: Ask, picture: Uint8Array | null, signal: AbortSignal | undefined): Promise<Generated> {
    if (this.#passed) {
      const passed = await this.passed();
      this.#onTold();
      if (passed !== null) return this.#say('holds', passed);
      // The page is another one by now, and the wait's picture is of it moved.
      await this.#moved;
      return this.#judgeNow(ask);
    }
    if (this.#scrolled) {
      this.#held = true;
      await Promise.race([this.#scrolled, new Promise((resolve) => signal?.addEventListener('abort', resolve, { once: true }))]);
      return signal?.aborted ? this.#notYet() : this.#judgeNow(ask);
    }
    const unsure = this.#unsure;
    this.#unsure = false;
    if (unsure) return this.#judgeNow(ask);
    return this.#repeated(picture) ?? this.#judge(ask, picture);
  }

  /** The wait would look again only after 3 s, and a message can be gone by then. */
  async #judgeNow(ask: Ask): Promise<Generated> {
    const png = await this.#picture();
    if (!png) return this.#notYet();
    return this.#repeated(png) ?? this.#judge(() => ask(png), png);
  }

  /**
   * The judge's last answer, when this is the very picture that it was about. The judge takes seconds in which the wait
   * sees nothing, and after a look the page is often as it was before.
   */
  #repeated(picture: Uint8Array | null): Generated | null {
    if (!picture || !this.#last || !this.#lastPicture || Buffer.compare(picture, this.#lastPicture) !== 0) return null;
    return this.#say(this.#last.verdict, this.#last.explanation);
  }

  async #judge(ask: Ask, picture: Uint8Array | null): Promise<Generated> {
    this.#asking++;
    try {
      const result = await ask();
      const said = judgmentIn(result);
      if (!said) return result;
      this.#last = said;
      this.#lastPicture = picture;
      this.#onFirst(said);
      return result;
    } finally {
      this.#asking--;
    }
  }

  /** What the judge last said of the page as it was. */
  #notYet(): Generated {
    return this.#say('inconclusive', this.#last?.explanation ?? 'The page is still being looked at.');
  }

  #say(verdict: Judgment['verdict'], explanation: string): Generated {
    const none = { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 };
    return {
      content: [{ type: 'text', text: JSON.stringify({ protocolVersion: 'agent-judgment-2', explanation, verdict }) }],
      finishReason: { unified: 'stop', raw: undefined },
      usage: { inputTokens: none, outputTokens: { total: 0, text: 0, reasoning: 0 } },
      warnings: [],
    };
  }
}
