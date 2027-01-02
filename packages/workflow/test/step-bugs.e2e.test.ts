// SPDX-License-Identifier: MIT
// A real browser on a small broken site: what the site does wrong during a step has to reach bug-candidates.json.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';

const PAGE = `<!doctype html><title>Shop</title>
<button id="pay" onclick="fetch('/api/pay').then(() => { missing.total })">Pay</button>
<button id="ok" onclick="fetch('/api/missing'); console.error('a tracker was blocked')">Fine</button>
<button id="hang" onclick="setTimeout(() => { for (;;); }, 50)">Hang</button>`;

test('a step keeps the server error and the uncaught error it caused, and nothing else', { timeout: 120_000 }, async () => {
  const site = createServer((req, res) => {
    if (req.url === '/api/pay') return res.writeHead(500).end('{}');
    if (req.url !== '/') return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const work = await mkdtemp(join(tmpdir(), 'qa-step-bugs-'));
  const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  const evidence = new LocalEvidenceStore(join(work, 'evidence'));
  const sessions = new LocalChromiumSessionManager({ workDir: join(work, 'runs'), evidence, workerId: 'step-bugs' });
  try {
    const job = { runId: 'run-step-bugs', teamId: 'team', projectId: 'prj_shop', platform: 'web', targetUrl: url, setup: [], steps: [] } as unknown as RunJob;
    const session = await sessions.openSession({ job, disableVideo: true });
    const page = sessions.getLivePage(session.sessionId)!;
    const step = async (stepOrdinal: number, title: string, run: () => Promise<unknown>) => {
      const ended = await sessions.watchStep(session.sessionId, { stepId: `stp_${stepOrdinal}`, stepOrdinal, title });
      await run();
      await page.waitForTimeout(500).catch(() => {});
      await ended();
    };
    await step(1, 'Open the shop', () => page.goto(url));
    await step(2, 'Click Fine', () => page.click('#ok'));
    await step(3, 'Click Pay', () => page.click('#pay'));
    // A page that stops answering must not hold its step.
    const before = Date.now();
    await step(4, 'Click Hang', () => page.click('#hang'));
    assert.ok(Date.now() - before < 15_000, 'a frozen page held the step');
    await sessions.finalizeSession(session, { status: 'ok' });

    const stored = await evidence.get('team', 'run-step-bugs', 'bug-candidates.json');
    const { bugs } = JSON.parse(new TextDecoder().decode(stored!.bytes)) as { bugs: { kind: string; stepId: string; title: string }[] };
    const faults = bugs.filter((bug) => bug.kind === 'HTTP_5XX' || bug.kind === 'UNCAUGHT_EXCEPTION');
    assert.deepEqual(faults.map((bug) => [bug.kind, bug.stepId]), [['HTTP_5XX', 'stp_3'], ['UNCAUGHT_EXCEPTION', 'stp_3']]);
    assert.match(faults[0]!.title, /500.*\/api\/pay/);
    const telemetry = await evidence.get('team', 'run-step-bugs', 'step-telemetry.ndjson');
    assert.ok(new TextDecoder().decode(telemetry!.bytes).trim().split('\n').length >= 3);
  } finally {
    await sessions.disposeAll();
    site.close();
    await rm(work, { recursive: true, force: true });
  }
});
