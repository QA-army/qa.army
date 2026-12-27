// Bugs where a Mac that could not run a Test said it had passed, or was switched off under one.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { MacosHermesEngine } from '../../src/runner/macos/engine.ts';
import { webJob } from './support/session.ts';
// @ts-expect-error plain JavaScript
import { isDrainRequested } from '../../../../apps/worker/service.js';
// @ts-expect-error plain JavaScript
import { runGracefulShutoff } from '../../../../infra/macos/graceful-shutoff.mjs';

const runners = ['e2e', 'midscene', 'hermes'] as const;
const root = mkdtempSync(join(tmpdir(), 'qa-macos-properties-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

async function runOnMac(runner: (typeof runners)[number], executors: Partial<Record<(typeof runners)[number], () => Promise<unknown>>>) {
  let swept = 0;
  const engine = new MacosHermesEngine({
    workDir: root,
    farm: { name: 'mac', preflight: async () => {}, prepare: async () => ({ sessionId: 's', target: 'desktop', device: { provider: 'Mac mini', name: 'mac', os: 'macOS', kind: 'real' }, appRef: 'a', env: {}, release: async () => {} }), collect: async () => {}, sweep: async () => void swept++, scrubEnv: (env: object) => env } as never,
    ...Object.fromEntries(Object.entries(executors).map(([name, run]) => [`${name}Executor`, run])),
  });
  const ended = await engine
    .execute(webJob({ platform: 'desktop', runner, desktopTarget: { profileId: 'desktop-macos-arm64' } } as never), { attempt: 1, signal: new AbortController().signal, onStepResult: async () => {}, record: async () => {} } as never)
    .then(({ output }) => (output as { result: string }).result, (e: Error & { code?: string }) => e.code);
  return { ended, swept };
}

const says = (verdict: string) => async () => ({ verdict });

test('151c098: a Mac without the runner a Test asks for never passes it, whatever else is set up', async () => {
  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...runners), fc.uniqueArray(fc.constantFrom(...runners)), fc.constantFrom('PASS', 'PASSED', 'FAILED'), async (asked, set, verdict) => {
      const { ended, swept } = await runOnMac(asked, Object.fromEntries(set.map((r) => [r, says(r === asked ? verdict : 'PASSED')])));
      assert.equal(ended, !set.includes(asked) ? 'MACOS_EXECUTOR_UNCONFIGURED' : verdict === 'FAILED' ? 'FAILED' : 'PASS');
      assert.ok(swept > 0);
    }),
  );
});

test('151c098: a Run on a Mac passes only when its runner says it passed', { todo: 'MacosHermesEngine reads every verdict but FAILED as PASS, and runMacosDesktopRun reads none at all as PASSED' }, async () => {
  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...runners), fc.constantFrom('BLOCKED', undefined), async (runner, verdict) => {
      const { ended } = await runOnMac(runner, { [runner]: async () => (verdict ? { verdict } : {}) });
      assert.notEqual(ended, 'PASS');
    }),
  );
});

test('151c098: a Mac is switched off only when its Runs have ended or had all the time they were promised, and nothing is left open', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.integer({ min: 1, max: 120 }), { maxLength: 4 }), fc.integer({ min: 0, max: 100 }), fc.constantFrom('sleep', 'shutdown'), async (lasts, grace, action) => {
      const stateDir = mkdtempSync(join(root, 'state-'));
      const active = join(stateDir, 'active-runs');
      mkdirSync(active);
      for (const i of lasts.keys()) writeFileSync(join(active, `run-${i}.json`), '{}');
      const did: string[] = [];
      let now = 0;
      await runGracefulShutoff({
        action, graceMs: grace * 1_000, pollIntervalMs: 1_000, stateDir, nowMs: () => now,
        execFileFn: async (command: string, args: string[]) => void (command === 'launchctl' || did.push(`${command} ${args[0]}`)),
        forceStop: async () => void did.push('kill'),
        sweepFn: async () => (did.push('sweep'), { closureStatus: 'verified', swept: 0, unverified: 0 }),
        sleepFn: async (ms: number) => {
          now += ms;
          assert.ok(isDrainRequested(stateDir), 'the worker is told to take no more work');
          for (const [i, seconds] of lasts.entries()) if (now >= seconds * 1_000) rmSync(join(active, `run-${i}.json`), { force: true });
        },
      });
      const longest = Math.max(0, ...lasts);
      assert.deepEqual(did, [...(longest > grace ? ['kill'] : []), 'sweep', action === 'sleep' ? 'pmset sleepnow' : 'shutdown -h']);
      assert.ok(now <= grace * 1_000);
      if (longest <= grace) assert.equal(now, longest * 1_000);
      assert.ok(isDrainRequested(stateDir));
    }),
    { numRuns: 40 },
  );
});

test('151c098: launchd restarts the worker unless the very file that asks it to drain is there', () => {
  const plist = readFileSync(new URL('../../../../infra/macos/com.qa-army.macos-runner.plist', import.meta.url), 'utf8');
  const stateDir = /<key>QA_ARMY_MACOS_STATE_DIR<\/key>\s*<string>([^<]+)</.exec(plist)![1]!;
  const [, file, wanted] = /<key>PathState<\/key>\s*<dict>\s*<key>([^<]+)<\/key>\s*<(true|false)\/>/.exec(plist)!;
  assert.equal(wanted, 'false');
  // The same file under a folder of the test's own is what the worker looks at.
  const own = mkdtempSync(join(root, 'drain-'));
  assert.equal(isDrainRequested(own), false);
  assert.ok(file!.startsWith(`${stateDir}/`));
  writeFileSync(join(own, file!.slice(stateDir.length + 1)), '');
  assert.equal(isDrainRequested(own), true);
  assert.ok(!existsSync(join(own, 'active-runs')));
});
