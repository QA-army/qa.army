import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { HybridBrowserFarm, resolveLocalBrowserSlots } from '../src/devices/hybrid-browser/farm.ts';
import { previewBuild } from '../src/devices/local-chromium/farm.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { screenshotReplayFilter } from '../src/runs/web-viewport.ts';
import { LocalEvidenceStore, MemoryEvidenceStore } from '../src/runs/evidence.ts';
import { liveViewReport, startDirLiveFrameForwarder, startPageLiveFramePublisher } from '../src/runs/live-frame.ts';
import { attachLiveFrameCapture } from '../e2e/web/lib/live-frame-capture.ts';

function pngAt(width: number, height: number, fill = 0): Buffer {
  const chunk = (kind: string, data: Buffer) => {
    const typeAndData = Buffer.concat([Buffer.from(kind), data]);
    let crc = 0xffffffff;
    for (const byte of typeAndData) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const size = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, typeAndData, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width + 1) * height, fill))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeJob(runId: string, viewport: { width: number; height: number } = { width: 1440, height: 900 }): RunJob {
  return {
    runId,
    teamId: 'wsp_11111111111111111111111111111111',
    projectId: 'prj_22222222222222222222222222222222',
    testId: 'tst_33333333333333333333333333333333',
    testTitle: 'Live view check',
    steps: [],
    platform: 'web',
    deviceModel: 'desktop',
    executionMode: 'fast',
    targetUrl: 'https://example.test/',
    viewport,
  };
}

test('HybridBrowserFarm propagates liveView metadata for local and ODR cloud browsers without logging URLs', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-live-farm-'));
  try {
    const logs: string[] = [];
    let nextLease = 0;
    const providers = ['hyperbrowser', 'kernel', 'steel', 'browserbase'] as const;
    const farm = new HybridBrowserFarm({
      projectDir: workDir,
      workDir,
      evidence: new MemoryEvidenceStore(),
      localSlots: 1,
      providerPools: [{ id: 'pool-1', providerId: 'hyperbrowser', credentials: { apiKey: 'test-key' } }],
      log: (line) => logs.push(line),
      createOdrPool: async () => ({
        name: 'mock-odr',
        acquireSlot: async () => {
          const provider = providers[nextLease % providers.length]!;
          nextLease += 1;
          return {
            lease: { id: `lease_${nextLease}`, cdpEndpoint: `wss://cdp.example.test/${nextLease}` },
            targetName: 'web-chromium',
            provider,
            poolId: `${provider}-pool`,
            liveViewUrl: `https://live.${provider}.example/view?token=secret-${nextLease}`,
          };
        },
        releaseSlot: async () => null,
        sweepRun: async () => null,
        stats: () => ({ totalActive: nextLease, maxTotalConcurrent: 10, pools: [] }),
      }) as never,
    });

    const localJob = makeJob('run_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { width: 1440, height: 900 });
    const localSession = await farm.prepare(localJob, previewBuild(localJob));
    assert.deepEqual(localSession.liveView, {
      provider: 'local-chromium',
      viewport: { width: 1440, height: 900 },
    });
    assert.equal(localSession.env.QAARMY_VIEWPORT, '1440x900');

    for (const provider of providers) {
      const odrJob = makeJob(`run_${provider.slice(0, 2).padEnd(32, 'b')}`, { width: 1440, height: 900 });
      const session = await farm.prepare(odrJob, previewBuild(odrJob));
      assert.equal(session.liveView?.provider, provider);
      assert.deepEqual(session.liveView?.viewport, { width: 1440, height: 900 });
      assert.equal(session.env.QAARMY_VIEWPORT, '1440x900');
      assert.ok(session.liveView?.url?.includes(`https://live.${provider}.example/`));
      assert.ok(session.liveView?.sessionId);
      await farm.sweep(odrJob.runId);
    }
    await farm.sweep(localJob.runId);

    const phoneJob = makeJob('run_cccccccccccccccccccccccccccccccc', { width: 390, height: 844 });
    const phoneSession = await farm.prepare(phoneJob, previewBuild(phoneJob));
    assert.deepEqual(phoneSession.liveView?.viewport, { width: 390, height: 844 });
    assert.equal(phoneSession.env.QAARMY_VIEWPORT, '390x844');
    await farm.sweep(phoneJob.runId);

    for (const line of logs) {
      assert.equal(line.includes('secret-'), false, 'must never log liveViewUrl bearer tokens');
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('attachLiveFrameCapture captures CDP screencast PNGs, supports screenshot fallback, and honors QAARMY_LIVE_VIEW=off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-live-capture-'));
  try {
    const png1 = pngAt(1280, 720, 1);
    const listeners = new Map<string, (payload: { data?: string; sessionId?: number }) => void>();
    const sent: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const cdpContext = {
      async newCDPSession() {
        return {
          on(event: string, listener: (payload: { data?: string; sessionId?: number }) => void) {
            listeners.set(event, listener);
          },
          async send(method: string, params?: Record<string, unknown>) {
            sent.push({ method, params });
          },
          async detach() {},
        };
      },
    };
    const offHandle = await attachLiveFrameCapture(cdpContext as never, {} as never, {
      outputDir: dir,
      env: { QAARMY_LIVE_VIEW: 'off' },
    });
    await offHandle.stop();
    assert.equal(sent.length, 0);

    const handle = await attachLiveFrameCapture(cdpContext as never, {} as never, {
      outputDir: dir,
      minIntervalMs: 0,
      fallbackDelayMs: 5_000,
      env: { QAARMY_VIEWPORT: '1440x900' },
    });
    assert.equal(sent[0]?.method, 'Page.startScreencast');
    assert.equal(sent[0]?.params?.maxWidth, 1440);
    assert.equal(sent[0]?.params?.maxHeight, 900);
    const phoneSent: Array<{ method: string; params?: Record<string, unknown> }> = [];
    await attachLiveFrameCapture({
      async newCDPSession() {
        return {
          on() {},
          async send(method: string, params?: Record<string, unknown>) {
            phoneSent.push({ method, params });
          },
          async detach() {},
        };
      },
    } as never, {} as never, {
      outputDir: join(dir, 'phone'),
      fallbackDelayMs: 5_000,
      env: { QAARMY_VIEWPORT: '390x844' },
    });
    assert.equal(phoneSent[0]?.params?.maxWidth, 390);
    assert.equal(phoneSent[0]?.params?.maxHeight, 844);
    listeners.get('Page.screencastFrame')?.({ sessionId: 42, data: png1.toString('base64') });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(sent.some((m) => m.method === 'Page.screencastFrameAck' && m.params?.sessionId === 42));
    const meta = JSON.parse(readFileSync(join(dir, 'live-frame.meta.json'), 'utf8')) as {
      sequence: number;
      width: number;
      height: number;
      sha256: string;
    };
    assert.equal(meta.sequence, 1);
    assert.equal(meta.width, 1280);
    assert.equal(meta.height, 720);
    assert.equal(meta.sha256, createHash('sha256').update(png1).digest('hex'));
    await handle.stop();

    const fallbackDir = join(dir, 'fallback');
    const png2 = pngAt(800, 600, 2);
    const fallbackHandle = await attachLiveFrameCapture(
      { newCDPSession: async () => { throw new Error('CDP screencast unsupported'); } } as never,
      { screenshot: async () => png2 } as never,
      { outputDir: fallbackDir, fallbackIntervalMs: 50 },
    );
    await new Promise((r) => setTimeout(r, 40));
    await fallbackHandle.stop();
    const fallbackMeta = JSON.parse(readFileSync(join(fallbackDir, 'live-frame.meta.json'), 'utf8')) as {
      sequence: number;
      width: number;
      height: number;
    };
    assert.equal(fallbackMeta.sequence, 1);
    assert.equal(fallbackMeta.width, 800);
    assert.equal(fallbackMeta.height, 600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('screenshot replay filter uses the RunJob viewport', () => {
  assert.equal(
    screenshotReplayFilter({ width: 1440, height: 900 }),
    'scale=1440:900:force_original_aspect_ratio=decrease,pad=1440:900:(ow-iw)/2:(oh-ih)/2:color=black,fps=2,format=yuv420p',
  );
  assert.equal(
    screenshotReplayFilter({ width: 390, height: 844 }),
    'scale=390:844:force_original_aspect_ratio=decrease,pad=390:844:(ow-iw)/2:(oh-ih)/2:color=black,fps=2,format=yuv420p',
  );
});

test('MemoryEvidenceStore and LocalEvidenceStore isolate live frames/capabilities from finalized list()', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-live-store-'));
  try {
    const png = pngAt(640, 480, 3);
    const sha256 = createHash('sha256').update(png).digest('hex');
    for (const store of [new MemoryEvidenceStore(), new LocalEvidenceStore(dir)]) {
      await store.put('team1', 'run1', 'step-1-1.png', png, { mediaType: 'image/png' });
      await store.putLiveFrame?.('team1', 'run1', {
        attempt: 1,
        sequence: 1,
        offsetMs: 120,
        width: 640,
        height: 480,
        mediaType: 'image/png',
        sha256,
        bytes: png,
        capturedAt: new Date().toISOString(),
      });
      await store.putLiveCapability?.('team1', 'run1', {
        attempt: 1,
        provider: 'kernel',
        sessionId: 'sess_1',
        url: 'https://live.onkernel.com/view/sess_1',
        viewport: { width: 1280, height: 720 },
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const listed = await store.list('team1', 'run1');
      assert.deepEqual(listed.map((i) => i.name), ['step-1-1.png']);
      const loaded = await store.getLiveFrame?.('team1', 'run1');
      assert.equal(loaded?.sequence, 1);
      assert.equal(loaded?.sha256, sha256);
      await store.clearLiveView?.('team1', 'run1');
      assert.equal(await store.getLiveFrame?.('team1', 'run1'), null);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startDirLiveFrameForwarder and startPageLiveFramePublisher forward PNGs and stop cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-live-forward-'));
  try {
    const evidence = new MemoryEvidenceStore();
    const png = pngAt(1280, 720, 4);
    const sha256 = createHash('sha256').update(png).digest('hex');
    writeFileSync(join(dir, 'live-frame.png'), png);
    writeFileSync(
      join(dir, 'live-frame.meta.json'),
      JSON.stringify({
        sequence: 1,
        offsetMs: 100,
        width: 1280,
        height: 720,
        mediaType: 'image/png',
        sha256,
        capturedAt: new Date().toISOString(),
      }),
    );

    const forwarder = startDirLiveFrameForwarder({
      outDir: dir,
      evidence,
      teamId: 'team1',
      runId: 'run1',
      attempt: 1,
      pollMs: 25,
    });
    await new Promise((r) => setTimeout(r, 70));
    await forwarder.stop();
    const forwarded = await evidence.getLiveFrame('team1', 'run1');
    assert.equal(forwarded?.sequence, 1);
    assert.equal(forwarded?.sha256, sha256);

    const pngMid = pngAt(1440, 900, 5);
    const midPublisher = await startPageLiveFramePublisher({
      context: { newCDPSession: async () => { throw new Error('fallback'); } },
      page: { screenshot: async () => pngMid },
      evidence,
      teamId: 'team1',
      runId: 'run2',
      attempt: 2,
      fallbackIntervalMs: 50,
    });
    await new Promise((r) => setTimeout(r, 60));
    await midPublisher.stop();
    const midFrame = await evidence.getLiveFrame('team1', 'run2');
    assert.equal(midFrame?.attempt, 2);
    assert.equal(midFrame?.width, 1440);
    assert.equal(midFrame?.height, 900);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a browser restarted inside an attempt keeps Live View moving', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-live-restart-'));
  try {
    const evidence = new MemoryEvidenceStore();
    const write = (sequence: number, fill: number, capturedAt: string) => {
      const png = pngAt(64, 36, fill);
      const sha256 = createHash('sha256').update(png).digest('hex');
      writeFileSync(join(dir, 'live-frame.png'), png);
      writeFileSync(join(dir, 'live-frame.meta.json'), JSON.stringify({ sequence, offsetMs: 100, width: 64, height: 36, mediaType: 'image/png', sha256, capturedAt }));
      return sha256;
    };
    write(40, 1, '2026-12-26T10:00:00.000Z');
    const lines: string[] = [];
    const forwarder = startDirLiveFrameForwarder({ outDir: dir, evidence, teamId: 'team1', runId: 'run1', attempt: 1, pollMs: 10, log: (line) => lines.push(line) });
    await new Promise((r) => setTimeout(r, 50));
    const restarted = write(1, 2, '2026-12-26T10:00:20.000Z');
    await new Promise((r) => setTimeout(r, 50));
    await forwarder.stop();
    const frame = await evidence.getLiveFrame('team1', 'run1');
    assert.equal(frame?.sha256, restarted);
    assert.equal(frame?.sequence, 41);
    assert.match(lines[0] ?? '', /live view: published=2 refused=0 failed=0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an attempt nobody could watch says so once, without the storage error text', async () => {
  const lines: string[] = [];
  let clock = 0;
  const report = (expectFrames = true) => liveViewReport({ runId: 'run1', attempt: 1, expectFrames, log: (line) => lines.push(line), now: () => clock });
  const silent = report();
  clock = 20_000;
  silent.finish();
  silent.finish();
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /LIVE_VIEW_NO_FRAMES/);

  const phone = report(false);
  clock = 60_000;
  phone.finish();
  const short = report();
  short.finish();
  assert.equal(lines.length, 1);

  const failing = report();
  failing.published(true);
  for (let i = 0; i < 3; i += 1) failing.failed(new Error('secret-bucket/key'));
  failing.finish();
  assert.match(lines[1]!, /LIVE_VIEW_FRAMES_FAILED.*last_error=Error/);
  assert.doesNotMatch(lines[1]!, /secret-bucket/);

  const blip = report();
  blip.failed(new Error('timeout'));
  blip.finish();
  assert.doesNotMatch(lines[2]!, /LIVE_VIEW_/);

  const refused = report();
  refused.published(false);
  clock += 20_000;
  refused.finish();
  assert.match(lines[3]!, /LIVE_VIEW_NO_FRAMES: published=0 refused=1/);
});

test('resolveLocalBrowserSlots caps QA_ARMY_LOCAL_BROWSER_SLOTS at 50 just like LOCAL_CHROMIUM_CONCURRENCY', () => {
  assert.equal(resolveLocalBrowserSlots({}, { QA_ARMY_LOCAL_BROWSER_SLOTS: '0' }, true), 0);
  assert.equal(resolveLocalBrowserSlots({}, { QA_ARMY_LOCAL_BROWSER_SLOTS: '12' }, true), 12);
  assert.equal(resolveLocalBrowserSlots({}, { QA_ARMY_LOCAL_BROWSER_SLOTS: '50' }, true), 50);
  assert.equal(resolveLocalBrowserSlots({}, { QA_ARMY_LOCAL_BROWSER_SLOTS: '51' }, true), 50);
  assert.equal(resolveLocalBrowserSlots({}, { QA_ARMY_LOCAL_BROWSER_SLOTS: '500' }, true), 50);
  assert.equal(resolveLocalBrowserSlots({}, { LOCAL_CHROMIUM_CONCURRENCY: '75', QA_ARMY_LOCAL_BROWSER_SLOTS: '4' }, true), 50);
  assert.equal(resolveLocalBrowserSlots({}, { LOCAL_CHROMIUM_CONCURRENCY: '4', QA_ARMY_LOCAL_BROWSER_SLOTS: '99' }, true), 4);
});
