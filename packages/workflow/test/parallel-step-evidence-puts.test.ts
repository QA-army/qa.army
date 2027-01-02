// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { Browser, BrowserContext, Page } from '@qa-army/runner/midscene';
import type { RunJob } from '../src/runs/engine.ts';
import { E2eStepRunner } from '../src/runs/e2e/step-runner.ts';
import { MemoryEvidenceStore, type EvidenceMeta, type EvidenceStore } from '../src/runs/evidence.ts';
import { MidsceneDeviceEngine, MidsceneStepRunner, type MidsceneAgentLike } from '../src/runs/midscene/engine.ts';
import { STEPS_FILE } from '../src/runs/steps.ts';

const execFileAsync = promisify(execFile);
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeJob(overrides: Partial<RunJob> = {}): RunJob {
  return {
    runId: 'run-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    teamId: 'team-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    projectId: 'prj-cccccccc-cccc-cccc-cccc-cccccccccccc',
    testId: 'tst-dddddddd-dddd-dddd-dddd-dddddddddddd',
    testTitle: 'Parallel evidence puts',
    steps: [
      { type: 'act', title: 'Click Go' },
      { type: 'assert', title: 'Heading visible' },
    ],
    platform: 'web',
    deviceModel: 'desktop',
    executionMode: 'fast',
    targetUrl: 'https://example.test/',
    viewport: { width: 1280, height: 720 },
    capturePolicy: 'ENTIRE_ATTEMPT_NO_VIDEO',
    ...overrides,
  };
}

function stubFarm() {
  return {
    name: 'stub-farm',
    async preflight() {},
    async prepare(job: RunJob) {
      return {
        target: 'web' as const,
        env: {},
        device: { provider: 'local', name: 'Chromium', os: 'Linux', kind: 'simulator' as const },
        appRef: job.targetUrl ?? 'https://example.test/',
      };
    },
    async collect() {},
    async sweep() {},
    scrubEnv(env: NodeJS.ProcessEnv) {
      return env;
    },
  };
}

function stubLauncher() {
  const page = {
    url: () => 'https://example.test/',
    goto: async () => {},
    waitForLoadState: async () => {},
    screenshot: async () => PNG,
  };
  const context = {
    newPage: async () => page,
    pages: () => [page],
    on() {},
    close: async () => {},
  };
  const browser = {
    newContext: async () => context,
    contexts: () => [context],
    close: async () => {},
  };
  return {
    launch: async () => browser,
    connectOverCDP: async () => browser,
  };
}

class TrackingEvidenceStore implements EvidenceStore {
  readonly inner = new MemoryEvidenceStore();
  readonly puts: Array<{ name: string; startedAt: number; finishedAt: number }> = [];
  readonly #putDelayMs: number;
  readonly #failNames: ReadonlySet<string>;
  #inFlight = 0;
  maxInFlight = 0;

  constructor(opts: { putDelayMs?: number; failNames?: readonly string[] } = {}) {
    this.#putDelayMs = opts.putDelayMs ?? 0;
    this.#failNames = new Set(opts.failNames ?? []);
  }

  async put(teamId: string, runId: string, name: string, bytes: Uint8Array, meta?: EvidenceMeta) {
    const startedAt = Date.now();
    this.#inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.#inFlight);
    try {
      if (this.#putDelayMs > 0) await delay(this.#putDelayMs);
      if (this.#failNames.has(name)) throw new Error(`put failed for ${name}`);
      return await this.inner.put(teamId, runId, name, bytes, meta);
    } finally {
      this.#inFlight -= 1;
      this.puts.push({ name, startedAt, finishedAt: Date.now() });
    }
  }

  get(teamId: string, runId: string, name: string) {
    return this.inner.get(teamId, runId, name);
  }
  list(teamId: string, runId: string) {
    return this.inner.list(teamId, runId);
  }
}

async function withUnhandledRejectionGuard<T>(fn: () => Promise<T>): Promise<T> {
  const leaked: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    leaked.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const result = await fn();
    await delay(20);
    assert.equal(leaked.length, 0, `unhandled rejections: ${leaked.map(String).join('; ')}`);
    return result;
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
}

test('MidsceneDeviceEngine overlaps per-step PNG puts with later work and writes steps.json only after those puts finish', async () => {
    const evidence = new TrackingEvidenceStore({ putDelayMs: 80 });
    const engine = new MidsceneDeviceEngine({
      farm: stubFarm() as never,
      evidence: evidence as never,
    workDir: mkdtempSync(join(tmpdir(), 'qa-midscene-overlap-')),
    env: { GEMINI_API_KEY: 'gem-test' },
    launcher: stubLauncher() as never,
    createAgent: (): MidsceneAgentLike => ({
      async aiAct() {
        await delay(40);
      },
      async aiAssert() {},
      async aiBoolean() {
        await delay(40);
        return true;
      },
      async destroy() {},
    }),
  });

  const started = Date.now();
  const result = await engine.execute(makeJob(), {
    signal: AbortSignal.timeout(15_000),
    onStepResult: async () => {},
  });
  const elapsed = Date.now() - started;
  assert.equal(result.output.result, 'PASS');

  const pngPuts = evidence.puts.filter((p) => p.name.endsWith('.png'));
  const stepsPut = evidence.puts.find((p) => p.name === STEPS_FILE);
  assert.ok(pngPuts.length >= 2);
  assert.ok(stepsPut);
  assert.ok(
    pngPuts.every((p) => p.finishedAt <= stepsPut!.startedAt),
    'every step PNG put must finish before steps.json upload starts',
  );
  assert.ok(evidence.maxInFlight >= 1);
  // Two delayed PNG puts would serialize to ~160ms plus model time if still awaited per step.
  assert.ok(elapsed < 80 * pngPuts.length + 200, `expected overlapped puts, elapsed=${elapsed} pngPuts=${pngPuts.length}`);

  const stored = await evidence.list(makeJob().teamId, makeJob().runId);
  assert.ok(stored.some((item) => item.name === 'step-1-1.png'));
  assert.ok(stored.some((item) => item.name === 'step-2-judged.png'));
  assert.ok(stored.some((item) => item.name === STEPS_FILE));
});

test('MidsceneDeviceEngine fails the Run when a queued PNG put fails and leaves no unhandled rejection', async () => {
  await withUnhandledRejectionGuard(async () => {
    const evidence = new TrackingEvidenceStore({ putDelayMs: 30, failNames: ['step-1-1.png'] });
    const engine = new MidsceneDeviceEngine({
      farm: stubFarm() as never,
      evidence: evidence as never,
      workDir: mkdtempSync(join(tmpdir(), 'qa-midscene-put-fail-')),
      env: { GEMINI_API_KEY: 'gem-test' },
      launcher: stubLauncher() as never,
      createAgent: (): MidsceneAgentLike => ({
        async aiAct() {
          await delay(10);
        },
        async aiAssert() {},
        async aiBoolean() {
          return true;
        },
        async destroy() {},
      }),
    });

    await assert.rejects(
      () =>
        engine.execute(makeJob(), {
          signal: AbortSignal.timeout(15_000),
          onStepResult: async () => {},
        }),
      /put failed for step-1-1\.png/,
    );
    const steps = await evidence.get(makeJob().teamId, makeJob().runId, STEPS_FILE);
    assert.equal(steps, null);
  });
});

test('MidsceneStepRunner overlaps the judged-frame put with aiBoolean and still returns the judged screenshotKey', async () => {
  const evidence = new TrackingEvidenceStore({ putDelayMs: 120 });
  const fakePage = {
    isClosed: () => false,
    url: () => 'https://example.test/',
    screenshot: async () => PNG,
    goto: async () => {},
    waitForLoadState: async () => {},
  } as unknown as Page;
  const fakeContext = { pages: () => [fakePage], close: async () => {} } as unknown as BrowserContext;
  const fakeBrowser = { contexts: () => [fakeContext], close: async () => {} } as unknown as Browser;
  let booleanStartedAt = 0;
  const runner = new MidsceneStepRunner({
    endpointResolver: { resolveEndpoint: () => ({ cdpEndpoint: 'ws://127.0.0.1:9/mock' }) },
    evidence: evidence as never,
    env: { MIDSCENE_MODEL_API_KEY: 'k', MIDSCENE_MODEL_NAME: 'm' },
    launcher: { connectOverCDP: async () => fakeBrowser },
    createAgent: (): MidsceneAgentLike => ({
      async aiAct() {},
      async aiAssert() {},
      async aiBoolean() {
        booleanStartedAt = Date.now();
        await delay(120);
        return true;
      },
      async destroy() {},
    }),
  });

  const started = Date.now();
  const summary = await runner.runStep({
    session: {
      sessionId: 'sess-overlap',
      leaseId: 'lease-1',
      runId: makeJob().runId,
      teamId: makeJob().teamId,
      lane: 'real',
      stickyTaskQueue: 'qaarmy-session-w1',
      endpointRef: 'local-chromium:lease-1',
      targetOrigin: 'https://example.test',
      viewport: { width: 1280, height: 720 },
      recordingStartEpochMs: Date.now() - 1000,
      provider: 'local-chromium',
      device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'browser' },
    },
    job: makeJob(),
    stepOrdinal: 1,
    stepId: 'stp_01',
    step: { type: 'assert', title: 'Heading visible' },
    attempt: 1,
    runner: 'midscene',
    userRef: null,
  });
  const elapsed = Date.now() - started;
  assert.equal(summary.status, 'PASSED');
  assert.equal(summary.screenshotKey, 'step-1-a1-judged.png');
  const judgedPut = evidence.puts.find((p) => p.name === 'step-1-a1-judged.png');
  assert.ok(judgedPut);
  assert.ok(booleanStartedAt > 0 && booleanStartedAt < judgedPut!.finishedAt, 'aiBoolean must start before the judged put finishes');
  assert.ok(elapsed < 220, `expected overlapped assert put+model, elapsed=${elapsed}`);
});

test('MidsceneStepRunner still fails the step when the overlapped judged put fails, with no unhandled rejection', async () => {
  await withUnhandledRejectionGuard(async () => {
    const evidence = new TrackingEvidenceStore({ putDelayMs: 40, failNames: ['step-1-a1-judged.png'] });
    const fakePage = {
      isClosed: () => false,
      url: () => 'https://example.test/',
      screenshot: async () => PNG,
    } as unknown as Page;
    const fakeBrowser = {
      contexts: () => [{ pages: () => [fakePage], close: async () => {} }],
      close: async () => {},
    } as unknown as Browser;
    const runner = new MidsceneStepRunner({
      endpointResolver: { resolveEndpoint: () => ({ cdpEndpoint: 'ws://127.0.0.1:9/mock' }) },
      evidence: evidence as never,
      env: { MIDSCENE_MODEL_API_KEY: 'k', MIDSCENE_MODEL_NAME: 'm' },
      launcher: { connectOverCDP: async () => fakeBrowser },
      createAgent: (): MidsceneAgentLike => ({
        async aiAct() {},
        async aiAssert() {},
        async aiBoolean() {
          await delay(40);
          return true;
        },
        async destroy() {},
      }),
    });

    const summary = await runner.runStep({
      session: {
        sessionId: 'sess-put-fail',
        leaseId: 'lease-1',
        runId: makeJob().runId,
        teamId: makeJob().teamId,
        lane: 'real',
        stickyTaskQueue: 'qaarmy-session-w1',
        endpointRef: 'local-chromium:lease-1',
        targetOrigin: 'https://example.test',
        viewport: { width: 1280, height: 720 },
        recordingStartEpochMs: Date.now() - 1000,
        provider: 'local-chromium',
        device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'browser' },
      },
      job: makeJob(),
      stepOrdinal: 1,
      stepId: 'stp_01',
      step: { type: 'assert', title: 'Heading visible' },
      attempt: 1,
      runner: 'midscene',
      userRef: null,
    });
    assert.notEqual(summary.status, 'PASSED');
    assert.match(summary.reason ?? '', /put failed for step-1-a1-judged\.png/);
  });
});

test('MidsceneStepRunner still tolerates a missing evidence owner on the overlapped judged put', async () => {
  const failingEvidence = {
    put: async () => {
      throw new Error('PR check evidence owner not found');
    },
    get: async () => null,
    list: async () => [],
  };
  const fakePage = {
    isClosed: () => false,
    url: () => 'https://example.test/',
    screenshot: async () => PNG,
  } as unknown as Page;
  const runner = new MidsceneStepRunner({
    endpointResolver: { resolveEndpoint: () => ({ cdpEndpoint: 'ws://127.0.0.1:9/mock' }) },
    evidence: failingEvidence as never,
    env: { MIDSCENE_MODEL_API_KEY: 'k', MIDSCENE_MODEL_NAME: 'm' },
    launcher: {
      connectOverCDP: async () =>
        ({
          contexts: () => [{ pages: () => [fakePage], close: async () => {} }],
          close: async () => {},
        }) as never,
    },
    createAgent: (): MidsceneAgentLike => ({
      async aiAct() {},
      async aiAssert() {},
      async aiBoolean() {
        return true;
      },
      async destroy() {},
    }),
  });
  const summary = await runner.runStep({
    session: {
      sessionId: 'sess-missing-owner',
      leaseId: 'lease-1',
      runId: makeJob().runId,
      teamId: makeJob().teamId,
      lane: 'real',
      stickyTaskQueue: 'qaarmy-session-w1',
      endpointRef: 'local-chromium:lease-1',
      targetOrigin: 'https://example.test',
      viewport: { width: 1280, height: 720 },
      recordingStartEpochMs: Date.now() - 1000,
      provider: 'local-chromium',
      device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'browser' },
    },
    job: makeJob(),
    stepOrdinal: 1,
    stepId: 'stp_01',
    step: { type: 'assert', title: 'Heading visible' },
    attempt: 1,
    runner: 'midscene',
    userRef: null,
  });
  assert.equal(summary.status, 'PASSED');
  assert.equal(summary.screenshotKey, undefined);
});

async function writeSeedJpeg(projectDir: string): Promise<void> {
  const jpegPath = join(projectDir, 'seed.jpg');
  await execFileAsync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=32x32', '-frames:v', '1', jpegPath]);
}

test('E2eStepRunner uploads the live PNG and decided-on judged PNG in parallel and prefers the judged screenshotKey', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-e2e-parallel-puts-'));
  const binDir = join(workDir, 'bin');
  const prevPath = process.env.PATH ?? '';
  try {
    mkdirSync(binDir, { recursive: true });
    const fakeNpx = join(binDir, 'npx');
    writeFileSync(
      fakeNpx,
      `#!/usr/bin/env node
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sock = process.env.QAARMY_STEP_SERVER_SOCKET;
const outDir = process.env.E2E_OUTPUT;
try { fs.unlinkSync(sock); } catch {}
const srv = net.createServer((c) => {
  let buf = '';
  c.setEncoding('utf8');
  c.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.cmd === 'step') {
        const judgedDir = path.join(outDir, 'judged');
        fs.mkdirSync(judgedDir, { recursive: true });
        const bytes = fs.readFileSync(path.join(process.cwd(), 'seed.jpg'));
        const sha = createHash('sha256').update(bytes).digest('hex');
        const rel = 'judged/' + sha + '.jpg';
        fs.writeFileSync(path.join(outDir, rel), bytes);
        c.write(JSON.stringify({ id: msg.id, ok: true, decidedOn: rel, observedUrl: 'https://example.test/' }) + '\\n');
      } else if (msg.cmd === 'close') {
        c.end();
        srv.close(() => process.exit(0));
      }
    }
  });
});
srv.listen(sock, () => {
  console.log('qaarmy:step-server-ready');
});
`,
      { mode: 0o755 },
    );
    process.env.PATH = `${binDir}:${prevPath}`;

    const e2eRoot = join(workDir, 'e2e-root');
    const projectDir = join(e2eRoot, 'e2e', 'web');
    mkdirSync(projectDir, { recursive: true });
    const sessionId = 'ses_parallel_1';
    await writeSeedJpeg(projectDir);

    const evidence = new TrackingEvidenceStore({ putDelayMs: 80 });
    const livePage = {
      isClosed: () => false,
      url: () => 'https://example.test/',
      evaluate: async () => ({ scrollX: 0, scrollY: 0, sessionStorage: [] }),
      screenshot: async () => {
        await delay(20);
        return PNG;
      },
    };
    const runner = new E2eStepRunner({
      e2eRoot,
      workDir,
      endpointResolver: { async resolveEndpoint() { return { cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/1' }; } },
      evidence: evidence as never,
      persistentServer: true,
      getLivePage: () => livePage as never,
    });

    const summary = await runner.runStep({
      session: {
        schemaVersion: 'session-handle.v1',
        sessionId,
        provider: 'local',
        endpointRef: 'local:ses_parallel_1',
        targetOrigin: 'https://example.test',
        viewport: { width: 1280, height: 720 },
        recordingStartEpochMs: Date.now(),
      } as never,
      job: {
        teamId: makeJob().teamId,
        runId: makeJob().runId,
        app: 'web',
        targetUrl: 'https://example.test/',
        steps: [{ type: 'assert', title: 'Heading visible' }],
      } as never,
      step: { type: 'assert', title: 'Heading visible' },
      stepId: 'step_1',
      stepOrdinal: 1,
      attempt: 1,
      runner: 'e2e',
    });
    await runner.closeAll();

    assert.equal(summary.status, 'PASSED');
    assert.equal(summary.screenshotKey, 'step-1-a1-judged.png');
    const names = evidence.puts.map((p) => p.name);
    assert.ok(names.includes('step-1-a1.png'));
    assert.ok(names.includes('step-1-a1-judged.png'));
    const livePut = evidence.puts.find((p) => p.name === 'step-1-a1.png')!;
    const judgedPut = evidence.puts.find((p) => p.name === 'step-1-a1-judged.png')!;
    assert.ok(livePut.startedAt < judgedPut.finishedAt && judgedPut.startedAt < livePut.finishedAt, 'live and judged puts must overlap');
  } finally {
    process.env.PATH = prevPath;
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('E2eStepRunner keeps the live screenshotKey when the judged put fails, and swallows put failures without unhandled rejections', async () => {
  await withUnhandledRejectionGuard(async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'qa-e2e-put-swallow-'));
    const binDir = join(workDir, 'bin');
    const prevPath = process.env.PATH ?? '';
    try {
      mkdirSync(binDir, { recursive: true });
      writeFileSync(
        join(binDir, 'npx'),
        `#!/usr/bin/env node
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sock = process.env.QAARMY_STEP_SERVER_SOCKET;
const outDir = process.env.E2E_OUTPUT;
try { fs.unlinkSync(sock); } catch {}
const srv = net.createServer((c) => {
  let buf = '';
  c.setEncoding('utf8');
  c.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.cmd === 'step') {
        const judgedDir = path.join(outDir, 'judged');
        fs.mkdirSync(judgedDir, { recursive: true });
        const bytes = fs.readFileSync(path.join(process.cwd(), 'seed.jpg'));
        const sha = createHash('sha256').update(bytes).digest('hex');
        const rel = 'judged/' + sha + '.jpg';
        fs.writeFileSync(path.join(outDir, rel), bytes);
        c.write(JSON.stringify({ id: msg.id, ok: true, decidedOn: rel }) + '\\n');
      } else if (msg.cmd === 'close') {
        c.end();
        srv.close(() => process.exit(0));
      }
    }
  });
});
srv.listen(sock, () => {
  console.log('qaarmy:step-server-ready');
});
`,
        { mode: 0o755 },
      );
      process.env.PATH = `${binDir}:${prevPath}`;

      const e2eRoot = join(workDir, 'e2e-root');
      const projectDir = join(e2eRoot, 'e2e', 'web');
      mkdirSync(projectDir, { recursive: true });
      const sessionId = 'ses_swallow_1';
      await writeSeedJpeg(projectDir);

      const evidence = new TrackingEvidenceStore({ failNames: ['step-1-a1-judged.png'] });
      const runner = new E2eStepRunner({
        e2eRoot,
        workDir,
        endpointResolver: { async resolveEndpoint() { return { cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/1' }; } },
        evidence: evidence as never,
        persistentServer: true,
        getLivePage: () =>
          ({
            isClosed: () => false,
            url: () => 'https://example.test/',
            evaluate: async () => ({ scrollX: 0, scrollY: 0, sessionStorage: [] }),
            screenshot: async () => PNG,
          }) as never,
      });

      const summary = await runner.runStep({
        session: {
          schemaVersion: 'session-handle.v1',
          sessionId,
          provider: 'local',
          endpointRef: 'local:ses_swallow_1',
          targetOrigin: 'https://example.test',
          viewport: { width: 1280, height: 720 },
          recordingStartEpochMs: Date.now(),
        } as never,
        job: {
          teamId: makeJob().teamId,
          runId: makeJob().runId,
          app: 'web',
          targetUrl: 'https://example.test/',
          steps: [{ type: 'assert', title: 'Heading visible' }],
        } as never,
        step: { type: 'assert', title: 'Heading visible' },
        stepId: 'step_1',
        stepOrdinal: 1,
        attempt: 1,
        runner: 'e2e',
      });
      await runner.closeAll();
      assert.equal(summary.status, 'PASSED');
      assert.equal(summary.screenshotKey, 'step-1-a1.png');
    } finally {
      process.env.PATH = prevPath;
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
