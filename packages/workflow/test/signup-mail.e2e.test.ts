// SPDX-License-Identifier: MIT
// A Run that signs up as a new user with an inbox of its own. The real worker on a Temporal dev server, real
// Chromium, and a small site on loopback that emails a code or a link. Only the mailbox and the model are
// stand-ins. Needs the temporal CLI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Connection, WorkflowClient } from '@temporalio/client';
import { createPrCheckWorker } from '../src/pr-check-worker-factory.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';
import type { SignupMailbox } from '../src/runs/signup-mail.ts';
import { SqliteStore } from '../src/store/sqlite.ts';
import type { RunRecord } from '../src/store/store.ts';
import { RUNS_QUEUE, WORKFLOW_TYPE } from '../src/temporal/shared.ts';

const TEAM = '7d1f4c62-3f0a-4f5e-9a51-0c1f6a2b9d10';
type Steps = RunJob['steps'];
const SIGN_UP = { type: 'signup', title: 'Create an account' };
const CODE = { type: 'verify_otp', title: 'Enter the code from the email' };
const LINK = { type: 'verify_link', title: 'Open the link from the email' };
const WELCOME = { type: 'assert', title: 'The page says Welcome aboard' };

interface Mail { to: string; code?: string; link?: string; at: string }
const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const freePort = async (): Promise<number> => {
  const server = createServer();
  const port = Number(new URL(await listen(server)).port);
  await new Promise((done) => server.close(done));
  return port;
};

/** Every file under a folder, as text. */
const everything = (dir: string): { path: string; text: string }[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => ({ path: join(f.parentPath, f.name), text: readFileSync(join(f.parentPath, f.name), 'latin1') }));

test('a Run signs up with an inbox of its own', { timeout: 900_000 }, async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-signup-')));
  const mails: Mail[] = [];
  const accounts = new Map<string, { password: string; code: string; token: string; verified: boolean }>();
  const secrets = new Set<string>();

  // The site. Each path sends its mail in its own way.
  let origin = '';
  const page = (body: string) => `<!doctype html><title>Shop</title>${body}`;
  let shown = '';
  const site = createServer(async (req, res) => {
    const url = new URL(req.url!, origin);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);
    const html = (body: string) => { if (!/^\/(?:recaptcha|favicon)/.test(url.pathname)) shown = body; return void res.writeHead(200, { 'content-type': 'text/html' }).end(page(body)); };
    if (req.method === 'POST' && url.pathname === '/join') {
      const [email, mode] = [form.get('email')!, form.get('mode')!];
      const account = { password: form.get('password')!, code: String(randomInt(1e5, 1e6)).slice(0, mode === 'short' ? 4 : 6), token: randomUUID(), verified: false };
      accounts.set(email, account);
      for (const value of [email, account.password, account.token]) secrets.add(value);
      const at = new Date().toISOString();
      if (mode === 'code' || mode === 'boxes' || mode === 'short') mails.push({ to: email, code: account.code, at });
      if (mode === 'link') mails.push({ to: email, link: `${origin}/confirm?token=${account.token}`, at });
      if (mode === 'elsewhere') mails.push({ to: email, link: `https://mail-tracker.example/c/${account.token}`, at });
      if (mode === 'link' || mode === 'elsewhere') return html('<h1>Check your email</h1>');
      const boxes = mode === 'boxes'
        ? `${[1, 2, 3, 4, 5, 6].map((n) => `<input name="c" aria-label="Digit ${n}" maxlength="1" size="1">`).join('')}
          <script>const all = [...document.querySelectorAll('input[name=c]')]; all.forEach((box, i) => box.addEventListener('input', () => { if (box.value) all[i + 1]?.focus(); }));</script>`
        : '<label>Code <input name="c"></label>';
      return html(`<h1>Enter your code</h1><form method="post" action="/verify"><input type="hidden" name="email" value="${email}">${boxes}<button>Verify</button></form>`);
    }
    if (req.method === 'POST' && url.pathname === '/verify') {
      const account = accounts.get(form.get('email')!);
      if (account && form.getAll('c').join('') === account.code) account.verified = true;
      return html(account?.verified ? '<h1>Welcome aboard</h1>' : '<h1>Wrong code</h1>');
    }
    if (url.pathname === '/confirm') {
      const account = [...accounts.values()].find((a) => a.token === url.searchParams.get('token'));
      if (account) account.verified = true;
      return html(account ? '<h1>Welcome aboard</h1>' : '<h1>Unknown link</h1>');
    }
    const captcha = url.pathname === '/captcha' ? '<iframe title="reCAPTCHA" src="/recaptcha/api2/anchor" width="304" height="78"></iframe>' : '';
    if (url.pathname.startsWith('/recaptcha/')) return html('<label><input type="checkbox"> I am not a robot</label>');
    html(`<h1>${url.pathname === '/odd' ? 'Join by invitation' : 'Join'}</h1><form method="post" action="/join"><input type="hidden" name="mode" value="${url.pathname.slice(1)}">
      <label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label>${captcha}<button>Sign up</button></form>`);
  });
  origin = await listen(site);

  // The stand-in for the model: fills the form on screen and sends it. A check sends it a screenshot, so it answers from the page the site last showed.
  const model = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as { model: string; tools?: { name: string }[]; messages: { content: string | { type: string; name?: string }[] }[] };
    const blocks = body.messages.flatMap((m) => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content));
    const text = JSON.stringify(blocks).replaceAll('\\"', '"');
    const done = blocks.filter((b) => b.type === 'tool_use').map((b) => (b as { name: string }).name);
    const ref = (what: string) => [...text.matchAll(new RegExp(`#(n\\d+) ${what}`, 'g'))].at(-1)?.[1];
    const first = (what: string) => new RegExp(`#(n\\d+) ${what}`).exec(text)?.[1];
    const tools = new Set((body.tools ?? []).map((tool) => tool.name));
    let name: string | undefined;
    let input: unknown;
    if (!tools.has('tap')) {
      name = body.tools?.[0]?.name;
      input = { protocolVersion: 'agent-judgment-2', explanation: 'Read from the page', verdict: shown.includes('Welcome aboard') ? 'holds' : 'fails' };
    } else if (text.includes('using passcode')) {
      const box = first('textbox');
      const plain = /passcode[^]*?"?(\b\d{4}\b)/.exec(text)?.[1];
      if (!done.some((d) => d.startsWith('type'))) [name, input] = text.includes('"qaarmy-user-otp"') ? ['type_secret', { target: box, name: 'qaarmy-user-otp' }] : ['type', { target: box, value: plain }];
      else if (!done.includes('tap')) [name, input] = ['tap', { target: ref('button "Verify"') }];
    } else if (text.includes('using email')) {
      const email = /[\w.-]+@inbox\.test/.exec(text)?.[0];
      if (shown.includes('Join by invitation')) [name, input] = ['complete_step', { status: 'failed', summary: 'SIGN-UP STOPPED: The form asks for an invitation.' }];
      else if (!done.includes('type')) [name, input] = ['type', { target: ref('textbox "Email"'), value: email }];
      else if (!done.includes('type_secret')) [name, input] = ['type_secret', { target: ref('textbox "Password"'), name: 'qaarmy-user-password' }];
      else if (!done.includes('tap')) [name, input] = ['tap', { target: ref('button "Sign up"') }];
    }
    if (!name && tools.has('tap')) [name, input] = ['complete_step', { status: 'passed', summary: 'Sent the form.' }];
    const content = name ? [{ type: 'tool_use', id: `toolu_${randomUUID()}`, name, input }] : [{ type: 'text', text: JSON.stringify(input) }];
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content, stop_reason: name ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });
  const modelOrigin = await listen(model);

  const open = new Map<string, { id: string; address: string }>();
  const opened: string[] = [];
  const mailbox: SignupMailbox = {
    async open({ runId }) {
      const box = { id: randomUUID(), address: `new-${randomUUID().slice(0, 12)}@inbox.test` };
      open.set(runId, box);
      opened.push(box.address);
      secrets.add(box.address);
      return box;
    },
    async waitForMail({ runId, mailboxId, kind, after, waitMs, signal }) {
      const box = open.get(runId);
      assert.equal(box?.id, mailboxId);
      const until = Date.now() + waitMs;
      while (Date.now() < until && !signal?.aborted) {
        const mail = mails.findLast((m) => m.to === box!.address && (after === null || m.at > after) && m[kind]);
        if (mail) return { kind, value: mail[kind]!, receivedAt: mail.at };
        await new Promise((r) => setTimeout(r, 200));
      }
      return null;
    },
    async close({ runId }) {
      open.delete(runId);
    },
  };

  const address = `127.0.0.1:${await freePort()}`;
  const temporal = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', address.split(':')[1]!, '--headless'], { stdio: 'ignore' });
  let connection: Connection | undefined;
  for (let i = 0; i < 100 && !connection; i++) {
    connection = await Connection.connect({ address }).catch(() => undefined);
    if (!connection) await new Promise((r) => setTimeout(r, 200));
  }
  t.after(async () => {
    await connection?.close();
    temporal.kill('SIGKILL');
    for (const server of [site, model]) { server.closeAllConnections(); server.close(); }
    rmSync(work, { recursive: true, force: true });
  });
  assert.ok(connection, 'the Temporal dev server did not start');
  const client = new WorkflowClient({ connection });
  let store: SqliteStore;
  const evidenceDir = join(work, 'evidence');
  const logs: string[] = [];

  const run = async (path: string, steps: object[]) => {
    const runId = randomUUID();
    const before = opened.length;
    const job = { runId, teamId: TEAM, projectId: 'prj_shop', testId: null, testTitle: 'Sign up', steps: steps as Steps, platform: 'web', deviceModel: null, executionMode: 'fast', targetUrl: `${origin}${path}`, viewport: { width: 1280, height: 800 } } as RunJob;
    await store.createRun({ id: runId, teamId: TEAM, status: 'queued', projectId: 'prj_shop', createdAt: new Date().toISOString(), input: { steps } } as unknown as RunRecord);
    const handle = await client.start(WORKFLOW_TYPE, { taskQueue: RUNS_QUEUE, workflowId: `run/${runId}`, args: [{ runId, teamId: TEAM, job }] });
    await handle.result();
    const record = JSON.stringify(await store.getRun(TEAM, runId));
    const history = JSON.stringify(await handle.fetchHistory(), (_key, value: unknown) => (value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : value));
    const { status, output, error } = JSON.parse(record) as { status: string; output?: { result?: string; failure?: string }; error?: { code?: string; message?: string } };
    assert.equal(open.has(runId), false, 'the inbox is closed when the Run ends');
    const emails = opened.slice(before);
    return { status, verdict: output?.result ?? null, why: `${error?.code ?? ''} ${error?.message ?? ''} ${JSON.stringify(output ?? null)}`, record, history, emails, account: accounts.get(emails.at(-1) ?? '') };
  };
  /** The Run says neither that the site works nor that it has a bug. */
  const noVerdict = (r: Awaited<ReturnType<typeof run>>) => assert.ok(r.status !== 'passed' && !['PASS', 'FAIL', 'FAILED'].includes(r.verdict ?? ''), `${r.status} ${r.why}`);
  /** Nothing the new user was given is kept: not in workflow history, the Run's record, its evidence or the worker's log. */
  const keptNothing = (r: Awaited<ReturnType<typeof run>>, ...extra: string[]) => {
    const values = [...secrets, ...extra];
    const kept = [{ path: 'workflow history', text: r.history }, { path: 'run record', text: r.record }, { path: 'worker log', text: logs.join('\n') }, ...everything(evidenceDir).filter((f) => /\.(?:json|ndjson|txt|log|md|html)$/.test(f.path))];
    for (const { path, text } of kept) for (const value of values) assert.ok(!text.includes(value), `${path} holds a value of the new user (${value.slice(0, 3)}…)`);
  };

  for (const engine of ['step by step', 'whole Run'] as const) {
    store = new SqliteStore(join(work, 'runs.db'));
    const worker = await createPrCheckWorker({
      hosted: false,
      ports: { store, evidence: new LocalEvidenceStore(evidenceDir), users: null, signupMailbox: mailbox },
      temporal: { address, namespace: 'default' },
      workDir: join(work, 'runs'),
      deviceSlots: 1,
      env: {
        ...process.env, QA_ARMY_STEP_LEVEL_EXECUTION: engine === 'whole Run' ? 'off' : 'on', QA_ARMY_TEST_USERS: '', QA_ARMY_DB: join(work, 'local.db'), QA_ARMY_EVIDENCE_DIR: evidenceDir, QAARMY_SETTLE_MS: '3000',
        QAARMY_AGENT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'loopback', ANTHROPIC_BASE_URL: `${modelOrigin}/v1`, QAARMY_AGENT_FALLBACK_PROVIDER: 'off', QAARMY_BREAKER_FILE: 'off',
      },
      log: (line) => logs.push(line),
    });
    const running = worker.run();
    try {
      await t.test(`${engine}: a code from the email finishes sign-up`, async () => {
        const r = await run('/code', [SIGN_UP, CODE, WELCOME]);
        assert.equal(r.verdict, 'PASS', r.why);
        assert.equal(r.emails.length, 1);
        assert.equal(r.account?.verified, true);
        keptNothing(r, r.account!.code);
      });
      await t.test(`${engine}: a link from the email finishes sign-up`, async () => {
        const r = await run('/link', [SIGN_UP, LINK, WELCOME]);
        assert.equal(r.verdict, 'PASS', r.why);
        assert.equal(r.account?.verified, true);
        keptNothing(r);
      });
      await t.test(`${engine}: no email is no verdict, and the reason says so`, async () => {
        const r = await run('/silent', [SIGN_UP, CODE, WELCOME]);
        noVerdict(r);
        assert.match(r.why, /No email with a code reached the test inbox within 60 seconds/);
        keptNothing(r);
      });
      await t.test(`${engine}: a link to another site is not opened`, async () => {
        const r = await run('/elsewhere', [SIGN_UP, LINK, WELCOME]);
        noVerdict(r);
        assert.match(r.why, /leads to mail-tracker\.example, which is not the site under test/);
        keptNothing(r);
      });
      await t.test(`${engine}: a CAPTCHA stops sign-up before the form is sent`, async () => {
        const r = await run('/captcha', [SIGN_UP, CODE, WELCOME]);
        noVerdict(r);
        assert.match(r.why, /asks for a CAPTCHA/);
        assert.equal(r.account, undefined, 'nothing was sent');
        keptNothing(r);
      });
      await t.test(`${engine}: a stop the agent words in its own way is no verdict`, async () => {
        const r = await run('/odd', [SIGN_UP, CODE, WELCOME]);
        noVerdict(r);
        assert.match(r.why, /could not name/);
        keptNothing(r);
      });
      if (engine === 'step by step') {
        await t.test('a code split over six boxes is typed into them', async () => {
          const r = await run('/boxes', [SIGN_UP, CODE, WELCOME]);
          assert.equal(r.verdict, 'PASS', r.why);
          assert.equal(r.account?.verified, true);
        });
        await t.test('a code of four digits works too', async () => {
          const r = await run('/short', [SIGN_UP, CODE, WELCOME]);
          assert.equal(r.verdict, 'PASS', r.why);
          assert.equal(r.account?.verified, true);
        });
      }
    } finally {
      worker.shutdown();
      await running;
    }
  }
});
