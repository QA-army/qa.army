// Bugs in how a plain-language step runs on a website: a check that gave up too soon or asked the wrong judge, a page
// opened twice, a browser that lacked a method. The judge and the page are made up, the test that runs is the real one.
import { fixtures, type Judged, load, play } from './support/plain-language.ts';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { mock } from 'node:test';
import fc from 'fast-check';
import type { PlainStep } from '../../e2e/web/lib/agent.ts';
import { classifyE2eStepFailure } from '../../src/runs/e2e/step-runner.ts';

mock.method(console, 'error', () => {});

const coded = (code: string, message: string) => Object.assign(new Error(message), { code });
type Said = 'holds' | 'fails' | 'undecided' | 'blind' | 'out of time' | 'out of time while looking';
const say = (said: Said): void => {
  if (said === 'fails') throw coded('ASSERTION_FAILED', 'It shows something else');
  if (said === 'undecided') throw coded('ASSERTION_INCONCLUSIVE', 'It is not on this screen');
  if (said === 'blind') throw coded('POLICY_DENIED', 'pixel evidence is unavailable: the screenshot timed out');
  if (said === 'out of time') throw coded('STEP_TIMEOUT', 'waitFor ran out of time');
  if (said === 'out of time while looking') throw coded('ACTION_FAILED', 'operation timed out');
};

/** A judge that answers from two lists, one for waits and one for asserts, and notes whom it was asked as. */
function judge(waits: Said[], asserts: Said[]) {
  const asked: { said: Said; by: 'wait' | 'assert' | 'arbiter'; condition: string }[] = [];
  const answer = (list: Said[], by: 'wait' | 'assert' | 'arbiter', condition: string) => {
    const said = list.shift() ?? 'holds';
    asked.push({ said, by, condition });
    say(said);
  };
  return {
    asked,
    agent: {
      waitFor: async (condition: string) => answer(waits, 'wait', condition),
      assert: async (condition: string, options: Judged['options']) => answer(asserts, options.agent === 'arbiter' ? 'arbiter' : 'assert', condition),
    },
  };
}

const waitSays = fc.constantFrom<Said>('holds', 'blind', 'blind', 'out of time', 'out of time while looking');
const assertSays = fc.constantFrom<Said>('holds', 'fails', 'undecided', 'undecided', 'blind', 'blind');

test('271e591, c62fdf6, 1c400c3, 99e2ff4, d59b296, 2891e55: a check ends on the first real answer, and only an answer ends it', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(waitSays, { minLength: 3, maxLength: 3 }), fc.array(assertSays, { minLength: 8, maxLength: 8 }), async (waits, asserts) => {
      const { agent, asked } = judge([...waits], [...asserts]);
      const { error, checks } = await play([{ type: 'assert', title: 'The total shows' }], fixtures({ agent }));
      const last = asked.at(-1)!;
      // A picture that could not be taken is no answer: it is tried again, in the wait and after it.
      if (last.said === 'blind') assert.ok(asked.filter((a) => a.said === 'blind').length >= 3, JSON.stringify(asked));
      if (asked[0]!.said === 'blind') assert.equal(asked[1]!.by, 'wait', 'a wait with time left goes on');
      assert.ok(!last.said.startsWith('out of time'), 'a wait that ran out is judged once more');
      // The primary model is asked once about what the low-cost one could not decide, and about nothing else.
      asked.forEach((a, i) => assert.equal(a.by === 'arbiter', asked[i - 1]?.said === 'undecided' && asked[i - 1]?.by === 'assert', JSON.stringify(asked)));
      if (last.said === 'undecided') assert.equal(last.by, 'arbiter');
      // Once it holds or fails, nobody is asked again.
      for (const a of asked.slice(0, -1)) assert.ok(a.said !== 'holds' && a.said !== 'fails');
      const code = { holds: undefined, fails: 'ASSERTION_FAILED', undecided: 'ASSERTION_INCONCLUSIVE', blind: 'POLICY_DENIED' }[last.said as 'holds'];
      assert.equal(error?.code, code);
      const verdict = { holds: 'holds', fails: 'fails', undecided: 'inconclusive' }[last.said as 'holds'];
      assert.deepEqual(checks.map((c) => c.verdict), verdict ? [verdict] : []);
      if (error) assert.equal(classifyE2eStepFailure({ stepType: 'assert', error: { code: error.code ?? '', message: error.message } }).status, last.said === 'fails' ? 'FAILED' : 'BLOCKED');
    }),
    { numRuns: 120 },
  );
});

test('70b9ed4: a Test that goes on after its checks ends as failed only when one of them really failed', async () => {
  const ends = fc.constantFrom<Said>('holds', 'fails', 'undecided', 'blind');
  await fc.assert(
    fc.asyncProperty(fc.array(ends, { minLength: 1, maxLength: 5 }), async (list) => {
      const { run } = await load({ steps: list.map((_, i): PlainStep => ({ type: 'assert', title: `Number ${i} shows` })), continueOnAssertionFailure: true });
      const of = (condition: string) => list[Number(/\d+/.exec(condition)![0])]!;
      const { error, checks } = await run(fixtures({ agent: { waitFor: async (c) => (of(c) === 'holds' ? undefined : say('out of time')), assert: async (c) => say(of(c)) } }));
      assert.equal(checks.length, list.filter((s) => s !== 'blind').length);
      if (list.every((s) => s === 'holds')) return assert.equal(error, null);
      const judgedFalse = list.includes('fails');
      assert.equal(classifyE2eStepFailure({ stepType: 'assert', error: { code: error!.code ?? '', message: error!.message } }).status, judgedFalse ? 'FAILED' : 'BLOCKED');
      for (const [i, s] of list.entries()) if (judgedFalse && s !== 'holds') assert.ok(error!.message.includes(`Number ${i}`));
    }),
    { numRuns: 40 },
  );
});

test('b2fb87d: Runs that sign in at the same moment are spread over seconds, and each sign-in is judged after it is sent', async () => {
  const signInAt = async (draw: number) => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const random = mock.method(Math, 'random', () => draw);
    try {
      const order: string[] = [];
      let at = 0;
      const steps: PlainStep[] = [{ type: 'login', title: 'Sign in' }, { type: 'assert', title: 'The dashboard shows' }];
      const { run } = await load({ steps }, { QAARMY_USER_EMAIL: 'a@example.com', QAARMY_USER_PASSWORD: 'pw-secret' });
      let over = false;
      const played = run(fixtures({
        agent: {
          act: async (title, options) => {
            at = Date.now() - 1_000_000;
            order.push('act');
            assert.ok(!title.includes('pw-secret') && options?.params?.password !== 'pw-secret', 'the model gets a reference, never the password');
          },
          waitFor: async (condition) => void order.push(condition),
        },
      })).finally(() => (over = true));
      while (!over) {
        await new Promise((resolve) => setImmediate(resolve));
        mock.timers.tick(25);
      }
      assert.equal((await played).error, null);
      assert.deepEqual([order[0], order.length], ['act', 3]);
      assert.match(order[1]!, /logged in/);
      return at;
    } finally {
      random.mock.restore();
      mock.timers.reset();
    }
  };
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 0, max: 99 }), async (a, b) => {
      const [one, two] = [await signInAt(a / 100), await signInAt(b / 100)];
      assert.ok(Math.max(one, two) <= 4_000);
      assert.ok(Math.abs(Math.abs(one - two) - Math.abs(a - b) * 35) <= 60, `${one} and ${two}`);
    }),
    { numRuns: 12 },
  );
});

const place = fc.record({ origin: fc.constantFrom('https://app.example', 'https://app.example:8443', 'https://other.example'), path: fc.constantFrom('/', '/pricing', '/pricing?tab=1', '/docs#top') });
/** The page the browser is on. It can be photographed, and has no debugger to attach. */
const surfaceAt = (url: string, more: Record<string, unknown> = {}) => {
  const page = { url: () => url, locator: () => ({}), frames: () => [], screenshot: async () => Buffer.from('picture'), evaluate: async () => null, context: () => ({ newCDPSession: async () => { throw new Error('none'); } }), ...more };
  return { page: () => page, context: () => undefined };
};

test('dcb27f4: a step that opens the page already shown leaves it alone, another page of the site is opened, another site goes to the agent', async () => {
  const words = fc.constantFrom((u: string) => `Open ${u}`, (u: string) => `Navigate to ${u}.`, (u: string) => `go to "${u}"`, (u: string) => `Open ${u} on the current origin.`);
  await fc.assert(
    fc.asyncProperty(place, place, words, async (now, to, word) => {
      const opened: (string | undefined)[] = [];
      const acts: string[] = [];
      const { error } = await play(
        [{ type: 'act', title: word(`${to.origin}${to.path}`) }, { type: 'screenshot', title: 'end' }],
        fixtures({ app: { open: async (p) => void opened.push(p) }, agent: { act: async (title) => void acts.push(title) } }),
        { QAARMY_TARGET_URL: 'https://app.example/start' },
        surfaceAt(`${now.origin}${now.path}`),
      );
      assert.equal(error, null);
      assert.equal(opened.shift(), undefined, 'the site itself is opened first');
      const own = to.origin === 'https://app.example';
      const there = own && now.origin === to.origin && now.path === to.path;
      assert.deepEqual([opened, acts.length], [own && !there ? [to.path] : [], own ? 0 : 1]);
    }),
    { numRuns: 60 },
  );
});

/** A browser as different e2e versions hand it over: any of these may be missing, or answer later, or not at all. */
const browserShape = fc.record({
  url: fc.constantFrom('none', 'now', 'later', 'throws', 'rejects', 'empty'),
  on: fc.boolean(),
  context: fc.constantFrom('none', 'throws not', 'empty'),
  surface: fc.boolean(),
});

test('064a6b8, f35fef4, c4af8af: whatever the browser object lacks, the steps run and are told by the address of the page', async () => {
  await fc.assert(
    fc.asyncProperty(browserShape, async ({ url, on, context, surface }) => {
      const here = 'https://app.example/pricing/42';
      let asked = 0;
      const urlOf: Record<string, unknown> = { now: () => here, later: async () => here, throws: () => { throw new Error('gone'); }, rejects: async () => { throw new Error('gone'); }, empty: () => undefined };
      const listens = { on: () => {}, evaluate: async () => null };
      const browser = {
        ...(url === 'none' ? {} : { url: () => (asked++, (urlOf[url] as () => unknown)()) }),
        ...(on ? listens : {}),
        ...(context === 'none' ? {} : { context: () => (context === 'empty' ? undefined : { pages: () => [], on: () => {}, newCDPSession: async () => ({ send: async () => ({ metrics: [] }), on: () => {}, detach: async () => {} }) }) }),
      };
      const { error, output } = await play([{ type: 'assert', title: 'The total shows' }], fixtures({ browser, agent: { waitFor: async () => { throw coded('BROKEN', 'no screen'); } } }), {}, surface ? surfaceAt(here, listens) : undefined);
      assert.equal(error!.message, 'no screen');
      const bugs = output('bug-candidates.json');
      // Nothing listens to the page, or its address comes from the page itself: the browser is not asked, which e2e would report as a step.
      if (bugs === null || surface) assert.equal(asked, 0);
      const telemetry = (output('step-telemetry.ndjson') ?? '').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { observedUrlPath?: string });
      for (const t of telemetry) {
        assert.ok(!/object|undefined|Promise/.test(t.observedUrlPath ?? ''), t.observedUrlPath);
        if (surface || (on && (url === 'now' || url === 'later'))) assert.equal(t.observedUrlPath, '/pricing/:num');
      }
    }),
    { numRuns: 80 },
  );
});

type Command = { step: PlainStep; last: boolean } | 'nonsense' | 'unknown';
const command: fc.Arbitrary<Command> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ step: fc.constantFrom<PlainStep>({ type: 'act', title: 'Press Next' }, { type: 'act', title: 'Press Broken' }, { type: 'act', title: 'Open /docs' }, { type: 'assert', title: 'The total shows' }, { type: 'screenshot', title: 'end' }), last: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constantFrom<Command>('nonsense', 'unknown') },
);

test('019f0ed: all steps of a session run on one open page, in order, each with its own answer', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 7 }), async (commands) => {
      const socket = join(process.platform === 'win32' ? '\\\\.\\pipe' : '/tmp', `qa-prop-${process.pid}-${Math.random().toString(36).slice(2, 10)}.sock`);
      const { run } = await load({ steps: [] }, { QAARMY_STEP_SERVER_SOCKET: socket, QAARMY_STEP_SLICE: '1' });
      const opened: (string | undefined)[] = [];
      const did: string[] = [];
      const ready = new Promise<void>((resolve) => {
        const write = mock.method(process.stderr, 'write', (text: string) => {
          if (String(text).includes('step-server-ready')) {
            write.mock.restore();
            resolve();
          }
          return true;
        });
      });
      const served = run(fixtures({
        app: { open: async (p) => void opened.push(p), screenshot: async (n) => void did.push(n) },
        agent: { act: async (title) => { did.push(title); if (/Broken/.test(title)) throw coded('NOT_ACTIONABLE', 'nothing there'); }, waitFor: async (c) => void did.push(c) },
      }));
      await ready;
      const replies: { id?: string; ok: boolean; errorCode?: string }[] = [];
      const client = connect(socket);
      let rest = '';
      const ended = new Promise<void>((resolve) => client.on('data', (data) => {
        rest += data;
        const lines = rest.split('\n');
        rest = lines.pop()!;
        for (const line of lines) replies.push(JSON.parse(line));
        if (replies.at(-1)?.id === 'close') resolve();
      }));
      commands.forEach((c, i) => client.write(c === 'nonsense' ? '{no json\n' : `${JSON.stringify(c === 'unknown' ? { cmd: 'dance', id: `r${i}` } : { cmd: 'step', id: `r${i}`, stepOrdinal: i + 1, step: c.step, isLastStep: c.last })}\n`));
      client.write(`${JSON.stringify({ cmd: 'close', id: 'close' })}\n`);
      await ended;
      client.destroy();
      assert.equal((await served).error, null);
      assert.deepEqual(replies.map((r) => r.id), [...commands.map((c, i) => (c === 'nonsense' ? undefined : `r${i}`)), 'close']);
      const steps = commands.flatMap((c, i) => (typeof c === 'string' ? [] : [{ ...c, i }]));
      commands.forEach((c, i) => {
        const broken = typeof c !== 'string' && /Broken/.test(c.step.title);
        assert.equal(replies[i]!.ok, typeof c !== 'string' && !broken);
        assert.equal(replies[i]!.errorCode, typeof c === 'string' ? 'INVALID_REQUEST' : broken ? 'NOT_ACTIONABLE' : undefined);
      });
      // The site is opened once, and again only by a step that says so.
      const byStep = steps.filter((s) => s.step.title === 'Open /docs').length;
      assert.equal(opened.filter((p) => p === '/docs').length, byStep);
      assert.equal(opened.filter((p) => p === undefined).length, steps.length > 0 && steps[0]!.step.title !== 'Open /docs' ? 1 : 0);
      const expected = steps.flatMap(({ step, last }) => {
        const goal = step.type === 'act' && last && !/Broken/.test(step.title) ? [`This goal is achieved and shows on screen: ${step.title}`] : [];
        return step.title === 'Open /docs' ? goal : [step.title, ...goal];
      });
      assert.deepEqual(did, expected);
    }),
    { numRuns: 40 },
  );
});

test('ac8100a: a step run in its own process goes on where the one before left the page, and only the last one is checked', async () => {
  const state = fc.record({
    url: fc.constantFrom('https://app.example/cart?step=2', 'http://127.0.0.1:3000/a#b', 'about:blank', ''),
    scrollX: fc.nat(50), scrollY: fc.nat(3_000),
    sessionStorage: fc.uniqueArray(fc.tuple(fc.stringMatching(/^[a-z]{1,5}$/), fc.string({ maxLength: 8 })), { maxLength: 3, selector: ([k]) => k }),
  });
  await fc.assert(
    fc.asyncProperty(fc.option(state), fc.boolean(), async (left, last) => {
      const opened: (string | undefined)[] = [];
      const judged: string[] = [];
      const restored: unknown[] = [];
      const surface = surfaceAt('https://app.example/', { evaluate: async (_: unknown, given: unknown) => void restored.push(given) });
      const { dir, run } = await load({ steps: [{ type: 'act', title: 'Press Next' }] }, { QAARMY_STEP_SLICE: '1', QAARMY_STEP_IS_LAST: last ? '1' : '0', QAARMY_STEP_RESUME_FILE: 'later' }, surface);
      process.env.QAARMY_STEP_RESUME_FILE = join(dir, 'resume.json');
      if (left) writeFileSync(process.env.QAARMY_STEP_RESUME_FILE, JSON.stringify(left));
      const { error } = await run(fixtures({ app: { open: async (p) => void opened.push(p) }, agent: { waitFor: async (c) => void judged.push(c) } }));
      assert.equal(error, null);
      const resumes = left && /^https?:/.test(left.url);
      assert.deepEqual(opened, [resumes ? left.url : undefined]);
      if (resumes) assert.deepEqual(restored[0], { scrollX: left.scrollX, scrollY: left.scrollY, sessionStorage: left.sessionStorage });
      assert.equal(judged.length, last ? 1 : 0);
    }),
    { numRuns: 40 },
  );
});
