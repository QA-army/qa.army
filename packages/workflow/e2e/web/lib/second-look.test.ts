import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { setActiveWebSurface } from './live-frame-capture.ts';
import { earlyLook, isOnPage, ScreenTrail } from './second-look.ts';
import { WaitGate } from './wait-gate.ts';

function fakeJsonModel(modelId: string, respond: () => unknown) {
  const calls: unknown[] = [];
  const model: LanguageModelV3 = {
    specificationVersion: 'v3',
    provider: 'test',
    modelId,
    supportedUrls: {},
    async doGenerate(params) {
      calls.push(params);
      return {
        content: [{ type: 'text', text: JSON.stringify(respond()) }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      };
    },
    async doStream() {
      throw new Error('unexpected stream');
    },
  };
  return { calls, model };
}

test('isOnPage uses fastModel when provided and falls back to model when omitted', async () => {
  const fakePage = {
    frames: () => [],
    evaluate: async () => 'Refunds arrive within 14 days.',
  } as unknown as Parameters<typeof isOnPage>[0];

  const primary = fakeJsonModel('primary-sonnet', () => ({ onPage: false }));
  const fast = fakeJsonModel('fast-haiku', () => ({ onPage: true }));

  const viaFast = await isOnPage(fakePage, {
    model: primary.model,
    fastModel: fast.model,
    check: 'The page mentions 14 days for refunds.',
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(viaFast, true);
  assert.equal(fast.calls.length, 1);
  assert.equal(primary.calls.length, 0);

  const viaPrimaryFallback = await isOnPage(fakePage, {
    model: primary.model,
    check: 'The page mentions 14 days for refunds.',
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(viaPrimaryFallback, false);
  assert.equal(primary.calls.length, 1);
});

test('ScreenTrail passes 768x768 screencast bounds and css-scale disabled-animation JPEG screenshot options', async () => {
  const screenshotOpts: Array<Record<string, unknown>> = [];
  const cdpCalls: Array<{ method: string; params: unknown }> = [];
  const handlers = new Map<string, (payload: unknown) => void>();

  const fakeCdp = {
    on(event: string, fn: (payload: unknown) => void) {
      handlers.set(event, fn);
    },
    async send(method: string, params?: unknown) {
      cdpCalls.push({ method, params });
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f1' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Page.startScreencast') {
        queueMicrotask(() => {
          handlers.get('Page.screencastFrame')?.({
            data: Buffer.from([0xff, 0xd8, 0xff]).toString('base64'),
            sessionId: 1,
            metadata: { timestamp: 1 },
          });
        });
      }
      return {};
    },
    async detach() {},
  };

  const fakePage = {
    url: () => 'https://example.test/pricing',
    frames: () => [],
    locator: () => ({}),
    context: () => ({
      newCDPSession: async () => fakeCdp,
    }),
    screenshot: async (opts: Record<string, unknown>) => {
      screenshotOpts.push(opts);
      return Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    },
  };

  setActiveWebSurface(() => ({ page: () => fakePage as never, context: () => fakePage.context() as never }));
  try {
    const trail = new ScreenTrail();
    await trail.start('Open pricing');
    await trail.stop();
  } finally {
    setActiveWebSurface(undefined);
  }

  const startCast = cdpCalls.find((c) => c.method === 'Page.startScreencast');
  assert.deepEqual(startCast?.params, { format: 'jpeg', quality: 80, maxWidth: 768, maxHeight: 768 });
  assert.equal(screenshotOpts.length, 2);
  for (const opts of screenshotOpts) {
    assert.equal(opts.type, 'jpeg');
    assert.equal(opts.quality, 80);
    assert.equal(opts.scale, 'css');
    assert.equal(opts.animations, 'disabled');
  }
});

test('earlyLook uses fastModel for isOnPage text pre-check and primary model for lookAgain', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'qa-second-look-'));
  const screenshotOpts: Array<Record<string, unknown>> = [];
  let scrollTop = 0;

  const areaHandle = {
    async evaluate(fn: (el: unknown, arg?: number) => unknown, arg?: number) {
      if (arg !== undefined) {
        scrollTop = arg;
        return true;
      }
      const src = fn.toString();
      if (src.includes('scrollTop')) {
        return { top: scrollTop, view: 600, all: 1800 };
      }
      return true;
    },
    async dispose() {},
  };

  const fakePage = {
    url: () => 'https://example.test/long',
    frames: () => [],
    locator: () => ({}),
    waitForTimeout: async () => {},
    screenshot: async (opts: Record<string, unknown>) => {
      screenshotOpts.push(opts);
      return Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    },
    evaluateHandle: async () => areaHandle,
    evaluate: async (fn: (arg?: unknown) => unknown) => {
      const src = fn.toString();
      if (src.includes('checkVisibility')) return true;
      if (src.includes('timeOrigin') && src.includes('pathname')) {
        return { page: '1 /long', text: 'Refunds arrive within 14 days.' };
      }
      if (src.includes('scrollBy')) return { left: 0, top: 0, page: 1 };
      if (src.includes('scrollTo')) return undefined;
      return 'Refunds arrive within 14 days.';
    },
  };

  const primary = fakeJsonModel('primary-sonnet', () => ({
    claims: [
      {
        claim: 'Refunds arrive within 14 days',
        reason: 'The refunds section states refunds arrive within 14 days.',
        screens: [2],
        clicked: 'about_no_click',
        verdict: 'holds',
      },
    ],
  }));
  const fast = fakeJsonModel('fast-haiku', () => ({ onPage: true }));
  const gate = WaitGate.open(async () => new Uint8Array([1, 2, 3]));
  setActiveWebSurface(() => ({ page: () => fakePage as never, context: () => ({}) as never }));

  try {
    // Seed gate.first with a non-holding first judgment so earlyLook proceeds.
    await gate.through(
      async () => ({
        content: [{
          type: 'text',
          text: JSON.stringify({
            protocolVersion: 'agent-judgment-2',
            verdict: 'fails',
            explanation: 'Not visible on the first screen.',
          }),
        }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      }),
      new Uint8Array([1, 2, 3]),
      undefined,
    );

    const ac = new AbortController();
    const lookPromise = earlyLook({
      model: primary.model,
      fastModel: fast.model,
      context: 'Test context',
      check: 'The page says refunds arrive within 14 days.',
      outDir,
      checkedAt: Date.now(),
      until: Date.now() + 60_000,
      gate,
      signal: ac.signal,
    });

    // Simulate e2e's waitFor polling loop so whileScrolled and stir complete immediately.
    let done = false;
    const poller = (async () => {
      while (!done) {
        await new Promise((r) => setTimeout(r, 50));
        await gate.through(
          async () => ({
            content: [{
              type: 'text',
              text: JSON.stringify({
                protocolVersion: 'agent-judgment-2',
                verdict: 'fails',
                explanation: 'Not visible on the first screen.',
              }),
            }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
            warnings: [],
          }),
          new Uint8Array([4, 5, 6]),
          undefined,
        );
      }
    })();

    const result = await lookPromise;
    done = true;
    await poller;
    assert.ok(result !== null);
    assert.match(result.decidedOn ?? '', /^judged\/[0-9a-f]+\.jpg$/);
    assert.equal(fast.calls.length, 1, 'isOnPage boolean pre-check must call fastModel');
    assert.equal(primary.calls.length, 1, 'lookAgain full claim evaluation must call primary model');
    assert.ok(screenshotOpts.length >= 2);
    for (const opts of screenshotOpts) {
      assert.equal(opts.type, 'jpeg');
      assert.equal(opts.scale, 'css');
      assert.equal(opts.animations, 'disabled');
    }
  } finally {
    setActiveWebSurface(undefined);
    gate.close();
    rmSync(outDir, { recursive: true, force: true });
  }
});
