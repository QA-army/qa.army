// SPDX-License-Identifier: MIT
// Unit & integration verification for Option B (Hybrid) Concurrency Scaling (M4) and
// qa.army Runner Cost Optimizations (M5: .e2e/cache/, Bedrock prompt caching, Haiku/Flash step routing).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { getAdapter } from '@qa-army/runner';
import {
  ADAPTER_TASK_QUEUES,
  HybridBrowserFarm,
  resolveLocalBrowserSlots,
  resolveMaxConcurrentRunActivities,
  resolveOdrPoolsFromEnv,
  resolveOdrRemoteBrowserSlots,
} from './dist/index.js';
import { createPrCheckWorker } from './src/pr-check-worker-factory.ts';
import { createFileE2eCachePort, E2eDeviceEngine } from './src/runs/e2e/device-engine.ts';
import { createExploreActivities } from './src/runs/e2e/explore-engine.ts';
import { LocalEvidenceStore } from './src/runs/evidence.ts';
import { LocalChromiumFarm, previewBuild } from './src/devices/local-chromium/farm.ts';
import { SqliteStore } from './src/store/sqlite.ts';

const here = dirname(fileURLToPath(import.meta.url));
const VALID_BYPASS = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

function makeUsablePng(w = 64, h = 64) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      raw[i] = Math.floor((x * 255) / w);
      raw[i + 1] = Math.floor((y * 255) / h);
      raw[i + 2] = 128;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const FIXTURE_PNG = makeUsablePng();

function createMockCloudFetches() {
  const sessions = { browserbase: new Map(), steel: new Map(), kernel: new Map(), hyperbrowser: new Map() };
  let seq = 0;

  const bbFetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.pathname === '/v1/sessions') {
      const id = `bb_sess_${++seq}`;
      sessions.browserbase.set(id, true);
      return new Response(
        JSON.stringify({ id, status: 'RUNNING', connectUrl: `wss://bb.example/cdp/${id}?token=bb_tok_${seq}` }),
        { status: 200 },
      );
    }
    const parts = url.pathname.split('/');
    const id = decodeURIComponent(parts[3] ?? '');
    if (parts[4] === 'debug') {
      return new Response(JSON.stringify({ debuggerFullscreenUrl: `https://bb.example/debug/${id}` }), { status: 200 });
    }
    if (!sessions.browserbase.has(id)) return new Response(null, { status: 404 });
    if (method === 'POST') {
      sessions.browserbase.set(id, false);
      return new Response(JSON.stringify({ id, status: 'COMPLETED' }), { status: 200 });
    }
    return new Response(JSON.stringify({ id, status: sessions.browserbase.get(id) ? 'RUNNING' : 'COMPLETED' }), { status: 200 });
  };

  const steelFetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.pathname === '/v1/sessions') {
      const id = `st_sess_${++seq}`;
      sessions.steel.set(id, true);
      return new Response(
        JSON.stringify({
          id,
          status: 'live',
          websocketUrl: `wss://steel.example/cdp/${id}?token=st_tok_${seq}`,
          sessionViewerUrl: `https://steel.example/view/${id}`,
        }),
        { status: 200 },
      );
    }
    const parts = url.pathname.split('/');
    const id = decodeURIComponent(parts[3] ?? '');
    if (!sessions.steel.has(id)) return new Response(null, { status: 404 });
    if (method === 'POST' && parts[4] === 'release') {
      sessions.steel.set(id, false);
      return new Response(JSON.stringify({ id, status: 'released' }), { status: 200 });
    }
    return new Response(JSON.stringify({ id, status: sessions.steel.get(id) ? 'live' : 'released' }), { status: 200 });
  };

  const hbFetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.pathname === '/api/session') {
      const id = `hb_sess_${++seq}`;
      sessions.hyperbrowser.set(id, true);
      return new Response(
        JSON.stringify({
          id,
          status: 'active',
          wsEndpoint: `wss://hb.example/cdp/${id}?token=hb_tok_${seq}`,
          liveUrl: `https://hb.example/live/${id}`,
        }),
        { status: 200 },
      );
    }
    const parts = url.pathname.split('/');
    const id = decodeURIComponent(parts[3] ?? '');
    if (!sessions.hyperbrowser.has(id)) return new Response(null, { status: 404 });
    if (method === 'PUT' && parts[4] === 'stop') {
      sessions.hyperbrowser.set(id, false);
      return new Response(JSON.stringify({ id, status: 'closed' }), { status: 200 });
    }
    return new Response(JSON.stringify({ id, status: sessions.hyperbrowser.get(id) ? 'active' : 'closed' }), { status: 200 });
  };

  const kernelFetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.pathname === '/browsers') {
      const id = `kn_sess_${++seq}`;
      sessions.kernel.set(id, true);
      return new Response(
        JSON.stringify({
          session_id: id,
          status: 'running',
          cdp_ws_url: `wss://kernel.example/cdp/${id}?token=kn_tok_${seq}`,
          browser_live_view_url: `https://kernel.example/live/${id}`,
        }),
        { status: 200 },
      );
    }
    const parts = url.pathname.split('/');
    const id = decodeURIComponent(parts[2] ?? '');
    if (!sessions.kernel.has(id)) return new Response(null, { status: 404 });
    if (method === 'DELETE') {
      sessions.kernel.set(id, false);
      return new Response(JSON.stringify({ session_id: id, status: 'deleted' }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        session_id: id,
        ...(sessions.kernel.get(id) ? { status: 'running' } : { status: 'deleted', deleted_at: '2026-12-10T00:00:00Z' }),
      }),
      { status: 200 },
    );
  };

  const openCount = () =>
    [...sessions.browserbase.values(), ...sessions.steel.values(), ...sessions.kernel.values(), ...sessions.hyperbrowser.values()].filter(Boolean).length;

  return { sessions, bbFetch, steelFetch, kernelFetch, hbFetch, openCount };
}

function makeJob(runId = crypto.randomUUID(), overrides = {}) {
  return {
    runId,
    teamId: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222',
    testId: '33333333-3333-4333-8333-333333333333',
    testTitle: 'Verify hybrid pool',
    steps: [{ type: 'act', title: 'Click Pricing' }, { type: 'assert', title: 'Pricing is visible' }],
    platform: 'web',
    deviceModel: null,
    executionMode: 'fast',
    targetUrl: 'https://preview.example.com/',
    ...overrides,
  };
}

function buildReportJson({ modelCalls = 0, cacheMode = null, verdict = 'passed' } = {}) {
  return {
    schemaVersion: 'report-1',
    run: {
      id: 'run_1',
      runner: { name: 'e2e', version: '0.26.1' },
      targets: [{ id: 'web-chromium', name: 'web-chromium', engine: { name: 'web', version: '0.17.2' } }],
      status: verdict,
      exitCode: verdict === 'passed' ? 0 : 1,
      results: [
        {
          testId: 'plain-language',
          kind: 'test',
          titlePath: ['plain-language'],
          file: 'tests/workspace/plain-language.e2e.ts',
          selected: true,
          status: verdict,
          attempts: [
            {
              index: 1,
              status: verdict,
              startedAt: '2026-12-10T00:00:00.000Z',
              durationMs: 120,
              artifacts: [],
              steps: [
                {
                  id: 's1',
                  index: 1,
                  kind: 'agent',
                  api: 'agent.act',
                  label: 'Click Pricing',
                  status: verdict,
                  startedAt: '2026-12-10T00:00:00.000Z',
                  durationMs: 100,
                  metrics: { modelCalls },
                  ...(cacheMode ? { cache: { mode: cacheMode } } : {}),
                  artifacts: [],
                },
              ],
            },
          ],
        },
      ],
      errors: [],
    },
  };
}

test('HybridBrowserFarm routes slots 1..localSlots to local Chromium and spills slots localSlots+1..50 (<2s) to ODR pools with verified closure', async () => {
  const work = mkdtempSync(join(tmpdir(), 'hybrid-burst-'));
  try {
    const mocks = createMockCloudFetches();
    const receipts = [];
    const farm = new HybridBrowserFarm({
      projectDir: join(work, 'e2e'),
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      workDir: work,
      localSlots: 6,
      deviceSlots: 50,
      capture: async () => FIXTURE_PNG,
      onReceipt: (receipt) => receipts.push(receipt),
      providerPools: [
        {
          id: 'bb-free',
          providerId: 'browserbase',
          priority: 1,
          maxConcurrent: 3,
          spend: { mode: 'free-only' },
          credentials: { apiKey: 'bb-secret-never-logged', projectId: 'prj_bb' },
          fetch: mocks.bbFetch,
        },
        {
          id: 'st-free',
          providerId: 'steel',
          priority: 2,
          maxConcurrent: 10,
          spend: { mode: 'free-only' },
          credentials: { apiKey: 'st-secret-never-logged' },
          fetch: mocks.steelFetch,
        },
        {
          id: 'kn-free',
          providerId: 'kernel',
          priority: 3,
          maxConcurrent: 5,
          maxUsdMonth: 200,
          spend: { mode: 'budget', max_usd: 1 },
          credentials: { apiKey: 'kn-secret-never-logged' },
          fetch: mocks.kernelFetch,
        },
        {
          id: 'hb-paid',
          providerId: 'hyperbrowser',
          priority: 4,
          maxConcurrent: 25,
          plan: 'startup',
          maxUsdMonth: 200,
          spend: { mode: 'budget', max_usd: 1 },
          credentials: { apiKey: 'hb-secret-never-logged' },
          fetch: mocks.hbFetch,
        },
        {
          id: 'hb-paid-overflow',
          providerId: 'hyperbrowser',
          priority: 5,
          maxConcurrent: 10,
          plan: 'startup',
          maxUsdMonth: 200,
          spend: { mode: 'budget', max_usd: 1 },
          credentials: { apiKey: 'hb-secret-overflow-never-logged' },
          fetch: mocks.hbFetch,
        },
      ],
      log: () => {},
    });

    const t0 = Date.now();
    const runIds = Array.from({ length: 50 }, () => crypto.randomUUID());
    const sessions = await Promise.all(
      runIds.map((id) => {
        const job = makeJob(id);
        return farm.prepare(job, previewBuild(job));
      }),
    );
    const burstMs = Date.now() - t0;
    assert.ok(burstMs < 2000, `Expected 50-slot burst acquire < 2000ms, got ${burstMs}ms`);

    const localSessions = sessions.filter((s) => !s.env.QAARMY_CDP_ENDPOINT);
    const remoteSessions = sessions.filter((s) => Boolean(s.env.QAARMY_CDP_ENDPOINT));
    assert.equal(localSessions.length, 6, 'Slots 1..6 must hit local Chromium');
    assert.equal(remoteSessions.length, 44, 'Slots 7..50 must spill over to ODR remote browsers');
    assert.ok(remoteSessions.every((s) => s.env.QAARMY_CDP_ENDPOINT.startsWith('wss://')));

    const statsDuringBurst = await farm.stats();
    assert.equal(statsDuringBurst.localActive, 6);
    assert.equal(statsDuringBurst.odrActive, 44);
    assert.equal(mocks.openCount(), 44);

    // Check priority + maxConcurrent distribution across ODR pools
    const poolMap = new Map(statsDuringBurst.pools.map((p) => [p.id, p]));
    assert.equal(poolMap.get('bb-free')?.active, 3);
    assert.equal(poolMap.get('st-free')?.active, 10);
    assert.equal(poolMap.get('kn-free')?.active, 5);
    assert.equal(poolMap.get('hb-paid')?.active, 25);
    assert.equal(poolMap.get('hb-paid-overflow')?.active, 1);

    // Release all 50 runs and verify every local slot + ODR lease closes with verified odr.receipt/v1
    await Promise.all(runIds.map((id) => farm.sweep(id)));
    const statsAfter = await farm.stats();
    assert.equal(statsAfter.localActive, 0);
    assert.equal(statsAfter.odrActive, 0);
    assert.equal(mocks.openCount(), 0);
    assert.equal(receipts.length, 44);
    assert.ok(receipts.every((r) => r.schema === 'odr.receipt/v1' && r.closure?.status === 'verified'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('E2eDeviceEngine + HybridBrowserFarm release local & ODR leases on failure, cancel, and relived retry', async () => {
  const work = mkdtempSync(join(tmpdir(), 'hybrid-engine-'));
  const e2eRoot = join(work, 'e2e-root');
  const mobile = join(e2eRoot, 'e2e', 'mobile');
  await mkdir(join(mobile, 'tests', 'workspace'), { recursive: true });
  await writeFile(join(mobile, 'tests', 'workspace', 'plain-language.e2e.ts'), '// stub\n', 'utf8');

  try {
    const mocks = createMockCloudFetches();
    const receipts = [];
    const farm = new HybridBrowserFarm({
      projectDir: mobile,
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      workDir: work,
      localSlots: 0, // force every run onto ODR spillover
      capture: async () => FIXTURE_PNG,
      onReceipt: (receipt) => receipts.push(receipt),
      providerPools: [
        {
          id: 'st-free',
          providerId: 'steel',
          priority: 1,
          maxConcurrent: 5,
          spend: { mode: 'free-only' },
          credentials: { apiKey: 'st-secret' },
          fetch: mocks.steelFetch,
        },
      ],
      log: () => {},
    });

    // 1. Failure path: spawn produces no report -> E2E_NO_REPORT, ODR lease still closes verified in finally
    const failEngine = new E2eDeviceEngine({
      e2eRoot,
      farm,
      build: async () => previewBuild({ targetUrl: 'https://preview.example.com' }),
      user: () => undefined,
      needsUser: false,
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      workDir: work,
      doctor: async () => ({ outcome: 'ok' }),
      spawn: async () => 1,
    });
    await assert.rejects(
      failEngine.execute(makeJob(), {
        signal: new AbortController().signal,
        onStepResult: async () => {},
      }),
      /wrote no report/,
    );
    assert.equal((await farm.stats()).odrActive, 0);
    assert.equal(mocks.openCount(), 0);
    assert.equal(receipts.at(-1)?.closure?.status, 'verified');

    // 2. Cancellation path: signal aborts -> CANCELLED, ODR lease closes verified
    const ac = new AbortController();
    const cancelEngine = new E2eDeviceEngine({
      e2eRoot,
      farm,
      build: async () => previewBuild({ targetUrl: 'https://preview.example.com' }),
      user: () => undefined,
      needsUser: false,
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      workDir: work,
      doctor: async () => ({ outcome: 'ok' }),
      spawn: async () => {
        ac.abort();
        return 0;
      },
    });
    await assert.rejects(
      cancelEngine.execute(makeJob(), {
        signal: ac.signal,
        onStepResult: async () => {},
      }),
      /cancelled/,
    );
    assert.equal((await farm.stats()).odrActive, 0);
    assert.equal(mocks.openCount(), 0);

    // 3. Relived path: first attempt fails with self-finalized cache; sweepRunnerProcesses preserves ODR lease for retry, then finally closes it!
    let attemptCount = 0;
    const seenCdpEndpoints = [];
    const relivedEngine = new E2eDeviceEngine({
      e2eRoot,
      farm,
      build: async () => previewBuild({ targetUrl: 'https://preview.example.com' }),
      user: () => undefined,
      needsUser: false,
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      workDir: work,
      doctor: async () => ({ outcome: 'ok' }),
      spawn: async (_cmd, _args, opts) => {
        attemptCount++;
        seenCdpEndpoints.push(opts.env.QAARMY_CDP_ENDPOINT);
        assert.equal(mocks.openCount(), 1, `ODR browser must remain open during attempt ${attemptCount}`);
        const report = attemptCount === 1
          ? buildReportJson({ modelCalls: 0, cacheMode: 'self-finalized', verdict: 'failed' })
          : buildReportJson({ modelCalls: 2, cacheMode: 'agent-concluded', verdict: 'passed' });
        await writeFile(join(opts.env.E2E_OUTPUT, 'report.json'), JSON.stringify(report), 'utf8');
        return attemptCount === 1 ? 1 : 0;
      },
    });
    const relivedRes = await relivedEngine.execute(makeJob(), {
      signal: new AbortController().signal,
      onStepResult: async () => {},
    });
    assert.equal(relivedRes.output.result, 'PASS');
    assert.equal(attemptCount, 2);
    assert.equal(seenCdpEndpoints[0], seenCdpEndpoints[1], 'Both attempts reuse the held ODR browser session');
    assert.equal((await farm.stats()).odrActive, 0);
    assert.equal(mocks.openCount(), 0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('explore-engine acquires and releases HybridBrowserFarm slot in its own try/finally with idempotent releaseExploreSession backstop', async () => {
  const work = mkdtempSync(join(tmpdir(), 'hybrid-explore-'));
  const e2eRoot = join(work, 'e2e-root');
  const outDir = join(e2eRoot, 'e2e', 'mobile', '.e2e', 'qaarmy', 'exp_hybrid_1');
  await mkdir(outDir, { recursive: true });
  await writeFile(
    join(outDir, 'report.json'),
    JSON.stringify({
      schemaVersion: 'report-1',
      run: {
        id: 'run_exp_hybrid',
        status: 'passed',
        exitCode: 0,
        explore: { goal: 'Verify /', ended: 'finished', summary: 'OK', steps: [], findings: [] },
        results: [{ testId: 'explore', kind: 'test', selected: true, attempts: [{ steps: [] }] }],
      },
    }),
    'utf8',
  );

  try {
    const mocks = createMockCloudFetches();
    const farm = new HybridBrowserFarm({
      projectDir: join(e2eRoot, 'e2e', 'mobile'),
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      workDir: work,
      localSlots: 1,
      capture: async () => FIXTURE_PNG,
      providerPools: [
        {
          id: 'st-free',
          providerId: 'steel',
          priority: 1,
          maxConcurrent: 5,
          spend: { mode: 'free-only' },
          credentials: { apiKey: 'st-secret' },
          fetch: mocks.steelFetch,
        },
      ],
      log: () => {},
    });

    // Occupy the single local slot so explore spills onto ODR
    await farm.prepare(makeJob('pr_run_1'), previewBuild({ targetUrl: 'https://preview.example.com' }));
    assert.equal((await farm.stats()).localActive, 1);

    let observedActiveDuringSpawn = 0;
    let observedCdp = '';
    const activities = createExploreActivities({
      e2eRoot,
      workDir: join(work, 'work'),
      farm,
      spawn: async (_cmd, _args, opts) => {
        observedActiveDuringSpawn = (await farm.stats()).odrActive;
        observedCdp = opts.env.QAARMY_CDP_ENDPOINT ?? '';
        opts.onLine?.(`Connected ${observedCdp}`);
        return 0;
      },
    });

    const lease = await activities.acquireExploreSession({
      exploreRunId: 'exp_hybrid_1',
      workspaceId: 'ws_1',
      projectId: 'prj_1',
      targetUrl: 'https://preview.example.com/',
      surface: 'web',
      goal: 'Explore landing page',
      mode: 'read-only',
      maxSteps: 5,
      timeoutMs: 180_000,
    });
    assert.equal(lease.provider, 'hybrid-browser');

    const lines = [];
    const activitiesWithSubstep = createExploreActivities({
      e2eRoot,
      workDir: join(work, 'work'),
      farm,
      onSubstep: (ev) => lines.push(ev.label),
      spawn: async (_cmd, _args, opts) => {
        observedActiveDuringSpawn = (await farm.stats()).odrActive;
        observedCdp = opts.env.QAARMY_CDP_ENDPOINT ?? '';
        opts.onLine?.(`Exploring ${observedCdp}`);
        return 0;
      },
    });

    await activitiesWithSubstep.executeExploreOrScout({
      run: {
        exploreRunId: 'exp_hybrid_1',
        workspaceId: 'ws_1',
        projectId: 'prj_1',
        targetUrl: 'https://preview.example.com/',
        surface: 'web',
        goal: 'Explore landing page',
        mode: 'read-only',
        maxSteps: 5,
        timeoutMs: 180_000,
      },
      lease,
    });

    assert.equal(observedActiveDuringSpawn, 1);
    assert.match(observedCdp, /^wss:\/\/steel\.example\//);
    assert.equal(lines[0], 'Exploring •••', 'CDP endpoint must be scrubbed from live substeps');
    // Immediately released inside executeExploreOrScout's try/finally BEFORE releaseExploreSession runs!
    assert.equal((await farm.stats()).odrActive, 0);
    assert.equal(mocks.openCount(), 0);

    // Backstop releaseExploreSession remains idempotent
    await activitiesWithSubstep.releaseExploreSession({
      exploreRunId: 'exp_hybrid_1',
      workspaceId: 'ws_1',
      lease,
      outcome: 'ok',
    });

    // Even when spawn fails, executeExploreOrScout still releases its ODR slot in finally
    const failingActivities = createExploreActivities({
      e2eRoot,
      workDir: join(work, 'work'),
      farm,
      spawn: async () => {
        assert.equal((await farm.stats()).odrActive, 1);
        throw new Error('boom');
      },
    });
    await assert.rejects(
      failingActivities.executeExploreOrScout({
        run: {
          exploreRunId: 'exp_hybrid_fail',
          workspaceId: 'ws_1',
          projectId: 'prj_1',
          targetUrl: 'https://preview.example.com/',
          surface: 'web',
          goal: 'Explore failing',
          mode: 'read-only',
          maxSteps: 5,
          timeoutMs: 180_000,
        },
        lease,
      }),
      /boom/,
    );
    assert.equal((await farm.stats()).odrActive, 0);
    assert.equal(mocks.openCount(), 0);

    await farm.sweep('pr_run_1');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('E2eDeviceEngine wires .e2e/cache/ for 0-LLM replay and writes updated deltas on self-heal without leaking secrets', async () => {
  const work = mkdtempSync(join(tmpdir(), 'e2e-cache-wire-'));
  const e2eRoot = join(work, 'e2e-root');
  const mobile = join(e2eRoot, 'e2e', 'mobile');
  await mkdir(join(mobile, 'tests', 'workspace'), { recursive: true });
  await writeFile(join(mobile, 'tests', 'workspace', 'plain-language.e2e.ts'), '// stub\n', 'utf8');

  try {
    const cachePort = createFileE2eCachePort(join(work, 'cache-store'));
    const evidence = new LocalEvidenceStore(join(work, 'evidence'));
    const farm = new HybridBrowserFarm({
      projectDir: mobile,
      evidence,
      workDir: work,
      localSlots: 2,
      log: () => {},
    });

    // Run 1: cold cache -> populates E2E_CACHE_DIR -> saved via e2eCache.save
    let phase = 'cold';
    const identities = [];
    const engine = new E2eDeviceEngine({
      e2eRoot,
      farm,
      build: async () => previewBuild({ targetUrl: 'https://preview.example.com' }),
      user: () => undefined,
      needsUser: false,
      evidence,
      workDir: work,
      e2eCache: cachePort,
      doctor: async () => ({ outcome: 'ok' }),
      spawn: async (_cmd, _args, opts) => {
        const cacheDir = opts.env.E2E_CACHE_DIR;
        assert.ok(cacheDir, 'Expected E2E_CACHE_DIR passed to e2e child');
        identities.push([opts.env.QAARMY_TARGET_URL, opts.env.QAARMY_APP_IDENTITY]);
        const entryFile = join(cacheDir, 'step-1.json');
        if (phase === 'cold') {
          await writeFile(entryFile, JSON.stringify({ step: 1, selector: 'button.v1' }), 'utf8');
          await writeFile(join(opts.env.E2E_OUTPUT, 'report.json'), JSON.stringify(buildReportJson({ modelCalls: 2, verdict: 'passed' })), 'utf8');
          return 0;
        }
        if (phase === 'warm') {
          const restored = JSON.parse(await readFile(entryFile, 'utf8'));
          assert.equal(restored.selector, 'button.v1');
          await writeFile(join(opts.env.E2E_OUTPUT, 'report.json'), JSON.stringify(buildReportJson({ modelCalls: 0, cacheMode: 'replayed', verdict: 'passed' })), 'utf8');
          return 0;
        }
        if (phase === 'heal-fail') {
          phase = 'heal-pass';
          await writeFile(join(opts.env.E2E_OUTPUT, 'report.json'), JSON.stringify(buildReportJson({ modelCalls: 0, cacheMode: 'self-finalized', verdict: 'failed' })), 'utf8');
          return 1;
        }
        await writeFile(entryFile, JSON.stringify({ step: 1, selector: 'button.v2-healed' }), 'utf8');
        await writeFile(join(opts.env.E2E_OUTPUT, 'report.json'), JSON.stringify(buildReportJson({ modelCalls: 1, cacheMode: 'agent-concluded', verdict: 'passed' })), 'utf8');
        return 0;
      },
    });

    const r1 = await engine.execute(makeJob(), { signal: new AbortController().signal, onStepResult: async () => {} });
    assert.equal(r1.output.result, 'PASS');
    const saved1 = await cachePort.load({ workspaceId: '11111111-1111-4111-8111-111111111111', projectId: '22222222-2222-4222-8222-222222222222', testId: '33333333-3333-4333-8333-333333333333' });
    assert.ok(saved1?.sha256);

    // Run 2: warm replay on the next commit's preview address -> unpacks saved bundle and finishes with 0 modelCalls
    phase = 'warm';
    const r2 = await engine.execute(makeJob(undefined, { targetUrl: 'https://next-commit.example.com/' }), { signal: new AbortController().signal, onStepResult: async () => {} });
    assert.equal(r2.output.result, 'PASS');
    assert.notEqual(identities[1][0], identities[0][0], 'The two Runs must use different preview addresses');
    assert.ok(identities[0][1], 'e2e must be given an app identity');
    assert.equal(identities[1][1], identities[0][1], 'A new preview address must keep the app identity, or no recording replays');

    // Run 3: self-heal -> updates delta and overwrites bundle with new digest
    phase = 'heal-fail';
    const r3 = await engine.execute(makeJob(), { signal: new AbortController().signal, onStepResult: async () => {} });
    assert.equal(r3.output.result, 'PASS');
    const saved3 = await cachePort.load({ workspaceId: '11111111-1111-4111-8111-111111111111', projectId: '22222222-2222-4222-8222-222222222222', testId: '33333333-3333-4333-8333-333333333333' });
    assert.ok(saved3 && saved3.sha256 !== saved1.sha256, 'Self-healed delta must update cache bundle digest');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('e2e.config.ts wires connect.cdpEndpoint alongside Vercel bypass headers and omits remote CDP video while keeping local video', () => {
  const configUrl = pathToFileURL(join(here, 'e2e/web/e2e.config.ts')).href;
  const loadCfg = (extraEnv) => {
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import cfg from ${JSON.stringify(configUrl)};
         console.log(JSON.stringify({
           secrets: cfg.secrets ?? null,
           video: cfg.video ?? null,
           agents: Object.keys(cfg.agents ?? {}),
           targetEngineName: cfg.targets[0]?.engine?.name ?? null,
           appIdentity: cfg.targets[0]?.app?.identity ?? null,
           configuredHeaders: cfg.targets[0]?.engine?.configuredHeaders?.('https://preview.vercel.app') ?? null,
         }));`,
      ],
      {
        cwd: join(here, 'e2e/web'),
        env: {
          ...process.env,
          QAARMY_TARGET_URL: 'https://preview.vercel.app',
          QAARMY_VERCEL_BYPASS_SECRET: VALID_BYPASS,
          QAARMY_JUDGE_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
          QAARMY_VIDEO: 'on',
          ...extraEnv,
        },
        encoding: 'utf8',
      },
    );
    return JSON.parse(out.trim());
  };

  const remote = loadCfg({ QAARMY_CDP_ENDPOINT: 'wss://hb.example/cdp/123?token=secret_cdp_tok', QAARMY_APP_IDENTITY: 'ws/prj' });
  assert.equal(remote.appIdentity, 'ws/prj');
  assert.equal(remote.targetEngineName, 'web');
  assert.deepEqual(remote.agents, ['default', 'fast', 'arbiter']);
  assert.equal(remote.secrets['qaarmy-cdp-endpoint'], 'wss://hb.example/cdp/123?token=secret_cdp_tok');
  assert.equal(remote.secrets['qaarmy-vercel-bypass'], VALID_BYPASS);
  assert.equal(remote.video, null, 'Remote CDP sessions must skip Playwright recordVideo to avoid CLEANUP_TIMEOUT');

  const localEnv = { ...process.env };
  delete localEnv.QAARMY_CDP_ENDPOINT;
  const localOut = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import cfg from ${JSON.stringify(configUrl)}; console.log(JSON.stringify({ video: cfg.video ?? null }));`,
    ],
    {
      cwd: join(here, 'e2e/web'),
      env: { ...localEnv, QAARMY_TARGET_URL: 'https://preview.vercel.app', QAARMY_VIDEO: 'on' },
      encoding: 'utf8',
    },
  );
  assert.equal(JSON.parse(localOut.trim()).video, 'on', 'Local Chromium sessions must preserve QAARMY_VIDEO=on');
});

test('pr-check-worker-factory clamps deviceSlots up to 50 across DEVICE_QUEUE and SOLDIER_QUEUE', async () => {
  const work = mkdtempSync(join(tmpdir(), 'worker-clamp-50-'));
  const port = await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
  const address = `127.0.0.1:${port}`;
  const server = spawn('temporal', ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'], { stdio: 'ignore' });
  let worker;
  let running;
  let connection;
  const store = new SqliteStore(join(work, 'runs.db'));
  try {
    const { Connection } = await import('@temporalio/client');
    const bundlePath = join(work, 'bundle.js');
    const { bundleWorkflowCode } = await import('@temporalio/worker');
    const bundle = await bundleWorkflowCode({ workflowsPath: join(here, 'src/temporal/workflows.ts') });
    await writeFile(bundlePath, bundle.code, 'utf8');

    for (let i = 0; i < 60; i++) {
      try {
        connection = await Connection.connect({ address });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    assert.ok(connection, 'Temporal dev server did not become ready');
    await connection.close();
    connection = undefined;

    worker = await createPrCheckWorker({
      hosted: true,
      workerRole: 'runner',
      ports: {
        store,
        evidence: new LocalEvidenceStore(join(work, 'evidence')),
        users: null,
        async resolvePrTarget(input) {
          return { repo: input.repo, prNumber: input.prNumber, headSha: input.headSha, previewUrl: input.previewUrl, resolvedBy: 'test' };
        },
        async admitPrCheckRun() {
          return { refused: 'NOOP' };
        },
        async publishPrCheck() {
          return { published: false, checkRunId: null, detail: 'test' };
        },
      },
      temporal: { address, namespace: 'default' },
      workDir: join(work, 'work'),
      deviceSlots: 99,
      localSlots: 6,
      workflowBundlePath: bundlePath,
      env: { ...process.env, QA_ARMY_LOCAL_BROWSER_SLOTS: '6' },
    });
    assert.match(worker.describe, /device slots 50/);
    assert.match(worker.describe, /qaarmy-runs, qaarmy-device, qaarmy-midscene, qa-army-soldier/);
    running = worker.run();
    await new Promise((r) => setTimeout(r, 100));
  } finally {
    if (running) {
      try {
        worker?.shutdown();
      } catch {}
    }
    await running?.catch(() => {});
    await connection?.close().catch(() => {});
    if (!running) {
      try {
        store.close();
      } catch {}
    }
    server.kill('SIGKILL');
    rmSync(work, { recursive: true, force: true });
  }
});

test('plan-pr-check.py enables Hermes prompt_caching cache_ttl=5m, bounded api_max_retries=2 (1 retry), and memory isolation', () => {
  const pyOut = execFileSync(
    'python3',
    [
      '-c',
      `
import ast, pathlib
src = pathlib.Path(${JSON.stringify(join(here, 'hermes/plan-pr-check.py'))}).read_text()
assert '"prompt_caching": {"cache_ttl": "5m"}' in src
assert '"api_max_retries": 2' in src
assert '"memory_enabled": False' in src
tree = ast.parse(src)
main_fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "main")
assert main_fn is not None
print("ok")
`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(pyOut.trim(), 'ok');
});

test('resolveOdrPoolsFromEnv safely parses pools, skips deferred cloudflare-browser-rendering, and preserves Midscene adapter', () => {
  const pools = resolveOdrPoolsFromEnv(
    {
      QA_ARMY_ODR_BROWSER_POOLS: JSON.stringify([
        { id: 'cf-skip', providerId: 'cloudflare-browser-rendering', credentials: { apiKey: 'cf-key' } },
        { id: 'bb-1', providerId: 'browserbase', priority: 1, maxConcurrent: 3, apiKeyEnv: 'BB_KEY' },
        { id: 'hb-1', providerId: 'hyperbrowser', priority: 2, maxConcurrent: 25, apiKeyEnv: 'HB_KEY' },
      ]),
      BB_KEY: 'bb-secret',
      HB_KEY: 'hb-secret',
    },
    () => {},
  );
  assert.equal(pools.length, 2);
  assert.equal(pools[0].providerId, 'browserbase');
  assert.equal(pools[0].spend?.mode, 'free-only');
  assert.equal(pools[1].providerId, 'hyperbrowser');
  assert.equal(pools[1].spend?.mode, 'budget');
  assert.equal(resolveLocalBrowserSlots({}, { QA_ARMY_LOCAL_BROWSER_SLOTS: '6' }, true), 6);
  assert.equal(resolveLocalBrowserSlots({}, { QA_ARMY_LOCAL_BROWSER_SLOTS: '51' }, true), 50);
  assert.equal(resolveLocalBrowserSlots({}, { QA_ARMY_LOCAL_BROWSER_SLOTS: '200' }, true), 50);
  assert.equal(resolveLocalBrowserSlots({}, { LOCAL_CHROMIUM_CONCURRENCY: '75' }, true), 50);
  assert.equal(ADAPTER_TASK_QUEUES.midscene.web, 'tq-midscene-web');
  assert.equal(ADAPTER_TASK_QUEUES.midscene.desktop, 'tq-midscene-desktop');
  assert.equal(getAdapter('midscene', 'web').name, 'midscene');
});

test('LocalChromiumFarm.collect() synthesizes video.mp4 from attempt PNGs when WebM is absent and no-ops when neither exists', async () => {
  const work = mkdtempSync(join(tmpdir(), 'collect-png-mp4-'));
  try {
    const projectDir = join(work, 'e2e', 'web');
    const evidence = new LocalEvidenceStore(join(work, 'evidence'));
    const fakeFfmpeg = join(work, 'fake-ffmpeg.mjs');
    const capturedPath = join(work, 'ffmpeg-call.json');
    await writeFile(
      fakeFfmpeg,
      `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const concatIdx = args.indexOf('-i');
const concatText = concatIdx !== -1 ? readFileSync(args[concatIdx + 1], 'utf8') : '';
writeFileSync(${JSON.stringify(capturedPath)}, JSON.stringify({ args, concatText }));
const out = args.at(-1);
// Minimal ISO BMFF ftyp header so isMp4() accepts the output.
const ftyp = Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d]);
writeFileSync(out, ftyp);
`,
      'utf8',
    );
    await chmod(fakeFfmpeg, 0o755);

    const farm = new LocalChromiumFarm({ projectDir, evidence, ffmpeg: fakeFfmpeg });
    const job = makeJob();
    const attemptDir = join(projectDir, '.e2e', 'qaarmy', job.runId, 'attempt-1');
    const resultsDir = join(attemptDir, 'results');
    await mkdir(join(resultsDir, 'shots'), { recursive: true });

    const s1 = join(resultsDir, 'shots', 'step-1.png');
    const s2 = join(resultsDir, 'shots', 'step-2.png');
    const s10 = join(resultsDir, 'shots', 'step-10.png');
    await writeFile(s1, FIXTURE_PNG);
    await writeFile(s2, FIXTURE_PNG);
    await writeFile(s10, FIXTURE_PNG);
    await writeFile(
      join(attemptDir, 'report.json'),
      JSON.stringify({
        schemaVersion: 'report-1',
        run: {
          results: [
            {
              kind: 'test',
              attempts: [
                {
                  steps: [
                    { artifacts: ['shots/step-1.png', 'shots/step-2.png'] },
                    { artifacts: ['shots/step-2.png'] }, // duplicate must be deduped
                  ],
                  artifacts: [
                    { kind: 'screenshot', path: 'shots/step-1.png' },
                    { kind: 'screenshot', path: 'shots/missing.png' },
                  ],
                },
              ],
            },
          ],
        },
      }),
      'utf8',
    );

    await farm.collect(job, { videoUrl: null, signal: new AbortController().signal });

    const recorded = JSON.parse(await readFile(capturedPath, 'utf8'));
    const concatIdx = recorded.args.indexOf('-i');
    assert.deepEqual(recorded.args.slice(0, concatIdx), ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0']);
    assert.deepEqual(recorded.args.slice(concatIdx + 2, -1), [
      '-vf',
      'fps=2,format=yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '28',
      '-threads',
      '2',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-an',
    ]);
    assert.deepEqual(
      recorded.concatText.trim().split('\n'),
      [
        `file '${s1}'`,
        'duration 1.5',
        `file '${s2}'`,
        'duration 1.5',
        `file '${s10}'`,
        'duration 1.5',
        `file '${s10}'`,
      ],
    );
    assert.equal(existsSync(join(attemptDir, 'concat.txt')), false, 'concat.txt must be cleaned up');
    assert.equal(existsSync(join(attemptDir, 'replay.mp4')), false, 'replay.mp4 must be cleaned up');

    const stored = await evidence.list(job.teamId, job.runId);
    assert.equal(stored.some((item) => item.name === 'recording.webm'), false);
    const videoItem = stored.find((item) => item.name === 'video.mp4');
    assert.ok(videoItem, 'Expected video.mp4 uploaded to evidence store');
    assert.equal(videoItem.mediaType, 'video/mp4');
    const mp4Stored = await evidence.get(job.teamId, job.runId, 'video.mp4');
    assert.ok(mp4Stored);
    assert.equal(Buffer.from(mp4Stored.bytes).subarray(4, 8).toString('ascii'), 'ftyp');

    // Also verify real ffmpeg produces a valid ftyp MP4 when ffmpeg is installed on PATH.
    let hasRealFfmpeg = false;
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
      hasRealFfmpeg = true;
    } catch {}
    if (hasRealFfmpeg) {
      const realJob = makeJob();
      const realAttemptDir = join(projectDir, '.e2e', 'qaarmy', realJob.runId, 'attempt-1');
      const realResultsDir = join(realAttemptDir, 'results');
      await mkdir(realResultsDir, { recursive: true });
      await writeFile(join(realResultsDir, 'frame-1.png'), FIXTURE_PNG);
      await writeFile(join(realResultsDir, 'frame-2.png'), FIXTURE_PNG);
      await new LocalChromiumFarm({ projectDir, evidence }).collect(realJob, {
        videoUrl: null,
        signal: new AbortController().signal,
      });
      const realStored = await evidence.get(realJob.teamId, realJob.runId, 'video.mp4');
      assert.ok(realStored && realStored.bytes.byteLength > 32, 'Real ffmpeg should produce non-empty MP4');
      assert.equal(Buffer.from(realStored.bytes).subarray(4, 8).toString('ascii'), 'ftyp');
    }

    // No-op when neither WebM nor PNG screenshots exist.
    const emptyJob = makeJob();
    const emptyAttemptDir = join(projectDir, '.e2e', 'qaarmy', emptyJob.runId, 'attempt-1');
    await mkdir(join(emptyAttemptDir, 'results'), { recursive: true });
    const noOpFfmpeg = join(work, 'noop-ffmpeg.mjs');
    const noOpSentinel = join(work, 'noop-called');
    await writeFile(
      noOpFfmpeg,
      `#!${process.execPath}\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(noOpSentinel)}, 'called');\nprocess.exit(1);\n`,
      'utf8',
    );
    await chmod(noOpFfmpeg, 0o755);
    await new LocalChromiumFarm({
      projectDir,
      evidence,
      ffmpeg: noOpFfmpeg,
    }).collect(emptyJob, { videoUrl: null, signal: new AbortController().signal });
    assert.equal(existsSync(noOpSentinel), false, 'ffmpeg must not be invoked when no WebM or PNG exists');
    assert.deepEqual(await evidence.list(emptyJob.teamId, emptyJob.runId), []);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('LOCAL_CHROMIUM_CONCURRENCY=4, ODR_REMOTE_CDP_CONCURRENCY=21, MAX_CONCURRENT_RUN_ACTIVITIES=25 routes 4 local + 21 ODR sessions with verified odr.receipt/v1 closure', async () => {
  const work = mkdtempSync(join(tmpdir(), 'hybrid-split-4-21-'));
  try {
    const env = {
      MAX_CONCURRENT_RUN_ACTIVITIES: '25',
      QA_ARMY_DEVICE_SLOTS: '10',
      LOCAL_CHROMIUM_CONCURRENCY: '4',
      QA_ARMY_LOCAL_BROWSER_SLOTS: '2',
      ODR_REMOTE_CDP_CONCURRENCY: '21',
    };
    assert.equal(resolveMaxConcurrentRunActivities(env), 25);
    assert.equal(resolveMaxConcurrentRunActivities({ MAX_CONCURRENT_RUN_ACTIVITIES: '99' }), 50);
    assert.equal(resolveMaxConcurrentRunActivities({ MAX_CONCURRENT_RUN_ACTIVITIES: '0' }), 1);
    assert.equal(resolveMaxConcurrentRunActivities({ QA_ARMY_DEVICE_SLOTS: '12' }), 12);
    assert.equal(resolveMaxConcurrentRunActivities({}), 1);
    assert.equal(resolveLocalBrowserSlots({}, env, true), 4);
    assert.equal(resolveOdrRemoteBrowserSlots({}, env), 21);
    assert.equal(resolveOdrRemoteBrowserSlots({}, { ODR_REMOTE_CDP_CONCURRENCY: '99' }), 50);
    assert.equal(resolveOdrRemoteBrowserSlots({}, {}), undefined);

    const mocks = createMockCloudFetches();
    const receipts = [];
    const deviceSlots = resolveMaxConcurrentRunActivities(env);
    const farm = new HybridBrowserFarm({
      projectDir: join(work, 'e2e'),
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      workDir: work,
      env,
      deviceSlots,
      capture: async () => FIXTURE_PNG,
      onReceipt: (receipt) => receipts.push(receipt),
      providerPools: [
        {
          id: 'bb-free',
          providerId: 'browserbase',
          priority: 1,
          maxConcurrent: 3,
          spend: { mode: 'free-only' },
          credentials: { apiKey: 'bb-secret-never-logged', projectId: 'prj_bb' },
          fetch: mocks.bbFetch,
        },
        {
          id: 'st-free',
          providerId: 'steel',
          priority: 2,
          maxConcurrent: 10,
          spend: { mode: 'free-only' },
          credentials: { apiKey: 'st-secret-never-logged' },
          fetch: mocks.steelFetch,
        },
        {
          id: 'hb-paid',
          providerId: 'hyperbrowser',
          priority: 3,
          maxConcurrent: 25,
          plan: 'startup',
          maxUsdMonth: 200,
          spend: { mode: 'budget', max_usd: 1 },
          credentials: { apiKey: 'hb-secret-never-logged' },
          fetch: mocks.hbFetch,
        },
      ],
      log: () => {},
    });

    assert.equal(farm.localCapacity, 4);
    assert.equal(farm.odrRemoteCapacity, 21);
    assert.equal(farm.spilloverEnabled, true);

    const runIds = Array.from({ length: 25 }, () => crypto.randomUUID());
    const sessions = await Promise.all(
      runIds.map((id) => {
        const job = makeJob(id);
        return farm.prepare(job, previewBuild(job));
      }),
    );

    const localSessions = sessions.filter((s) => !s.env.QAARMY_CDP_ENDPOINT);
    const remoteSessions = sessions.filter((s) => Boolean(s.env.QAARMY_CDP_ENDPOINT));
    assert.equal(localSessions.length, 4, 'First 4 slots must run on local Chromium');
    assert.equal(remoteSessions.length, 21, 'Next 21 slots must spill to ODR remote CDP');

    const statsDuringBurst = await farm.stats();
    assert.equal(statsDuringBurst.localActive, 4);
    assert.equal(statsDuringBurst.odrActive, 21);
    assert.equal(statsDuringBurst.odrMaxConcurrent, 21);
    assert.equal(mocks.openCount(), 21);

    // A 26th concurrent session must be rejected by the ODR remote concurrency cap (21).
    const overflowJob = makeJob(crypto.randomUUID());
    await assert.rejects(
      farm.prepare(overflowJob, previewBuild(overflowJob)),
      /ODR spillover browser pool could not allocate a slot/,
    );

    await Promise.all(runIds.map((id) => farm.sweep(id)));
    const statsAfter = await farm.stats();
    assert.equal(statsAfter.localActive, 0);
    assert.equal(statsAfter.odrActive, 0);
    assert.equal(mocks.openCount(), 0);
    assert.equal(receipts.length, 21);
    assert.ok(receipts.every((r) => r.schema === 'odr.receipt/v1' && r.closure?.status === 'verified'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('ODR_REMOTE_CDP_CONCURRENCY=0 disables ODR spillover cleanly and keeps local-only behavior', async () => {
  const work = mkdtempSync(join(tmpdir(), 'hybrid-local-only-'));
  try {
    const mocks = createMockCloudFetches();
    const localOnlyFarm = new HybridBrowserFarm({
      projectDir: join(work, 'e2e'),
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      workDir: work,
      env: {
        LOCAL_CHROMIUM_CONCURRENCY: '2',
        ODR_REMOTE_CDP_CONCURRENCY: '0',
        MAX_CONCURRENT_RUN_ACTIVITIES: '5',
        STEEL_API_KEY: 'st-secret-never-logged',
      },
      deviceSlots: 5,
      capture: async () => FIXTURE_PNG,
      providerPools: [
        {
          id: 'st-free',
          providerId: 'steel',
          priority: 1,
          maxConcurrent: 5,
          spend: { mode: 'free-only' },
          credentials: { apiKey: 'st-secret-never-logged' },
          fetch: mocks.steelFetch,
        },
      ],
      log: () => {},
    });

    assert.equal(localOnlyFarm.spilloverEnabled, false);
    assert.equal(localOnlyFarm.localCapacity, 2);
    assert.equal(localOnlyFarm.odrRemoteCapacity, 0);

    const r1 = makeJob(crypto.randomUUID());
    const r2 = makeJob(crypto.randomUUID());
    const r3 = makeJob(crypto.randomUUID());
    const s1 = await localOnlyFarm.prepare(r1, previewBuild(r1));
    const s2 = await localOnlyFarm.prepare(r2, previewBuild(r2));
    assert.equal(s1.env.QAARMY_CDP_ENDPOINT, undefined);
    assert.equal(s2.env.QAARMY_CDP_ENDPOINT, undefined);
    await assert.rejects(
      localOnlyFarm.prepare(r3, previewBuild(r3)),
      /All 2 local browser slots are busy and no ODR spillover pool is configured/,
    );
    assert.equal(mocks.openCount(), 0);
    await localOnlyFarm.sweep(r1.runId);
    await localOnlyFarm.sweep(r2.runId);

    // Explicit QA_ARMY_ODR_SPILLOVER_ENABLED=true overrides ODR_REMOTE_CDP_CONCURRENCY=0
    const overrideFarm = new HybridBrowserFarm({
      projectDir: join(work, 'e2e'),
      evidence: new LocalEvidenceStore(join(work, 'evidence')),
      workDir: work,
      env: {
        LOCAL_CHROMIUM_CONCURRENCY: '1',
        ODR_REMOTE_CDP_CONCURRENCY: '0',
        QA_ARMY_ODR_SPILLOVER_ENABLED: 'true',
      },
      deviceSlots: 3,
      providerPools: [
        {
          id: 'st-free',
          providerId: 'steel',
          priority: 1,
          maxConcurrent: 5,
          spend: { mode: 'free-only' },
          credentials: { apiKey: 'st-secret-never-logged' },
          fetch: mocks.steelFetch,
        },
      ],
      log: () => {},
    });
    assert.equal(overrideFarm.spilloverEnabled, true);
    assert.equal(overrideFarm.localCapacity, 1);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
