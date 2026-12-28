import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalChromiumFarm, previewBuild, WEB_RECORDING_FILE } from '../src/devices/local-chromium/farm.ts';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import type { EvidenceItem, EvidenceStore } from '../src/runs/evidence.ts';
import { E2eDeviceEngine } from '../src/runs/e2e/device-engine.ts';
import {
  AI_TRACE_FILE,
  BUG_CANDIDATES_FILE,
  CONSOLE_NDJSON_FILE,
  keepE2eEvidence,
  NETWORK_NDJSON_FILE,
  SCREENS_FILE,
  STEP_TELEMETRY_FILE,
  VIDEO_FILE,
} from '../src/runs/e2e/evidence.ts';
import { STEPS_FILE } from '../src/runs/steps.ts';
import type { RunJob } from '../src/runs/engine.ts';

function memoryEvidence(): { store: EvidenceStore; files: Map<string, { bytes: Buffer; mediaType?: string }> } {
  const files = new Map<string, { bytes: Buffer; mediaType?: string }>();
  const store: EvidenceStore = {
    async put(_teamId, _runId, name, bytes, opts) {
      files.set(name, { bytes: Buffer.from(bytes), ...(opts?.mediaType ? { mediaType: opts.mediaType } : {}) });
    },
    async list(): Promise<EvidenceItem[]> {
      return [...files.entries()].map(([name, v]) => ({
        name,
        bytes: v.bytes.byteLength,
        mediaType: v.mediaType ?? 'application/octet-stream',
        sha256: 'deadbeef',
      }));
    },
    async get(_teamId, _runId, name) {
      const hit = files.get(name);
      return hit ? new Uint8Array(hit.bytes) : null;
    },
  };
  return { store, files };
}

function fakeRunJob(runId: string): RunJob {
  return {
    teamId: 'wsp_test',
    projectId: 'prj_test',
    runId,
    platform: 'web',
    targetUrl: 'https://example.test/',
    steps: [{ type: 'act', title: 'Open homepage' }],
  } as unknown as RunJob;
}

/**
 * Creates a fake ffmpeg executable that records every invocation's argv to `logFile`,
 * fails (exit 1) when invoked on a `.webm` input (simulating a WebM transcode timeout),
 * and succeeds writing non-empty bytes to the output `.mp4` on `-f concat`.
 */
async function createFakeFfmpeg(dir: string, logFile: string): Promise<string> {
  const script = `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n');
const out = args[args.length - 1];
if (args.includes('-i') && args.some((a) => a.endsWith('.webm'))) {
  process.stderr.write('simulated webm transcode timeout\\n');
  process.exit(1);
}
fs.writeFileSync(out, Buffer.from('fake-mp4-bytes'));
`;
  const bin = join(dir, 'fake-ffmpeg.mjs');
  await writeFile(bin, script, 'utf8');
  await chmod(bin, 0o755);
  return bin;
}

test('LocalChromiumFarm passes ultrafast/crf/threads flags and falls back to screenshot concat MP4 when WebM transcode fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qaarmy-farm-ffmpeg-'));
  try {
    const logFile = join(root, 'ffmpeg-calls.ndjson');
    const ffmpeg = await createFakeFfmpeg(root, logFile);
    const { store, files } = memoryEvidence();

    const runId = 'run_farm_fallback';
    const attemptDir = join(root, '.e2e', 'qaarmy', runId, 'attempt-1');
    const resultsDir = join(attemptDir, 'results');
    const videoSub = join(resultsDir, 'video');
    await mkdir(videoSub, { recursive: true });
    await writeFile(join(videoSub, 'recording.webm'), Buffer.from('fake-webm-bytes'));
    await writeFile(join(resultsDir, 'step-1.png'), Buffer.from('fake-png-1'));
    await writeFile(
      join(attemptDir, 'report.json'),
      JSON.stringify({
        run: {
          results: [
            {
              kind: 'test',
              attempts: [
                {
                  steps: [{ artifacts: ['step-1.png'] }],
                  artifacts: [{ kind: 'video', path: 'video/recording.webm' }],
                },
              ],
            },
          ],
        },
      }),
    );

    const farm = new LocalChromiumFarm({ projectDir: root, evidence: store, ffmpeg });
    await farm.collect(fakeRunJob(runId), { signal: new AbortController().signal });

    const calls = (await readFile(logFile, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as string[]);

    assert.equal(calls.length, 2, 'should attempt WebM transcode first, then fall back to PNG concat');
    for (const args of calls) {
      assert.ok(args.includes('-preset') && args[args.indexOf('-preset') + 1] === 'ultrafast');
      assert.ok(args.includes('-crf') && args[args.indexOf('-crf') + 1] === '28');
      assert.ok(args.includes('-threads') && args[args.indexOf('-threads') + 1] === '2');
    }
    assert.ok(files.has(WEB_RECORDING_FILE), 'original WebM should still be preserved');
    assert.ok(files.has(VIDEO_FILE), 'fallback screenshot MP4 must be uploaded when WebM transcode fails');
    assert.equal(files.get(VIDEO_FILE)?.bytes.toString(), 'fake-mp4-bytes');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('LocalChromiumSessionManager passes ultrafast/crf/threads flags and falls back to fallbackFrames MP4 when WebM transcode fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qaarmy-sess-ffmpeg-'));
  try {
    const logFile = join(root, 'ffmpeg-calls.ndjson');
    const ffmpeg = await createFakeFfmpeg(root, logFile);
    const { store, files } = memoryEvidence();

    const manager = new LocalChromiumSessionManager({
      workDir: root,
      evidence: store,
      ffmpeg,
      workerId: 'test-worker',
      acquireBrowser: async (sessionRoot) => {
        const videoDir = join(sessionRoot, 'video');
        await mkdir(videoDir, { recursive: true });
        await writeFile(join(videoDir, 'session.webm'), Buffer.from('fake-webm-bytes'));
        return {
          id: 'r_testlease',
          handle: () => ({ cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test' }),
          release: async () => ({ closure: { status: 'verified' } }),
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
                    on: () => {},
                    screenshot: async () => Buffer.from('fake-png-frame'),
                  },
                ],
                on: () => {},
              },
            ],
            close: async () => {},
          }) as never,
      },
      startLiveFramePublisher: async () => ({ stop: async () => {} }),
    });

    const handle = await manager.openSession({ job: fakeRunJob('run_sess_fallback') });
    manager.recordFallbackFrame(handle.sessionId, Buffer.from('fake-png-frame'));
    const finalized = await manager.finalizeSession(handle, { status: 'ok' });

    const calls = (await readFile(logFile, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as string[]);

    assert.equal(calls.length, 2, 'should attempt WebM transcode first, then fall back to fallbackFrames concat');
    for (const args of calls) {
      assert.ok(args.includes('-preset') && args[args.indexOf('-preset') + 1] === 'ultrafast');
      assert.ok(args.includes('-crf') && args[args.indexOf('-crf') + 1] === '28');
      assert.ok(args.includes('-threads') && args[args.indexOf('-threads') + 1] === '2');
    }
    assert.equal(finalized.webmKey, WEB_RECORDING_FILE);
    assert.equal(finalized.videoKey, VIDEO_FILE);
    assert.ok(files.has(WEB_RECORDING_FILE));
    assert.ok(files.has(VIDEO_FILE));
    assert.equal(files.get(VIDEO_FILE)?.bytes.toString(), 'fake-mp4-bytes');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('keepE2eEvidence uploads with bounded concurrency, writes steps.json strictly last, and settles in-flight uploads on error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qaarmy-evidence-parallel-'));
  try {
    const reportDir = join(root, 'results');
    const screensDir = join(root, 'screens');
    await mkdir(join(reportDir, 'demo'), { recursive: true });
    await mkdir(screensDir, { recursive: true });

    const steps = [];
    const screenReads = [];
    for (let i = 0; i < 10; i++) {
      const shot = `shot-${i + 1}.png`;
      const judged = `judged-${i + 1}.png`;
      await writeFile(join(reportDir, shot), Buffer.from(`png-step-${i + 1}`));
      await writeFile(join(reportDir, judged), Buffer.from(`judged-step-${i + 1}`));
      await writeFile(join(screensDir, `screen-${i + 1}.xml`), `<hierarchy><node text="Step ${i + 1}" /></hierarchy>`);
      steps.push({
        kind: 'agent',
        api: 'agent.assert',
        label: `Check ${i + 1}`,
        status: 'passed',
        startedAt: new Date(1_700_000_000_000 + i * 1_000).toISOString(),
        durationMs: 250,
        error: null,
        screenshots: [shot],
        judgedScreenshot: judged,
        activities: [],
      });
      screenReads.push({
        label: `Check ${i + 1}`,
        planStep: i + 1,
        move: 'assert',
        title: `Check ${i + 1}`,
        setup: false,
        shot: `shot-${i + 1}`,
        file: `screen-${i + 1}.xml`,
        capturedAt: new Date(1_700_000_000_000 + i * 1_000).toISOString(),
        ms: 15,
        bytes: 40,
      });
    }
    await writeFile(join(reportDir, 'demo', 'trace.md'), '# trace\n');
    await writeFile(join(root, 'report.json'), '{"ok":true}');
    await writeFile(join(root, AI_TRACE_FILE), JSON.stringify([{ step: 1 }]));
    await writeFile(join(root, BUG_CANDIDATES_FILE), JSON.stringify([]));
    await writeFile(join(root, STEP_TELEMETRY_FILE), '{"step":1}\n');
    await writeFile(join(root, CONSOLE_NDJSON_FILE), '{"stream":"console"}\n');
    await writeFile(join(root, NETWORK_NDJSON_FILE), '{"stream":"network"}\n');
    await writeFile(join(screensDir, 'index.json'), JSON.stringify({ version: 1, reads: screenReads }));

    let inFlight = 0;
    let maxInFlight = 0;
    const completedBeforeSteps = new Set<string>();
    const uploaded = new Map<string, { sha256: string; mediaType?: string; bytes: Buffer }>();
    const store: EvidenceStore = {
      async put(_teamId, _runId, name, bytes, opts) {
        if (name === STEPS_FILE) {
          assert.equal(inFlight, 0, 'all referenced artifacts must finish before steps.json begins uploading');
          const parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as {
            screens?: string;
            steps: { evidence: string[] }[];
          };
          for (const s of parsed.steps) {
            for (const ref of s.evidence) {
              assert.ok(completedBeforeSteps.has(ref), `${ref} must be uploaded before steps.json`);
            }
          }
          assert.equal(parsed.screens, SCREENS_FILE);
          assert.ok(completedBeforeSteps.has(SCREENS_FILE), 'screens.json must be uploaded before steps.json');
          assert.ok(completedBeforeSteps.has('report.json'), 'report.json must be uploaded before steps.json');
          assert.ok(completedBeforeSteps.has(AI_TRACE_FILE), 'ai-trace.json must be uploaded before steps.json');
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((r) => setTimeout(r, 15));
          const buf = Buffer.from(bytes);
          const sha256 = createHash('sha256').update(buf).digest('hex');
          uploaded.set(name, { sha256, ...(opts?.mediaType ? { mediaType: opts.mediaType } : {}), bytes: buf });
          if (name !== STEPS_FILE) completedBeforeSteps.add(name);
          return { name, byteSize: buf.byteLength, mediaType: opts?.mediaType ?? 'application/octet-stream', sha256, capturedAt: new Date().toISOString() };
        } finally {
          inFlight -= 1;
        }
      },
      async list() {
        return [];
      },
      async get() {
        return null;
      },
    };

    const job = fakeRunJob('run_evidence_parallel');
    const storedSteps = await keepE2eEvidence(store, job, {
      reportDir,
      flow: 'plain-language',
      steps,
      reportFile: join(root, 'report.json'),
      aiTraceFile: join(root, AI_TRACE_FILE),
      bugCandidatesFile: join(root, BUG_CANDIDATES_FILE),
      stepTelemetryFile: join(root, STEP_TELEMETRY_FILE),
      consoleNdjsonFile: join(root, CONSOLE_NDJSON_FILE),
      networkNdjsonFile: join(root, NETWORK_NDJSON_FILE),
      screensDir,
    });

    assert.equal(storedSteps.length, 10);
    assert.ok(maxInFlight > 1, `expected parallel uploads, observed maxInFlight=${maxInFlight}`);
    assert.ok(maxInFlight <= 6, `expected bounded concurrency <= 6, observed maxInFlight=${maxInFlight}`);
    assert.ok(uploaded.has(STEPS_FILE));
    assert.equal(uploaded.get('step-1-judged.png')?.sha256, createHash('sha256').update('judged-step-1').digest('hex'));
    assert.equal(uploaded.get('step-1-1.png')?.sha256, createHash('sha256').update('png-step-1').digest('hex'));
    assert.equal(uploaded.get('step-1-1.png')?.mediaType, 'image/png');
    assert.equal(uploaded.get(STEPS_FILE)?.mediaType, 'application/json');

    // Error path: an upload error waits for every already-started upload to finish before rejecting.
    let activeOnError = 0;
    let settledOnError = 0;
    const failingStore: EvidenceStore = {
      async put(_teamId, _runId, name) {
        activeOnError += 1;
        try {
          if (name === 'step-1-1.png') {
            await new Promise((r) => setTimeout(r, 10));
            throw new Error('simulated storage outage');
          }
          await new Promise((r) => setTimeout(r, 50));
          settledOnError += 1;
          return { name, byteSize: 1, mediaType: 'image/png', sha256: '0'.repeat(64), capturedAt: new Date().toISOString() };
        } finally {
          activeOnError -= 1;
        }
      },
      async list() {
        return [];
      },
      async get() {
        return null;
      },
    };
    await assert.rejects(
      keepE2eEvidence(failingStore, job, { reportDir, flow: 'plain-language', steps }),
      /simulated storage outage/,
    );
    assert.equal(activeOnError, 0, 'all in-flight uploads must finish before keepE2eEvidence rejects');
    assert.ok(settledOnError > 0, 'other started uploads must settle before rejection');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('LocalChromiumFarm.collect cleans up ffmpeg and replay.mp4 when recording.webm upload fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qaarmy-farm-webm-err-'));
  try {
    const runId = 'run_webm_fail';
    const attemptDir = join(root, '.e2e', 'qaarmy', runId, 'attempt-1');
    const resultsDir = join(attemptDir, 'results');
    await mkdir(resultsDir, { recursive: true });
    await writeFile(join(resultsDir, 'recording.webm'), Buffer.from('fake-webm-bytes'));
    await writeFile(
      join(attemptDir, 'report.json'),
      JSON.stringify({
        run: { results: [{ kind: 'test', attempts: [{ steps: [], artifacts: [{ kind: 'video', path: 'recording.webm' }] }] }] },
      }),
    );

    const slowFfmpeg = join(root, 'slow-ffmpeg.sh');
    const pidFile = join(root, 'ffmpeg.pid');
    await writeFile(
      slowFfmpeg,
      `#!/bin/sh
printf '%s' "$$" > ${JSON.stringify(pidFile)}
for last; do :; done
printf 'partial-mp4' > "$last"
exec sleep 5
`,
      'utf8',
    );
    await chmod(slowFfmpeg, 0o755);

    const store: EvidenceStore = {
      async put(_t, _r, name) {
        if (name === WEB_RECORDING_FILE) {
          // Wait until fake ffmpeg has started and written its PID before failing the WebM upload.
          for (let i = 0; i < 40; i++) {
            const pidText = await readFile(pidFile, 'utf8').catch(() => '');
            if (pidText.trim()) break;
            await new Promise((r) => setTimeout(r, 10));
          }
          throw new Error('webm put rejected');
        }
        return { name, byteSize: 1, mediaType: 'video/mp4', sha256: '0'.repeat(64), capturedAt: new Date().toISOString() };
      },
      async list() {
        return [];
      },
      async get() {
        return null;
      },
    };

    const farm = new LocalChromiumFarm({ projectDir: root, evidence: store, ffmpeg: slowFfmpeg });
    await assert.rejects(farm.collect(fakeRunJob(runId), { signal: new AbortController().signal }), /webm put rejected/);
    const pid = Number(await readFile(pidFile, 'utf8'));
    assert.ok(Number.isInteger(pid) && pid > 1, 'fake ffmpeg must have started');
    assert.throws(() => process.kill(pid, 0), /ESRCH/, 'ffmpeg child must have exited before collect rejects');
    await assert.rejects(stat(join(attemptDir, 'replay.mp4')), /ENOENT/, 'replay.mp4 must be removed before collect rejects');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('E2eDeviceEngine.keep overlaps uploads with collect and waits for both branches to settle before rethrowing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qaarmy-engine-keep-'));
  try {
    await mkdir(join(root, 'e2e/mobile/tests/workspace'), { recursive: true });
    await writeFile(join(root, 'e2e/mobile/tests/workspace/plain-language.e2e.ts'), '');

    const runScenario = async (failBranch: 'steps' | 'collect') => {
      let collectSettled = false;
      let collectSawAbort = false;
      let stepsFinishedAfterCollectFailed = false;
      let putActive = 0;

      const evidence: EvidenceStore = {
        async put(_t, _r, name) {
          putActive += 1;
          try {
            if (failBranch === 'steps' && name === 'step-1-1.png') {
              await new Promise((r) => setTimeout(r, 15));
              throw new Error('steps upload failed');
            }
            await new Promise((r) => setTimeout(r, 60));
            if (failBranch === 'collect') stepsFinishedAfterCollectFailed = true;
            return { name, byteSize: 1, mediaType: 'image/png', sha256: '0'.repeat(64), capturedAt: new Date().toISOString() };
          } finally {
            putActive -= 1;
          }
        },
        async list() {
          return [];
        },
        async get() {
          return null;
        },
      };

      const job = fakeRunJob(`run_keep_${failBranch}`);
      const engine = new E2eDeviceEngine({
        e2eRoot: root,
        workDir: join(root, 'work'),
        evidence,
        needsUser: false,
        user: () => undefined,
        build: async () => previewBuild(job),
        doctor: async () => ({ exit: 0, stdout: JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'pass' }] }) }),
        spawn: async (_cmd, _args, opts) => {
          const outDir = opts.env.E2E_OUTPUT!;
          const resultsDir = join(outDir, 'results');
          await mkdir(resultsDir, { recursive: true });
          await writeFile(join(resultsDir, 'shot-1.png'), Buffer.from('png-bytes'));
          await writeFile(
            join(outDir, 'report.json'),
            JSON.stringify({
              schemaVersion: 'report-1',
              run: {
                results: [
                  {
                    kind: 'test',
                    testId: 'demo',
                    titlePath: ['demo'],
                    status: 'passed',
                    attempts: [
                      {
                        status: 'passed',
                        steps: [
                          {
                            index: 1,
                            kind: 'agent',
                            api: 'agent.act',
                            label: 'Open homepage',
                            status: 'passed',
                            startedAt: new Date().toISOString(),
                            durationMs: 100,
                            artifacts: ['a1'],
                          },
                        ],
                        artifacts: [
                          {
                            id: 'a1',
                            kind: 'screenshot',
                            mediaType: 'image/png',
                            path: 'shot-1.png',
                            producer: { kind: 'step', stepId: '1' },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            }),
          );
          return 0;
        },
        farm: {
          name: 'stub',
          preflight: async () => {},
          prepare: async () => ({
            sessionId: 's1',
            target: 'web-chromium',
            device: { provider: 'local', name: 'Chromium', os: 'linux', kind: 'real' },
            appRef: job.targetUrl!,
            env: {},
            release: async () => {},
          }),
          collect: async (_j, input) => {
            if (failBranch === 'collect') {
              await new Promise((r) => setTimeout(r, 15));
              throw new Error('collect failed');
            }
            await new Promise((resolve) => {
              const t = setTimeout(resolve, 70);
              input.signal.addEventListener(
                'abort',
                () => {
                  collectSawAbort = true;
                  clearTimeout(t);
                  setTimeout(resolve, 25);
                },
                { once: true },
              );
            });
            collectSettled = true;
          },
          sweep: async () => {},
          scrubEnv: (e) => ({ ...e }),
        },
      });

      await assert.rejects(
        engine.execute(job, {
          attempt: 1,
          signal: new AbortController().signal,
          onStepResult: async () => {},
          record: async () => {},
        }),
        failBranch === 'steps' ? /steps upload failed/ : /collect failed/,
      );
      if (failBranch === 'steps') {
        assert.equal(collectSawAbort, true, 'failing keepSteps must signal collect to abort');
        assert.equal(collectSettled, true, 'keep() must await collect cleanup before rejecting');
      } else {
        assert.equal(putActive, 0, 'keep() must await in-flight uploads before rejecting');
        assert.equal(stepsFinishedAfterCollectFailed, true, 'keepSteps must finish settling before collect error propagates');
      }
    };

    await runScenario('steps');
    await runScenario('collect');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
