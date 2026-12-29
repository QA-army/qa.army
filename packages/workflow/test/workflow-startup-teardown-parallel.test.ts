// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Browser, BrowserContext, Page } from '@qa-army/runner/midscene';
import type { DeviceFarm, FarmSession } from '../src/devices/farm.ts';
import { WEB_RECORDING_FILE } from '../src/devices/local-chromium/farm.ts';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import type { EngineContext, RunJob } from '../src/runs/engine.ts';
import {
  getWorkerCompileCacheDir,
  resetE2eCommandCachesForTest,
  resolveE2eBinPath,
  resolveE2eCommand,
} from '../src/runs/e2e/command.ts';
import { clearModelPreflightCache, modelPreflight } from '../src/runs/e2e/doctor.ts';
import { CONSOLE_NDJSON_FILE, NETWORK_NDJSON_FILE, VIDEO_FILE } from '../src/runs/e2e/evidence.ts';
import type { EvidenceItem, EvidenceMeta, EvidenceStore } from '../src/runs/evidence.ts';
import { MidsceneDeviceEngine, type MidsceneAgentLike } from '../src/runs/midscene/engine.ts';
import { STEPS_FILE } from '../src/runs/steps.ts';

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_WEB_DIR = resolve(THIS_DIR, '../e2e/web');

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makeJob(runId: string, overrides: Partial<RunJob> = {}): RunJob {
  return {
    runId,
    teamId: 'team-11111111-1111-1111-1111-111111111111',
    projectId: 'prj-22222222-2222-2222-2222-222222222222',
    testId: 'tst-33333333-3333-3333-3333-333333333333',
    testTitle: 'Parallel finalize check',
    steps: [{ type: 'screenshot', title: 'Capture home' }],
    platform: 'web',
    deviceModel: 'desktop',
    executionMode: 'fast',
    targetUrl: 'https://example.test/',
    viewport: { width: 1280, height: 720 },
    ...overrides,
  };
}

async function createFakeFfmpegScript(
  dir: string,
  sleepMs: number,
  outBytes = 'fake-mp4-bytes',
  stampFile?: string,
): Promise<string> {
  const scriptPath = join(dir, 'fake-ffmpeg.mjs');
  await writeFile(
    scriptPath,
    `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
${stampFile ? `writeFileSync(${JSON.stringify(stampFile)}, String(Date.now()), 'utf8');` : ''}
const out = process.argv[process.argv.length - 1];
setTimeout(() => {
  writeFileSync(out, Buffer.from(${JSON.stringify(outBytes)}));
  process.exit(0);
}, ${sleepMs});
`,
    'utf8',
  );
  await chmod(scriptPath, 0o755);
  return scriptPath;
}

// ---------------------------------------------------------------------------
// 1. LocalChromiumSessionManager parallel finalization
// ---------------------------------------------------------------------------

test('LocalChromiumSessionManager overlaps log uploads with browser close/release and overlaps WebM upload with ffmpeg', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qaarmy-sess-par-'));
  try {
    const ffmpegStampFile = join(root, 'ffmpeg-started.txt');
    const ffmpeg = await createFakeFfmpegScript(root, 120, 'fake-mp4-bytes', ffmpegStampFile);
    const files = new Map<string, { bytes: Buffer; mediaType: string }>();
    const timeline: Record<string, { start: number; end: number }> = {};
    let webmUploadEndEpochMs = 0;
    const t0 = performance.now();
    let emitLateConsole: ((msg: { type(): string; text(): string; location(): { url: string } }) => void) | undefined;
    let sessionRootSeen = '';

    const evidence: EvidenceStore = {
      async put(_teamId, _runId, name, bytes, meta?: EvidenceMeta): Promise<EvidenceItem> {
        const start = performance.now() - t0;
        const waitMs = name === WEB_RECORDING_FILE ? 260 : 80;
        await delay(waitMs);
        const end = performance.now() - t0;
        if (name === WEB_RECORDING_FILE) webmUploadEndEpochMs = Date.now();
        timeline[`put:${name}`] = { start, end };
        const buf = Buffer.from(bytes);
        const sha256 = createHash('sha256').update(buf).digest('hex');
        files.set(name, { bytes: buf, mediaType: meta?.mediaType ?? 'application/octet-stream' });
        return { name, mediaType: meta?.mediaType ?? 'application/octet-stream', sha256, byteSize: buf.byteLength, capturedAt: '' };
      },
      async get() {
        return null;
      },
      async list() {
        return [];
      },
      async clearLiveView() {
        const start = performance.now() - t0;
        await delay(40);
        timeline.clearLiveView = { start, end: performance.now() - t0 };
      },
    };

    const manager = new LocalChromiumSessionManager({
      workDir: root,
      evidence,
      ffmpeg,
      workerId: 'par-worker',
      acquireBrowser: async (sessionRoot) => {
        sessionRootSeen = sessionRoot;
        const videoDir = join(sessionRoot, 'video');
        await mkdir(videoDir, { recursive: true });
        await writeFile(join(videoDir, 'session.webm'), Buffer.from('fake-webm-payload'));
        return {
          id: 'lease_par_1',
          handle: () => ({ cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/par1' }),
          release: async () => {
            const start = performance.now() - t0;
            // Simulate a late console event arriving after #saveLogs already snapshotted consoleLines.
            emitLateConsole?.({ type: () => 'info', text: () => 'late-during-release', location: () => ({ url: 'https://example.test/' }) });
            await delay(80);
            timeline.release = { start, end: performance.now() - t0 };
            return { closure: { status: 'verified' } };
          },
        } as never;
      },
      launcher: {
        connectOverCDP: async () =>
          ({
            contexts: () => [
              {
                pages: () => [
                  {
                    isClosed: () => false,
                    url: () => 'https://example.test/',
                    on: (event: string, fn: (arg: never) => void) => {
                      if (event === 'console') emitLateConsole = fn as typeof emitLateConsole;
                    },
                  },
                ],
                on: () => {},
              },
            ],
            close: async () => {
              const start = performance.now() - t0;
              await delay(40);
              timeline.cdpClose = { start, end: performance.now() - t0 };
            },
          }) as never,
      },
      startLiveFramePublisher: async () => ({ stop: async () => {} }),
    });

    const handle = await manager.openSession({ job: makeJob('run-sess-par-1') });
    emitLateConsole?.({ type: () => 'log', text: () => 'before-finalize', location: () => ({ url: 'https://example.test/' }) });

    const finalized = await manager.finalizeSession(handle, { status: 'ok' });

    assert.equal(finalized.closureVerified, true);
    assert.equal(finalized.consoleKey, CONSOLE_NDJSON_FILE);
    assert.equal(finalized.networkKey, NETWORK_NDJSON_FILE);
    assert.equal(finalized.webmKey, WEB_RECORDING_FILE);
    assert.equal(finalized.videoKey, VIDEO_FILE);
    // Count matches the snapshot taken when #saveLogs started (1 line), not the late line fired during release().
    assert.equal(finalized.logs?.console, 1);
    const consoleText = files.get(CONSOLE_NDJSON_FILE)!.bytes.toString('utf8').trim();
    assert.equal(consoleText.split('\n').length, 1);
    assert.match(consoleText, /before-finalize/);

    // Verify overlap: cdpClose + release started before console.ndjson upload finished.
    assert.ok(
      timeline.cdpClose!.start < timeline[`put:${CONSOLE_NDJSON_FILE}`]!.end,
      `expected cdpClose (${timeline.cdpClose!.start.toFixed(1)}ms) to overlap console.ndjson upload end (${timeline[`put:${CONSOLE_NDJSON_FILE}`]!.end.toFixed(1)}ms)`,
    );
    // Verify overlap: ffmpeg started BEFORE the 260ms recording.webm upload finished.
    const ffmpegStartEpochMs = Number((await readFile(ffmpegStampFile, 'utf8')).trim());
    assert.ok(
      ffmpegStartEpochMs < webmUploadEndEpochMs,
      `expected ffmpeg (${ffmpegStartEpochMs}) to launch while recording.webm upload was still in flight (ended ${webmUploadEndEpochMs})`,
    );

    // Session root must be removed by finally.
    await assert.rejects(() => stat(sessionRootSeen));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('LocalChromiumSessionManager keeps WebM upload failures non-fatal while propagating MP4 upload errors after settling sibling promises', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qaarmy-sess-err-'));
  try {
    const ffmpeg = await createFakeFfmpegScript(root, 40);

    // Case A: WebM upload fails -> non-fatal, video.mp4 still returned.
    const filesA = new Set<string>();
    const managerA = new LocalChromiumSessionManager({
      workDir: join(root, 'a'),
      ffmpeg,
      workerId: 'err-a',
      evidence: {
        async put(_t, _r, name, bytes, meta) {
          if (name === WEB_RECORDING_FILE) throw new Error('webm storage transient 500');
          filesA.add(name);
          return { name, mediaType: meta?.mediaType ?? '', sha256: 'a'.repeat(64), byteSize: bytes.byteLength, capturedAt: '' };
        },
        async get() { return null; },
        async list() { return []; },
      },
      acquireBrowser: async (sessionRoot) => {
        await mkdir(join(sessionRoot, 'video'), { recursive: true });
        await writeFile(join(sessionRoot, 'video', 'rec.webm'), Buffer.from('webm'));
        return {
          id: 'lease_err_a',
          handle: () => ({ cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/erra' }),
          release: async () => ({ closure: { status: 'verified' } }),
        } as never;
      },
      launcher: {
        connectOverCDP: async () => ({ contexts: () => [{ pages: () => [{ isClosed: () => false, url: () => 'https://example.test/', on: () => {} }], on: () => {} }], close: async () => {} }) as never,
      },
      startLiveFramePublisher: async () => ({ stop: async () => {} }),
    });
    const handleA = await managerA.openSession({ job: makeJob('run-sess-err-a') });
    const finalizedA = await managerA.finalizeSession(handleA, { status: 'ok' });
    assert.equal(finalizedA.webmKey, undefined);
    assert.equal(finalizedA.videoKey, VIDEO_FILE);
    assert.ok(filesA.has(VIDEO_FILE));

    // Case B: MP4 upload rejects -> sibling slow WebM upload & log uploads settle cleanly before error propagates.
    let webmSettled = false;
    let logsSettled = false;
    let clearLiveCalled = false;
    let rootB = '';
    const managerB = new LocalChromiumSessionManager({
      workDir: join(root, 'b'),
      ffmpeg,
      workerId: 'err-b',
      evidence: {
        async put(_t, _r, name, bytes, meta) {
          if (name === VIDEO_FILE) {
            throw new Error('mp4 put exploded');
          }
          if (name === WEB_RECORDING_FILE) {
            await delay(90);
            webmSettled = true;
          }
          if (name === NETWORK_NDJSON_FILE) {
            await delay(100);
            logsSettled = true;
          }
          return { name, mediaType: meta?.mediaType ?? '', sha256: 'b'.repeat(64), byteSize: bytes.byteLength, capturedAt: '' };
        },
        async get() { return null; },
        async list() { return []; },
        async clearLiveView() {
          clearLiveCalled = true;
        },
      },
      acquireBrowser: async (sessionRoot) => {
        rootB = sessionRoot;
        await mkdir(join(sessionRoot, 'video'), { recursive: true });
        await writeFile(join(sessionRoot, 'video', 'rec.webm'), Buffer.from('webm'));
        return {
          id: 'lease_err_b',
          handle: () => ({ cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/errb' }),
          release: async () => ({ closure: { status: 'verified' } }),
        } as never;
      },
      launcher: {
        connectOverCDP: async () => ({ contexts: () => [{ pages: () => [{ isClosed: () => false, url: () => 'https://example.test/', on: () => {} }], on: () => {} }], close: async () => {} }) as never,
      },
      startLiveFramePublisher: async () => ({ stop: async () => {} }),
    });
    const handleB = await managerB.openSession({ job: makeJob('run-sess-err-b') });
    await assert.rejects(() => managerB.finalizeSession(handleB, { status: 'ok' }), /mp4 put exploded/);
    assert.equal(webmSettled, true, 'WebM upload must settle before MP4 error propagates');
    assert.equal(logsSettled, true, 'Log uploads must settle before MP4 error propagates');
    assert.equal(clearLiveCalled, true, 'clearLiveView must run in finally');
    await assert.rejects(() => stat(rootB), 'sessionRoot must be removed in finally');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. Direct local `e2e` binary resolution + worker-private NODE_COMPILE_CACHE
// ---------------------------------------------------------------------------

test('resolveE2eCommand resolves direct e2e bin + private 0o700 NODE_COMPILE_CACHE and preserves fallbacks', async () => {
  resetE2eCommandCachesForTest();
  const emptyDir = await mkdtemp(join(tmpdir(), 'qaarmy-no-e2e-'));
  try {
    // 1. Direct resolution inside repo finds node_modules/e2e/dist/cli/bin.js and launches process.execPath.
    const binPath = resolveE2eBinPath(WORKFLOW_WEB_DIR);
    assert.ok(binPath && binPath.endsWith('bin.js'), `expected local e2e bin.js, got ${binPath}`);

    const direct = resolveE2eCommand(WORKFLOW_WEB_DIR, ['--version'], { FOO: 'bar' });
    assert.equal(direct.cmd, process.execPath);
    assert.deepEqual(direct.args, [binPath, '--version']);
    assert.equal(direct.env.FOO, 'bar');
    assert.ok(direct.env.NODE_COMPILE_CACHE, 'should attach worker-private NODE_COMPILE_CACHE');
    const cacheStat = await stat(direct.env.NODE_COMPILE_CACHE!);
    assert.equal(cacheStat.isDirectory(), true);
    if (process.platform !== 'win32') {
      assert.equal(cacheStat.mode & 0o777, 0o700, 'NODE_COMPILE_CACHE dir must be private (0o700)');
    }
    assert.equal(getWorkerCompileCacheDir(), direct.env.NODE_COMPILE_CACHE);

    // Executing the resolved binary directly works end-to-end.
    const { stdout } = await execFileAsync(direct.cmd, direct.args, { env: direct.env, timeout: 15_000 });
    assert.match(stdout.trim(), /^\d+\.\d+\.\d+/);

    // 2. Caller-provided NODE_COMPILE_CACHE is never overwritten.
    const customCache = resolveE2eCommand(WORKFLOW_WEB_DIR, ['--version'], { NODE_COMPILE_CACHE: '/custom/cache/path' });
    assert.equal(customCache.env.NODE_COMPILE_CACHE, '/custom/cache/path');

    // 3. NODE_DISABLE_COMPILE_CACHE=1 skips setting NODE_COMPILE_CACHE.
    const disabledCache = resolveE2eCommand(WORKFLOW_WEB_DIR, ['--version'], { NODE_DISABLE_COMPILE_CACHE: '1' });
    assert.equal(disabledCache.env.NODE_COMPILE_CACHE, undefined);

    // 4. customSpawner=true preserves exact `npx e2e ...` and untouched env for unit test spies.
    const rawEnv = { CUSTOM_ONLY: '1' };
    const spied = resolveE2eCommand(WORKFLOW_WEB_DIR, ['run', 'test.e2e.ts'], rawEnv, { customSpawner: true });
    assert.equal(spied.cmd, 'npx');
    assert.deepEqual(spied.args, ['e2e', 'run', 'test.e2e.ts']);
    assert.strictEqual(spied.env, rawEnv);

    // 5. Missing e2e package under projectDir falls back cleanly to `npx e2e ...`.
    const fallback = resolveE2eCommand(emptyDir, ['doctor', '--check-model', '--json'], {});
    assert.equal(fallback.cmd, 'npx');
    assert.deepEqual(fallback.args, ['e2e', 'doctor', '--check-model', '--json']);
    assert.ok(fallback.env.NODE_COMPILE_CACHE);

    // 6. modelPreflight with injected exec spy still invokes `'npx'` with `['e2e', 'doctor', ...]`.
    clearModelPreflightCache();
    let seenCmd = '';
    let seenArgs: string[] = [];
    const preflightRes = await modelPreflight({
      mobileDir: WORKFLOW_WEB_DIR,
      env: {},
      signal: new AbortController().signal,
      timeoutMs: 5_000,
      exec: async (cmd, args) => {
        seenCmd = cmd;
        seenArgs = args;
        return { exit: 0, stdout: JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'pass' }] }) };
      },
    });
    assert.equal(preflightRes.outcome, 'ok');
    assert.equal(seenCmd, 'npx');
    assert.deepEqual(seenArgs, ['e2e', 'doctor', '--check-model', '--json']);
  } finally {
    await rm(emptyDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. MidsceneDeviceEngine parallel teardown & zero redundant evidence.list()
// ---------------------------------------------------------------------------

function makeFakeMidsceneDeps(root: string, opts: {
  ffmpeg: string;
  evidence: EvidenceStore;
  onSweep?: () => void;
}) {
  const farm: DeviceFarm = {
    name: 'local-chromium',
    async preflight() {},
    async prepare() {
      const session: FarmSession = {
        target: 'web-chromium',
        appRef: 'https://example.test/',
        device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'browser' },
        env: {},
      };
      return session;
    },
    scrubEnv: (e) => e,
    async sweep() {
      opts.onSweep?.();
    },
  };

  let videoDirSeen = '';
  const launcher = {
    async launch() {
      return {
        async newContext(ctxOpts?: { recordVideo?: { dir: string } }) {
          videoDirSeen = ctxOpts?.recordVideo?.dir ?? '';
          return {
            async newPage() {
              return {
                url: () => 'https://example.test/',
                goto: async () => {},
                waitForLoadState: async () => {},
                screenshot: async () => Buffer.from('png-shot'),
                on: () => {},
              } as unknown as Page;
            },
            pages: () => [],
            on: () => {},
            async close() {
              if (videoDirSeen) {
                await mkdir(videoDirSeen, { recursive: true });
                await writeFile(join(videoDirSeen, 'rec.webm'), Buffer.from('fake-webm-bytes'));
              }
            },
          } as unknown as BrowserContext;
        },
        async close() {},
      } as unknown as Browser;
    },
    async connectOverCDP() {
      throw new Error('unexpected CDP connect');
    },
  };

  const createAgent = (): MidsceneAgentLike => ({
    async aiAct() {},
    async aiAssert() {},
    async destroy() {},
  });

  return new MidsceneDeviceEngine({
    farm,
    evidence: opts.evidence,
    workDir: root,
    env: { MIDSCENE_MODEL_API_KEY: 'test-key', MIDSCENE_MODEL_NAME: 'test-model' },
    ffmpeg: opts.ffmpeg,
    needsUser: false,
    launcher,
    createAgent,
  });
}

test('MidsceneDeviceEngine overlaps ffmpeg replay with debugger logs + steps.json and skips evidence.list() when put() returns sha256', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qaarmy-mid-par-'));
  try {
    const ffmpeg = await createFakeFfmpegScript(root, 140);
    const t0 = performance.now();
    const timeline: Record<string, { start: number; end: number }> = {};
    let listCalls = 0;
    const putCounts = new Map<string, number>();
    const recordedPatches: unknown[] = [];

    const evidence: EvidenceStore = {
      async put(_t, _r, name, bytes, meta) {
        putCounts.set(name, (putCounts.get(name) ?? 0) + 1);
        const start = performance.now() - t0;
        await delay(70);
        const end = performance.now() - t0;
        timeline[name] = { start, end };
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        return { name, mediaType: meta?.mediaType ?? '', sha256, byteSize: bytes.byteLength, capturedAt: '' };
      },
      async get() { return null; },
      async list() {
        listCalls += 1;
        return [];
      },
    };

    const engine = makeFakeMidsceneDeps(root, { ffmpeg, evidence });
    const context: EngineContext = {
      signal: new AbortController().signal,
      attempt: 1,
      onStepResult: async () => {},
      record: async (patch) => {
        recordedPatches.push(patch);
      },
    };

    const result = await engine.execute(makeJob('run-mid-par-1'), context);
    assert.equal(result.output.result, 'PASS');
    assert.equal(listCalls, 0, 'evidence.list() must not be called when evidence.put() returns sha256');
    assert.equal(putCounts.get(CONSOLE_NDJSON_FILE), 1, 'console.ndjson uploaded once');
    assert.equal(putCounts.get(NETWORK_NDJSON_FILE), 1, 'network.ndjson uploaded once');
    assert.equal(putCounts.get(STEPS_FILE), 1, 'steps.json uploaded once');
    assert.equal(putCounts.get(VIDEO_FILE), 1, 'video.mp4 uploaded once');

    const expectedSha = createHash('sha256').update('fake-mp4-bytes').digest('hex');
    const recordingPatch = recordedPatches.find(
      (p) => typeof p === 'object' && p !== null && 'externalRef' in p,
    ) as { externalRef?: { recording?: { attempt: number; sha256: string } } } | undefined;
    assert.deepEqual(recordingPatch?.externalRef?.recording, { attempt: 1, sha256: expectedSha });

    // Verify overlap: console.ndjson, network.ndjson, and steps.json finished BEFORE video.mp4 upload started
    // (they ran concurrently during the 140ms ffmpeg transcode instead of waiting for video.mp4 to finish).
    assert.ok(
      timeline[STEPS_FILE]!.end < timeline[VIDEO_FILE]!.start + 20,
      `expected steps.json (${timeline[STEPS_FILE]!.end.toFixed(1)}ms) to overlap ffmpeg before video.mp4 (${timeline[VIDEO_FILE]!.start.toFixed(1)}ms)`,
    );
    assert.ok(
      Math.abs(timeline[CONSOLE_NDJSON_FILE]!.start - timeline[NETWORK_NDJSON_FILE]!.start) < 40,
      'console.ndjson and network.ndjson must upload in parallel',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('MidsceneDeviceEngine falls back to evidence.list() if put() omits sha256 and settles all teardown branches on error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qaarmy-mid-fb-'));
  try {
    const ffmpeg = await createFakeFfmpegScript(root, 40);

    // Case A: mock put() omits sha256 -> falls back to evidence.list() once.
    let listCalls = 0;
    const recordedPatches: unknown[] = [];
    const fallbackSha = 'f'.repeat(64);
    const evidenceFallback: EvidenceStore = {
      async put(_t, _r, name, bytes, meta) {
        return { name, mediaType: meta?.mediaType ?? '', sha256: '', byteSize: bytes.byteLength, capturedAt: '' };
      },
      async get() { return null; },
      async list() {
        listCalls += 1;
        return [{ name: VIDEO_FILE, mediaType: 'video/mp4', sha256: fallbackSha, byteSize: 14, capturedAt: '' }];
      },
    };
    const engineA = makeFakeMidsceneDeps(root, { ffmpeg, evidence: evidenceFallback });
    await engineA.execute(makeJob('run-mid-fb-a'), {
      signal: new AbortController().signal,
      attempt: 2,
      onStepResult: async () => {},
      record: async (patch) => {
        recordedPatches.push(patch);
      },
    });
    assert.equal(listCalls, 1, 'should fall back to evidence.list() once when put() omits sha256');
    const recordingPatch = recordedPatches.find(
      (p) => typeof p === 'object' && p !== null && 'externalRef' in p,
    ) as { externalRef?: { recording?: { attempt: number; sha256: string } } } | undefined;
    assert.deepEqual(recordingPatch?.externalRef?.recording, { attempt: 2, sha256: fallbackSha });

    // Case B: steps.json upload rejects -> video.mp4 & debugger logs still settle cleanly before rethrow, and sweep runs.
    let videoSettled = false;
    let logsSettled = false;
    let swept = false;
    const evidenceError: EvidenceStore = {
      async put(_t, _r, name, bytes, meta) {
        if (name === STEPS_FILE) {
          throw new Error('steps upload failed');
        }
        if (name === VIDEO_FILE) {
          await delay(60);
          videoSettled = true;
        }
        if (name === NETWORK_NDJSON_FILE) {
          await delay(80);
          logsSettled = true;
        }
        return { name, mediaType: meta?.mediaType ?? '', sha256: 'e'.repeat(64), byteSize: bytes.byteLength, capturedAt: '' };
      },
      async get() { return null; },
      async list() { return []; },
    };
    const engineB = makeFakeMidsceneDeps(root, { ffmpeg, evidence: evidenceError, onSweep: () => { swept = true; } });
    await assert.rejects(
      () =>
        engineB.execute(makeJob('run-mid-fb-b'), {
          signal: new AbortController().signal,
          attempt: 1,
          onStepResult: async () => {},
        }),
      /steps upload failed/,
    );
    assert.equal(videoSettled, true, 'video replay must settle before steps.json error propagates');
    assert.equal(logsSettled, true, 'debugger log upload must settle before error propagates');
    assert.equal(swept, true, 'farm.sweep must run in finally');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
