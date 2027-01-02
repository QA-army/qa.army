// SPDX-License-Identifier: MIT
// A link that leads to the wrong page, and an agent that then opens the right address itself. The real e2e step
// server and real Chromium, with a loopback model that does exactly that. The step must fail, not pass.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import { E2eStepRunner } from '../src/runs/e2e/step-runner.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';

const PAGE = `<!doctype html><title>Shop</title><nav><a href="#/contact">Home</a></nav><h1></h1>
<script>const show = () => { document.querySelector('h1').textContent = location.hash === '#/contact' ? 'Contact us' : 'Products'; }; addEventListener('hashchange', show); show();</script>`;

test('a click step fails when the agent had to open the expected address itself', { timeout: 120_000 }, async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-click-only-')));
  const site = createServer((_req, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE));
  const model = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw) as { model: string; messages: { content: string | { type: string; name?: string }[] }[] };
    const blocks = body.messages.flatMap((m) => (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content));
    const done = blocks.filter((b) => b.type === 'tool_use').map((b) => (b as { name: string }).name);
    const link = [...JSON.stringify(blocks).matchAll(/#(n\d+) link/g)].at(-1)?.[1];
    const [name, input] = !done.includes('tap') ? ['tap', { target: link }]
      : !done.includes('navigate') ? ['navigate', { url: '/#/' }]
        : ['complete_step', { status: 'passed', summary: 'The home page is open.' }];
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'tool_use', stop_sequence: null,
      content: [{ type: 'tool_use', id: `toolu_${done.length}`, name, input }], usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });
  for (const server of [site, model]) await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const at = (server: typeof site) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const evidence = new LocalEvidenceStore(join(work, 'evidence'));
  const sessions = new LocalChromiumSessionManager({ workDir: join(work, 'runs'), evidence, workerId: 'click-only' });
  const runner = new E2eStepRunner({
    e2eRoot: new URL('..', import.meta.url).pathname, workDir: join(work, 'runs'), endpointResolver: sessions,
    getLivePage: (id) => sessions.getLivePage(id), evidence, persistentServer: true,
    env: { QAARMY_AGENT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'loopback', ANTHROPIC_BASE_URL: at(model), QAARMY_AGENT_FALLBACK_PROVIDER: 'off', QAARMY_BREAKER_FILE: 'off' },
  });
  t.after(async () => {
    await runner.closeAll();
    await sessions.disposeAll();
    for (const server of [site, model]) { server.closeAllConnections(); server.close(); }
    rmSync(work, { recursive: true, force: true });
  });
  const jobFor = (title: string): RunJob => ({
    runId: '9c2d7a10-4e5b-4c38-a7d6-1b0f3e8c5a73', teamId: '7d1f4c62-3f0a-4f5e-9a51-0c1f6a2b9d10', projectId: 'prj_local', testId: null, testTitle: 'Shop',
    steps: [{ type: 'act', title }], platform: 'web', deviceModel: null, executionMode: 'fast', targetUrl: `${at(site)}/`, viewport: { width: 1440, height: 900 },
  });
  const session = await sessions.openSession({ job: jobFor('Open /'), lane: 'real', attemptId: 'click-only' });
  const take = (title: string, turn: number) => runner.runStep(
    { session, job: jobFor(title), stepOrdinal: turn, stepId: `turn-${turn}`, step: { type: 'act', title }, attempt: 1, runner: 'e2e', userRef: null },
    { timeoutMs: 30_000, checkGoal: false },
  );
  const clicked = await take('Click the Home link in the top navigation menu', 1);
  console.log(JSON.stringify(clicked));
  assert.equal(clicked.status, 'FAILED', clicked.reason);
  assert.match(clicked.reason ?? '', /led to \/#\/contact/);
  // A step that gives the address may open it.
  const opened = await take('Click Home, then navigate to /#/ if it does not open', 2);
  assert.equal(opened.status, 'PASSED', opened.reason);
});
