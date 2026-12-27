// A real Chromium session: the console and network records a viewer follows while the browser is open.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { CONSOLE_NDJSON_FILE, NETWORK_NDJSON_FILE } from '../src/runs/e2e/evidence.ts';
import { type LiveActivityPayload, MemoryEvidenceStore } from '../src/runs/evidence.ts';

class RecordingStore extends MemoryEvidenceStore {
  readonly live: LiveActivityPayload[] = [];
  async putLiveActivity(_teamId: string, _runId: string, activity: LiveActivityPayload): Promise<boolean> {
    this.live.push(activity);
    return true;
  }
}

const text = (record: Readonly<Record<string, unknown>>) => (record.payload as { text?: string }).text ?? '';
const identity = (record: Readonly<Record<string, unknown>>) =>
  [record.page_id, record.sequence, record.monotonic_ms, record.observed_at, record.kind].join('|');

async function until(what: string, ready: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test('a running browser publishes its newest console and network records, tab by tab, redacted', { timeout: 90_000 }, async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-live-activity-'));
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/second' ? '<title>Second</title>' : '<script>console.log("first tab open hunter2-secret")</script>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const evidence = new RecordingStore();
  const manager = new LocalChromiumSessionManager({ workDir, evidence, workerId: 'live-activity' });
  const job = (runId: string) => ({ runId, teamId: 'team1', platform: 'web', targetUrl: origin, testTitle: 'Live activity', viewport: { width: 1280, height: 720 } }) as unknown as RunJob;
  const runId = '77777777-7777-7777-7777-777777777777';
  const hiddenRunId = '88888888-8888-8888-8888-888888888888';
  try {
    const handle = await manager.openSession({ job: job(runId), secrets: ['hunter2-secret'] });
    const page = manager.getLivePage(handle.sessionId)!;
    await page.goto(origin);
    const [second] = await Promise.all([page.context().waitForEvent('page'), page.evaluate(() => { window.open('/second'); })]);
    await second.waitForLoadState();
    // What a tab does before the browser reports it to the runner is not recorded, so act once it is known.
    await second.evaluate(() => fetch('/data').then(() => console.log('second tab open')));
    const latest = () => evidence.live.at(-1);
    await until('both tabs', () => Boolean(latest()?.console.some((record) => text(record) === 'second tab open')));

    const shown = latest()!;
    assert.deepEqual(shown.console.map((record) => record.page_id), ['page_1', 'page_2']);
    assert.deepEqual([...new Set(shown.network.map((record) => record.page_id))], ['page_1', 'page_2']);
    assert.doesNotMatch(JSON.stringify(evidence.live), /hunter2-secret/);

    // Past the limit the newest records stay, both for the viewer and in the stored log.
    await page.evaluate(() => { for (let i = 1; i <= 2_100; i += 1) console.log(`line ${i}`); });
    await until('the last line', () => Boolean(latest()?.console.some((record) => text(record) === 'line 2100')));
    assert.equal(latest()!.console.length, 200);
    assert.ok(evidence.live.every((activity, i) => i === 0 || activity.revision > evidence.live[i - 1]!.revision));

    await manager.finalizeSession(handle);
    const stored = async (name: string) => new TextDecoder().decode((await evidence.get('team1', runId, name))!.bytes)
      .trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    const consoleLog = await stored(CONSOLE_NDJSON_FILE);
    assert.equal(consoleLog.length, 2_000);
    assert.equal(text(consoleLog.at(-1)!), 'line 2100');
    // The run page joins the live and the stored records by this identity.
    const finals = new Set([...consoleLog, ...(await stored(NETWORK_NDJSON_FILE))].map(identity));
    assert.ok([...latest()!.console, ...latest()!.network].every((record) => finals.has(identity(record))));

    const seen = evidence.live.length;
    const hidden = await manager.openSession({ job: job(hiddenRunId), hideLiveView: true });
    await manager.getLivePage(hidden.sessionId)!.goto(origin);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await manager.finalizeSession(hidden);
    assert.equal(evidence.live.length, seen, 'a protected Run publishes nothing');
  } finally {
    await manager.disposeAll();
    server.close();
    rmSync(workDir, { recursive: true, force: true });
  }
});
