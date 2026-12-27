// Bugs where someone following a Run saw nothing, saw old things, or could have seen what must not be shown.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { mock } from 'node:test';
import fc from 'fast-check';
import type { WebPlanCapturePolicy, RunJob } from '../../src/runs/engine.ts';
import { liveViewHiddenFor, resolveEffectiveCapturePolicy } from '../../src/runs/e2e/device-engine.ts';
import { CONSOLE_NDJSON_FILE, NETWORK_NDJSON_FILE, VIDEO_FILE } from '../../src/runs/e2e/evidence.ts';
import { liveViewReport, startDirLiveFrameForwarder } from '../../src/runs/live-frame.ts';
import { MidsceneDeviceEngine } from '../../src/runs/midscene/engine.ts';
import { png } from './support/png.ts';
import { FakeContext, type FakePage, fakeSessions, WatchedEvidence, webJob } from './support/session.ts';

// Each attempt's own line in the worker's log is checked below; here it would only be noise.
mock.method(console, 'warn', () => {});
const root = mkdtempSync(join(tmpdir(), 'qa-live-properties-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
const folder = () => mkdtempSync(join(root, 'case-'));

const policies: readonly (WebPlanCapturePolicy | undefined)[] = [undefined, 'STANDARD', 'SANITIZED_FULL_CHROME', 'ENTIRE_ATTEMPT_NO_VIDEO'];
const stepType = fc.constantFrom('act', 'assert', 'login', 'signup', 'verify_otp', 'screenshot');
const jobWith = (types: string[], capturePolicy?: WebPlanCapturePolicy) =>
  webJob({ steps: types.map((type) => ({ type, title: 'A step' })) as RunJob['steps'], ...(capturePolicy ? { capturePolicy } : {}) });

async function opened(job: RunJob) {
  const { manager, launched, watched } = fakeSessions(folder(), new WatchedEvidence());
  const handle = await manager.openSession({ job });
  await manager.finalizeSession(handle);
  return { recorded: launched[0]!.recordVideo !== undefined, watched: watched[0]! };
}

test('ee20c5f: Live View shows a Run exactly when its recording is kept, sign-in and sign-up included', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(stepType, { minLength: 1, maxLength: 4 }), fc.constantFrom(...policies), async (types, policy) => {
      const job = jobWith(types, policy);
      const { recorded, watched } = await opened(job);
      assert.equal(watched, recorded);
      assert.equal(watched, policy !== 'ENTIRE_ATTEMPT_NO_VIDEO');
      assert.equal(liveViewHiddenFor(resolveEffectiveCapturePolicy(job)), !watched);
    }),
    { numRuns: 60 },
  );
});

test('ee20c5f: a Run that opens a sign-in link is hidden in a step-by-step session too', { todo: 'the session manager reads job.capturePolicy alone, so a verify_link step without one is recorded and shown' }, async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(stepType, { maxLength: 3 }), async (types) => {
      const job = jobWith([...types, 'verify_link']);
      assert.equal(liveViewHiddenFor(resolveEffectiveCapturePolicy(job)), true);
      assert.deepEqual(await opened(job), { recorded: false, watched: false });
    }),
    { numRuns: 20 },
  );
});

const act = fc.record({ tab: fc.nat(3), what: fc.constantFrom('console', 'network', 'tab'), times: fc.constantFrom(1, 2, 700, 2_500) });

test('07ca2e0: the stored log and what a viewer gets both end with the newest records, each with its own tab and place', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(act, { minLength: 1, maxLength: 6 }), async (acts) => {
      mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
      try {
        const evidence = new WatchedEvidence();
        const { manager, contexts } = fakeSessions(folder(), evidence);
        const handle = await manager.openSession({ job: webJob() });
        const context = contexts[0]!;
        const said: { stream: 'console' | 'network'; tab: number; n: number }[] = [];
        let n = 0;
        for (const { tab, what, times } of acts) {
          if (what === 'tab') context.open();
          else for (let i = 0; i < times; i++) {
            const at = tab % context.tabs.length;
            said.push({ stream: what as 'console' | 'network', tab: at + 1, n: ++n });
            if (what === 'console') context.tabs[at]!.say(`#${n}`);
            else context.tabs[at]!.request(`https://app.example/${n}`);
          }
          mock.timers.tick(1_000);
          await new Promise((resolve) => setImmediate(resolve));
          await new Promise((resolve) => setImmediate(resolve));
        }
        await manager.finalizeSession(handle);
        const seenBy = (records: Record<string, unknown>[]) =>
          records.map((r) => ({ tab: Number(String(r.page_id).slice(5)), n: Number(/\d+$/.exec(JSON.stringify((r.payload as { text?: string; url?: string }).text ?? (r.payload as { url?: string }).url).replaceAll('"', ''))![0]) }));
        for (const [stream, file, limit, live] of [['console', CONSOLE_NDJSON_FILE, 2_000, 200], ['network', NETWORK_NDJSON_FILE, 4_000, 400]] as const) {
          const all = said.filter((s) => s.stream === stream).map(({ tab, n: number }) => ({ tab, n: number }));
          const stored = (await evidence.text(file))!.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
          assert.deepEqual(seenBy(stored), all.slice(-limit));
          assert.deepEqual(stored.map((r) => r.sequence), all.map((_, i) => i + 1).slice(-limit));
          const shown = evidence.activity.at(-1)?.[stream] ?? [];
          assert.deepEqual(seenBy(shown as Record<string, unknown>[]), all.slice(-live));
        }
        const revisions = evidence.activity.map((a) => a.revision);
        assert.ok(revisions.every((r, i) => i === 0 || r > revisions[i - 1]!));
      } finally {
        mock.timers.reset();
      }
    }),
    { numRuns: 25 },
  );
});

/** A whole Run by the Midscene engine. */
async function midsceneRun(job: RunJob, agent: (page: FakePage) => Record<string, unknown>) {
  const evidence = new WatchedEvidence();
  const context = new FakeContext();
  const browser = { newContext: async (o: unknown) => ((launched = o), context), close: async () => {} };
  let launched: unknown;
  const engine = new MidsceneDeviceEngine({
    evidence, workDir: folder(), ffmpeg: 'false', needsUser: false,
    env: { MIDSCENE_MODEL_API_KEY: 'k', MIDSCENE_MODEL_NAME: 'm' },
    farm: { preflight: async () => {}, prepare: async () => ({ sessionId: 's', target: 'web', device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'real' }, appRef: '', env: {}, release: async () => {} }), sweep: async () => {}, collect: async () => {}, scrubEnv: (env: object) => env } as never,
    launcher: { launch: async () => browser } as never,
    createAgent: (page) => ({ destroy: async () => {}, ...agent(page as never) }) as never,
  });
  const result = await engine.execute(job, { attempt: 1, signal: new AbortController().signal, userRef: null, record: async () => {}, onStepResult: async () => {} } as never);
  return { result, evidence, launched: launched as { recordVideo?: unknown } };
}

const anyJob = fc.tuple(fc.array(fc.constantFrom('act', 'assert', 'screenshot', 'signup', 'verify_otp', 'verify_link'), { minLength: 1, maxLength: 4 }), fc.constantFrom(...policies));
/** Waits for `work` while the clock moves on. */
async function whileFollowed<T>(work: Promise<T>): Promise<T> {
  let over = false;
  const ended = work.finally(() => (over = true));
  ended.catch(() => {});
  while (!over) {
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(1_000);
  }
  return ended;
}

async function followed([types, policy]: [string[], WebPlanCapturePolicy | undefined]) {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  try {
    const job = jobWith(types, policy);
    // Long enough for a viewer to be given something, on a site that says something.
    const slow = (page: FakePage) => async () => {
      page.say('One more line');
      for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
    };
    const run = await whileFollowed(midsceneRun(job, (page) => ({ aiAct: slow(page), aiAssert: slow(page) })));
    return { hidden: liveViewHiddenFor(resolveEffectiveCapturePolicy(job)), ...run };
  } finally {
    mock.timers.reset();
  }
}

test('07ca2e0: a protected Run by the fallback runner shows a viewer none of its console or network', async () => {
  await fc.assert(
    fc.asyncProperty(anyJob, async (job) => {
      const { hidden, evidence } = await followed(job);
      const quiet = job[0].every((type) => type === 'screenshot');
      assert.equal(evidence.activity.length > 0, !hidden && !quiet);
    }),
    { numRuns: 30 },
  );
});

test('07ca2e0: a protected Run by the fallback runner is not recorded or shown either', { todo: 'MidsceneDeviceEngine records video and publishes Live View frames whatever the capture policy says' }, async () => {
  await fc.assert(
    fc.asyncProperty(anyJob, async (job) => {
      const { hidden, evidence, launched } = await followed(job);
      if (hidden) assert.deepEqual([evidence.frames.length, launched.recordVideo], [0, undefined]);
    }),
    { numRuns: 30 },
  );
});

/** What the runner writes for each picture; `again` is a browser restarted inside the attempt, which counts from 1. */
const pictures = fc.array(fc.record({ again: fc.constantFrom(false, false, true), skip: fc.nat(3), stored: fc.constantFrom('yes', 'yes', 'refused', 'broken') }), { minLength: 1, maxLength: 10 });

test('df4de0a: every new picture reaches the viewer in order, a restarted browser included, and the attempt is counted honestly', async () => {
  const pictureOf = Array.from({ length: 10 }, (_, i) => png(320, 200, i));
  await fc.assert(
    fc.asyncProperty(pictures, async (list) => {
      mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
      try {
        const outDir = folder();
        const taken: { sequence: number; sha256: string }[] = [];
        const lines: string[] = [];
        let next = 'yes';
        const evidence = Object.assign(new WatchedEvidence(), {
          putLiveFrame: async (_team: string, _run: string, frame: { sequence: number; sha256: string }) => {
            if (next === 'broken') throw new TypeError('s3://bucket/key');
            taken.push({ sequence: frame.sequence, sha256: frame.sha256 });
            return next !== 'refused';
          },
        });
        const forwarder = startDirLiveFrameForwarder({ outDir, evidence, teamId: 'team', runId: 'run', attempt: 1, log: (line) => lines.push(line) });
        let sequence = 0;
        const expected: string[] = [];
        const settle = async () => {
          // The files are really read, so give that time; the clock does not move meanwhile.
          for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
        };
        for (const [i, { again, skip, stored }] of list.entries()) {
          sequence = again ? 1 : sequence + 1 + skip;
          const bytes = pictureOf[i]!;
          const sha256 = createHash('sha256').update(bytes).digest('hex');
          writeFileSync(join(outDir, 'live-frame.png'), bytes);
          writeFileSync(join(outDir, 'meta.tmp'), JSON.stringify({ sequence, offsetMs: i * 1_000, mediaType: 'image/png', width: 320, height: 200, sha256, capturedAt: new Date(Date.now()).toISOString() }));
          renameSync(join(outDir, 'meta.tmp'), join(outDir, 'live-frame.meta.json'));
          next = stored;
          mock.timers.tick(600);
          for (let wait = 0; wait < 50 && taken.at(-1)?.sha256 !== sha256 && (stored !== 'broken' || wait < 3); wait++) await settle();
          await settle();
          if (stored !== 'broken') expected.push(sha256);
        }
        const stopping = forwarder.stop();
        await settle();
        await stopping;
        assert.deepEqual(taken.map((f) => f.sha256), expected);
        assert.ok(taken.every((f, i) => i === 0 || f.sequence > taken[i - 1]!.sequence));
        assert.equal(lines.length, 1);
        const count = (what: string) => list.filter((p) => p.stored === what).length;
        assert.ok(lines[0]!.includes(`published=${count('yes')} refused=${count('refused')} failed=${count('broken')}`), lines[0]);
        assert.ok(!lines[0]!.includes('bucket'));
      } finally {
        mock.timers.reset();
      }
    }),
    { numRuns: 25 },
  );
});

test('df4de0a: one lost picture is noise, and a Run nobody could watch is always named', () => {
  fc.assert(
    fc.property(fc.array(fc.constantFrom('published', 'refused', 'failed'), { maxLength: 12 }), fc.integer({ min: 0, max: 60_000 }), fc.boolean(), (events, watchedMs, expectFrames) => {
      let now = 0;
      const lines: string[] = [];
      const report = liveViewReport({ runId: 'run', attempt: 1, expectFrames, log: (line) => lines.push(line), now: () => now });
      for (const e of events) e === 'failed' ? report.failed(new Error('x')) : report.published(e === 'published');
      now = watchedMs;
      report.finish();
      report.finish();
      const count = (what: string) => events.filter((e) => e === what).length;
      assert.ok(lines.length <= 1);
      const named = /LIVE_VIEW_(NO_FRAMES|FRAMES_FAILED)/.exec(lines[0] ?? '')?.[1];
      if (count('failed') < 3 && count('published') > 0) assert.equal(named, undefined);
      if (count('published') === 0 && expectFrames && watchedMs >= 15_000) assert.equal(named, 'NO_FRAMES');
    }),
  );
});

test('8c55eff: a Run by the fallback runner always leaves both logs, empty ones too', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.constantFrom('act', 'assert'), { minLength: 1, maxLength: 3 }), fc.option(fc.string({ maxLength: 20 })), async (types, broken) => {
      const agent = { aiAct: async () => { if (broken !== null) throw new Error(broken); }, aiAssert: async () => {} };
      const { evidence } = await midsceneRun(jobWith(types), () => agent);
      for (const file of [CONSOLE_NDJSON_FILE, NETWORK_NDJSON_FILE]) assert.equal(await evidence.text(file), '');
      assert.equal(await evidence.text(VIDEO_FILE), null);
    }),
    { numRuns: 20 },
  );
});

test('bd06bd7, c62fdf6: a step the fallback runner could not carry out never passes the Run and never fails the product', async () => {
  const message = fc.oneof(fc.constantFrom('', ' ', '\n', 'Replanned 12 times', 'Timeout 30000ms exceeded', 'nothing to click'), fc.string({ maxLength: 40 }))
    .filter((m) => !/closed|cdp|econnrefused|etimedout|enotfound|fetch failed|rate limit|quota|\d{3}|api key|unauthorized/i.test(m) || m.startsWith('Timeout'));
  await fc.assert(
    fc.asyncProperty(fc.nat(2), fc.nat(2), message, async (before, after, words) => {
      let acts = 0;
      const steps = Array.from({ length: before + 1 + after }, (_, i) => ({ type: 'act' as const, title: `Press ${i}` }));
      const { result } = await midsceneRun(webJob({ steps }), () => ({ aiAct: async () => { if (acts++ === before) throw new Error(words); }, aiAssert: async () => {} }));
      assert.equal((result.output as { result: string }).result, 'BLOCKED');
      const stopped = result.stepResults[before]!;
      assert.equal(stopped.status, 'failed');
      if (words === '' || words.trim()) assert.ok(stopped.error?.trim(), 'the step says why it stopped');
      assert.ok(!/does not know/.test(stopped.error!), stopped.error!);
    }),
    { numRuns: 40 },
  );
});

test('bd06bd7: a step that stopped with only white space for a message says so in words', { todo: 'only an empty message gets words, so " " leaves the step without a reason' }, async () => {
  await fc.assert(
    fc.asyncProperty(fc.stringMatching(/^[ \n\t]{1,3}$/), async (words) => {
      const { result } = await midsceneRun(webJob(), () => ({ aiAct: async () => { throw new Error(words); }, aiAssert: async () => {} }));
      assert.ok(result.stepResults[0]!.error?.trim());
    }),
    { numRuns: 5 },
  );
});
