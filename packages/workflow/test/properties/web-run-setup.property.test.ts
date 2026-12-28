// Bugs in what a web Run's browser and runner are started with: its size, its account, its recordings.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { mock } from 'node:test';
import fc from 'fast-check';
import { viewportFromJobEnv } from '../../e2e/web/lib/run-job-viewport.ts';
import { HybridBrowserFarm } from '../../src/devices/hybrid-browser/farm.ts';
import { LocalChromiumFarm, previewBuild, WEB_RECORDING_FILE } from '../../src/devices/local-chromium/farm.ts';
import type { RunJob } from '../../src/runs/engine.ts';
import { E2eDeviceEngine } from '../../src/runs/e2e/device-engine.ts';
import { plainLanguagePlan } from '../../src/runs/plain-language.ts';
import { clearModelPreflightCache, modelPreflight } from '../../src/runs/e2e/doctor.ts';
import { VIDEO_FILE } from '../../src/runs/e2e/evidence.ts';
import { screenshotReplayFilter, viewportFromRunJob, webViewportEnv } from '../../src/runs/web-viewport.ts';
import { png } from './support/png.ts';
import { fakeSessions, WatchedEvidence, webJob } from './support/session.ts';

for (const say of ['log', 'warn'] as const) mock.method(console, say, () => {});
const root = mkdtempSync(join(tmpdir(), 'qa-setup-properties-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
const folder = () => mkdtempSync(join(root, 'case-'));

const size = fc.record({ width: fc.integer({ min: 320, max: 3840 }), height: fc.integer({ min: 320, max: 2160 }) }, { noNullPrototype: true });
const odd = fc.record({ width: fc.oneof(fc.integer({ min: -10, max: 5_000 }), fc.double()), height: fc.oneof(fc.integer({ min: -10, max: 3_000 }), fc.double()) }, { noNullPrototype: true });

test('320694e: the size a Test was saved with is the size it runs, is watched and is replayed at', async () => {
  await fc.assert(
    fc.asyncProperty(size, async (viewport) => {
      const job = webJob({ viewport });
      assert.deepEqual(viewportFromJobEnv(webViewportEnv(viewport)), viewport);
      assert.ok(screenshotReplayFilter(viewport).includes(`scale=${viewport.width}:${viewport.height}`));
      const farm = new LocalChromiumFarm({ projectDir: folder(), evidence: new WatchedEvidence() });
      const local = await farm.prepare(job, previewBuild(job));
      assert.equal(local.env.QAARMY_VIEWPORT, webViewportEnv(viewport));
      let n = 0;
      const hybrid = new HybridBrowserFarm({
        projectDir: folder(), workDir: folder(), evidence: new WatchedEvidence(), localSlots: 1, log: () => {},
        providerPools: [{ id: 'p', providerId: 'hyperbrowser', credentials: { apiKey: 'k' } }],
        createOdrPool: async () => ({
          name: 'odr', releaseSlot: async () => null, sweepRun: async () => null, stats: () => ({ totalActive: n, maxTotalConcurrent: 9, pools: [] }),
          acquireSlot: async () => ({ lease: { id: `l${++n}`, cdpEndpoint: `wss://cdp.example/${n}` }, targetName: 'web-chromium', provider: 'hyperbrowser', poolId: 'p', liveViewUrl: 'https://live.example/x' }),
        }) as never,
      });
      for (const runId of ['run-local', 'run-cloud']) {
        const session = await hybrid.prepare({ ...job, runId }, previewBuild(job));
        assert.equal(session.env.QAARMY_VIEWPORT, webViewportEnv(viewport));
        assert.deepEqual(session.liveView?.viewport, viewport);
      }
      const { manager, launched } = fakeSessions(folder(), new WatchedEvidence());
      const handle = await manager.openSession({ job });
      await manager.finalizeSession(handle);
      assert.deepEqual([handle.viewport, launched[0]!.viewport, (launched[0]!.recordVideo as { size: unknown }).size], [viewport, viewport, viewport]);
    }),
    { numRuns: 25 },
  );
});

test('320694e: a size nobody could have saved is no size, never another one', () => {
  fc.assert(
    fc.property(odd, (viewport) => {
      const { width, height } = viewport;
      const real = Number.isInteger(width) && Number.isInteger(height) && width >= 320 && width <= 3840 && height >= 320 && height <= 2160;
      assert.deepEqual(viewportFromRunJob({ viewport }), real ? viewport : undefined);
      assert.deepEqual(viewportFromJobEnv(`${width}x${height}`), real ? viewport : undefined);
    }),
  );
  assert.doesNotMatch(screenshotReplayFilter(undefined), /scale|pad/);
});

const id = fc.stringMatching(/^[a-z0-9]{4,10}$/);

/** What the engine starts e2e with for this job. */
async function started(job: RunJob, user: (ref: string) => unknown) {
  const dir = folder();
  mkdirSync(join(dir, 'e2e/mobile/tests/workspace'), { recursive: true });
  writeFileSync(join(dir, 'e2e/mobile/tests/workspace/plain-language.e2e.ts'), '');
  let env: Record<string, string | undefined> = {};
  let plan: Record<string, unknown> = {};
  const engine = new E2eDeviceEngine({
    e2eRoot: dir, workDir: join(dir, 'work'), evidence: new WatchedEvidence(), needsUser: true, user: user as never,
    build: async () => previewBuild(job),
    farm: { name: 'f', preflight: async () => {}, collect: async () => {}, sweep: async () => {}, scrubEnv: (e: object) => ({ ...e }), prepare: async () => ({ sessionId: 's', target: 'web-chromium', device: { provider: 'local', name: 'c', os: 'linux', kind: 'virtual' }, appRef: job.targetUrl!, env: {}, release: async () => {} }) } as never,
    doctor: async () => ({ exit: 0, stdout: JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'pass' }] }) }),
    spawn: async (_command, _args, o) => {
      env = o.env;
      plan = JSON.parse(readFileSync(env.QAARMY_PLAN_FILE!, 'utf8'));
      return 2;
    },
  });
  const error = await engine.execute(job, { attempt: 1, signal: new AbortController().signal, userRef: 'ref', record: async () => {} } as never).catch((e: Error & { code?: string }) => e);
  return { env, plan, code: (error as { code?: string }).code };
}

test('271e591, bef7eb0, fe0911d: recordings follow the Project across previews, and the account arrives however it was looked up', async () => {
  const account = fc.record({ email: id.map((n) => `${n}@example.com`), password: id, otp: fc.option(fc.stringMatching(/^\d{6}$/), { nil: undefined }) });
  await fc.assert(
    fc.asyncProperty(id, id, id, account, fc.boolean(), async (teamId, projectId, preview, user, later) => {
      const at = (host: string) => webJob({ teamId, projectId, targetUrl: `https://${host}.preview.example/`, steps: [{ type: 'login', title: 'Sign in' }, { type: 'assert', title: 'The dashboard shows' }] as RunJob['steps'] });
      const [one, two] = [await started(at(preview), () => (later ? Promise.resolve(user) : user)), await started(at(`${preview}-2`), () => user)];
      assert.equal(one.env.QAARMY_APP_IDENTITY, two.env.QAARMY_APP_IDENTITY);
      const other = await started({ ...at(preview), projectId: `${projectId}x` }, () => user);
      assert.notEqual(one.env.QAARMY_APP_IDENTITY, other.env.QAARMY_APP_IDENTITY);
      assert.deepEqual([one.env.QAARMY_USER_EMAIL, one.env.QAARMY_USER_PASSWORD, one.env.QAARMY_USER_OTP], [user.email, user.password, user.otp]);
      // The plan's shape is what e2e keys the recording by, with the Project beside it for the sensor.
      assert.deepEqual(Object.keys(plainLanguagePlan(at(preview))).sort(), ['context', 'key', 'steps']);
      assert.deepEqual(Object.keys(one.plan).sort(), ['context', 'key', 'projectId', 'steps']);
      assert.equal(one.plan.projectId, projectId);
      const none = await started(at(preview), () => (later ? Promise.resolve(undefined) : undefined));
      assert.deepEqual([none.code, none.env], ['TEST_USER_UNAVAILABLE', {}]);
    }),
    { numRuns: 15 },
  );
});

/** An ffmpeg that can't read the recording when told so, and reads pictures only when each is there. */
function ffmpeg(broken: boolean): string {
  const file = join(folder(), 'ffmpeg.sh');
  writeFileSync(file, `#!/bin/sh
for last; do :; done
case "$*" in
  *.webm*) ${broken ? 'exit 1' : 'printf "from the recording" > "$last"'} ;;
  *) while [ "$1" != "-i" ]; do shift; done
     sed -n "s/^file '\\(.*\\)'$/\\1/p" "$2" | sed "s/'\\\\\\\\''/'/g" | while read -r f; do [ -f "$f" ] || exit 1; done || exit 1
     printf "from %s pictures" "$(grep -c ^duration "$2")" > "$last" ;;
esac
`);
  chmodSync(file, 0o755);
  return file;
}

const replay = fc.record({ webm: fc.constantFrom('none', 'good', 'unreadable'), pictures: fc.integer({ min: 0, max: 3 }), claimed: fc.boolean() });

test('e0383ee, 99e2ff4: a Run with a recording or a single screenshot always has a replay to watch', async () => {
  await fc.assert(
    fc.asyncProperty(replay, async ({ webm, pictures, claimed }) => {
      const expected = webm === 'good' ? 'from the recording' : pictures > 0 ? `from ${pictures} pictures` : null;
      const tool = ffmpeg(webm === 'unreadable');
      // One go: what e2e left in the attempt's folder.
      const dir = folder();
      const results = join(dir, '.e2e/qaarmy/run/attempt-1/results');
      mkdirSync(join(results, "it's here"), { recursive: true });
      const shots = Array.from({ length: pictures }, (_, i) => `it's here/shot-${i}.png`);
      for (const [i, s] of shots.entries()) writeFileSync(join(results, s), png(8, 8, i));
      if (webm !== 'none') writeFileSync(join(results, 'video.webm'), 'webm');
      const artifacts = webm === 'none' ? [] : [{ kind: 'video', path: 'video.webm' }];
      writeFileSync(join(results, '../report.json'), JSON.stringify({ run: { results: [{ kind: 'test', attempts: [{ steps: claimed ? shots.map((s) => ({ artifacts: [s] })) : [], artifacts }] }] } }));
      const kept = new WatchedEvidence();
      await new LocalChromiumFarm({ projectDir: dir, evidence: kept, ffmpeg: tool }).collect(webJob(), { signal: new AbortController().signal } as never);
      assert.equal(await kept.text(VIDEO_FILE), expected);
      assert.equal((await kept.text(WEB_RECORDING_FILE)) !== null, webm !== 'none');
      // Step by step: what the session recorded, and the picture after each step.
      const evidence = new WatchedEvidence();
      const { manager } = fakeSessions(folder(), evidence, { ffmpeg: tool, webm: webm === 'none' ? null : 'webm' });
      const handle = await manager.openSession({ job: webJob() });
      for (let i = 0; i < pictures; i++) manager.recordFallbackFrame(handle.sessionId, png(8, 8, i));
      const done = await manager.finalizeSession(handle);
      assert.equal(await evidence.text(VIDEO_FILE), expected);
      assert.equal(done.videoKey !== undefined, expected !== null);
    }),
    { numRuns: 15 },
  );
});

const doctorSays = fc.constantFrom('ok', 'throttled', 'broken');
const reports = {
  ok: { exit: 0, stdout: JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'pass' }] }) },
  throttled: { exit: 2, stdout: JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'fail', code: 'X', message: 'Rate limit exceeded' }] }) },
  broken: { exit: 2, stdout: JSON.stringify({ schemaVersion: 'doctor-1', checks: [{ id: 'model', status: 'fail', code: 'NO_ACCESS', message: 'denied' }] }) },
};

test('e0e8007: Runs that start together share one model check, a good one is remembered, and only throttling is tried again', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(doctorSays, { minLength: 2, maxLength: 2 }), fc.integer({ min: 1, max: 12 }), fc.boolean(), async (says, together, anotherModel) => {
      clearModelPreflightCache();
      let asked = 0;
      const check = (model = 'a') => modelPreflight({
        mobileDir: '/none', env: { QAARMY_AGENT_MODEL: model }, signal: new AbortController().signal, timeoutMs: 5_000, cacheTtlMs: 60_000, retryDelayMs: 0,
        exec: async () => {
          const report = reports[says[Math.min(asked++, 1)]!];
          await new Promise((resolve) => setImmediate(resolve));
          return report;
        },
      });
      const first = await Promise.all(Array.from({ length: together }, () => check()));
      const calls = says[0] === 'throttled' ? 2 : 1;
      assert.equal(asked, calls);
      const good = says[calls - 1] === 'ok';
      for (const answer of first) assert.equal(answer.outcome, good ? 'ok' : 'model-failed');
      await check(anotherModel ? 'b' : 'a');
      assert.equal(asked > calls, anotherModel || !good);
      clearModelPreflightCache();
    }),
    { numRuns: 40 },
  );
});
