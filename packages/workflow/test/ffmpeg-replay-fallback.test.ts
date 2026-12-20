import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalChromiumFarm, WEB_RECORDING_FILE } from '../src/devices/local-chromium/farm.ts';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import type { EvidenceItem, EvidenceStore } from '../src/runs/e2e/evidence.ts';
import { VIDEO_FILE } from '../src/runs/e2e/evidence.ts';
import type { RunJob } from '../src/runs/e2e/job.ts';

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
