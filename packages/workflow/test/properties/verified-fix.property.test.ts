// Bugs where a fix was judged by the wrong assertion, or its history said something that never happened.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { createLocalFixCloud, type LocalFixCloudDeps, LocalFixWallet } from '../../src/fix/local-fix-cloud.ts';
import { createSimLedger, FileSimLedger, mergeProblems, type RecordProposedAttemptInput, recordProposedAttempt, resolveProblemId, selectSimContext, type SimLedgerDocument } from '../../src/fix/sim-ledger.ts';
import { verifiedFixPolicy } from '../../src/fix/verified-fix.ts';
import { MemoryEvidenceStore } from '../../src/runs/evidence.ts';
import { STEPS_FILE } from '../../src/runs/steps.ts';
import type { Store } from '../../src/store/store.ts';
import type { AssertionResult } from '../../src/temporal/pr-check.ts';
import { createPrCheckActivities } from '../../src/temporal/pr-check-activities.ts';

const root = mkdtempSync(join(tmpdir(), 'qa-fix-properties-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
const folder = () => mkdtempSync(join(root, 'case-'));

const title = fc.constantFrom('The total shows', 'The title shows', 'The list shows');
const steps = fc.array(fc.record({ type: fc.constantFrom('act' as const, 'assert' as const), title, disabled: fc.boolean() }), { minLength: 1, maxLength: 10 });
const verdict = fc.constantFrom('PASSED' as const, 'FAILED' as const);

test('ca359ce: every saved assertion reads its own judged row, however many share its title', async () => {
  await fc.assert(
    fc.asyncProperty(steps, fc.array(verdict, { minLength: 10, maxLength: 10 }), fc.nat(10), async (saved, verdicts, reached) => {
      // The Run judged the enabled steps in order and may have stopped before the last.
      const ran = saved.flatMap((s, at) => (s.disabled ? [] : [{ ...s, at }])).slice(0, reached);
      const rows = ran.map(({ type, title: name, at }, i) => ({
        position: i + 1, type: type === 'assert' ? 'ASSERT' : 'ACT', command: type, title: name, summary: '', status: verdicts[at], startedAtMs: null,
        durationMs: 0, activities: [], screenshot: `step-${at}.png`, failureScreenshot: null, evidence: [],
      }));
      const evidence = new MemoryEvidenceStore();
      await evidence.put('team', 'run', STEPS_FILE, new TextEncoder().encode(JSON.stringify({ version: 1, flow: 'f', steps: rows })), { mediaType: 'application/json' });
      const store = { getRun: async () => ({ id: 'run', teamId: 'team', status: 'completed', input: { steps: structuredClone(saved) }, output: { result: 'FAILED' } }) } as unknown as Store;
      const read = await createPrCheckActivities({ store, evidence }).readPrCheckRun({ teamId: 'team', runId: 'run', testId: 't', childEnded: 'completed' });
      const expected = saved.flatMap((s, at) => (s.type === 'assert' && !s.disabled ? [{ at, ran: ran.some((r) => r.at === at) }] : []));
      assert.deepEqual(
        read.assertions!.map((a) => [a.position, a.stepId, a.status, a.judgedFrame]),
        expected.map(({ at, ran: did }) => [at, `position:${at}`, did ? verdicts[at] : 'NOT_RUN', did ? `step-${at}.png` : null]),
      );
    }),
  );
});

/** A fix job as far as its verification Run, for the assertion at `position` of a Test with these steps. */
async function verifying(saved: { type: 'act' | 'assert'; title: string }[], position: number) {
  const dir = folder();
  const run = { id: 'run', teamId: 'team', status: 'completed', input: { steps: saved }, output: { result: 'FAILED' } };
  const pr = { repository: 'org/app', repositoryId: 'r1', number: 1, headRef: 'topic', baseSha: 'base', headSha: 'head', state: 'open' as const, fork: false };
  const simLedger = new FileSimLedger(join(dir, 'sim.json'), { workspace_id: 'w', project_id: 'r1' });
  const cloud = createLocalFixCloud({
    dir, pr, simLedger,
    store: { getRun: async () => run } as unknown as Store,
    publisher: {
      pullRequest: () => ({ ...pr, baseRef: 'base', changedPaths: ['src/a.ts'] }),
      readFiles: (_: string, paths: string[]) => new Map(paths.map((p) => [p, 'before\n'])),
      pushFix: () => ({ sha: 'fixed' }),
    } as unknown as LocalFixCloudDeps['publisher'],
    wallet: new LocalFixWallet(join(dir, 'wallet.json'), 'w', 20),
    workspace: { id: 'w', slug: 'w', ownerActorId: 'owner', optedIn: true },
    resolveFixTarget: async () => ({ url: 'https://fix.example' }),
    soldier: {} as LocalFixCloudDeps['soldier'],
    appOrigin: 'https://app.example',
  });
  const asked = await cloud.requestVerifiedFix({
    key: 'k', actorId: 'owner',
    check: { teamId: 'team', projectId: 'prj', repo: 'org/app', prNumber: 1, headSha: 'head', previewUrl: 'https://pr.example', verificationId: 'v', attempt: 1 },
    failed: { testId: 't', revision: '1', runId: 'run', assertion: saved[position]!.title, position },
  });
  if ('refused' in asked) return { refused: asked.refused };
  const ref = { jobId: asked.jobId, actorId: 'owner' };
  const claimed = await cloud.checkpointVerifiedFix(ref);
  assert.ok(claimed.state === 'PATCH');
  await cloud.proposePatch(claimed.claim, { patch: { files: [{ path: 'src/a.ts', content: 'after\n' }] }, rationale: 'r', model_id: 'm' });
  await cloud.checkpointVerifiedFix(ref);
  await cloud.checkpointVerifiedFix(ref);
  const job = () => cloud.jobs()[asked.jobId]!;
  assert.equal(job().state, 'VERIFYING');
  return { cloud, ref, job, attempts: () => simLedger.read().problems.flatMap((p) => p.attempts) };
}

const judged = fc.record({ status: fc.constantFrom('PASSED', 'FAILED', 'NOT_RUN'), evaluated: fc.boolean(), judgedFrame: fc.option(fc.constant('f.png')) });
const asserts = fc.array(fc.record({ type: fc.constantFrom('act' as const, 'assert' as const, 'assert' as const), title }), { minLength: 1, maxLength: 5 });

test('70dbf0a, 0973777: a fix counts only when the very assertion that failed passes, and only a judged miss is kept as a miss', async () => {
  await fc.assert(
    fc.asyncProperty(asserts, fc.nat(), fc.array(judged, { minLength: 5, maxLength: 5 }), fc.boolean(), async (saved, pick, results, rightRun) => {
      const position = pick % saved.length;
      const fix = await verifying(saved, position);
      if (saved[position]!.type !== 'assert') return assert.equal(fix.refused, 'ASSERTION_NOT_IN_TEST');
      assert.ok(fix.cloud);
      const assertions = saved.flatMap((s, i) => (s.type === 'assert' ? [{ title: s.title, position: i, ...results[i]! }] : [])) as AssertionResult[];
      const own = results[position]!;
      const isJudged = rightRun && own.evaluated && own.judgedFrame !== null;
      const passes = isJudged && own.status === 'PASSED';
      const { state } = await fix.cloud.observeFixVerification({ ...fix.ref, runId: rightRun ? fix.job().verification_run_id : 'another', item: { status: 'PASSED', assertions } });
      assert.equal(state, passes ? 'VERIFIED' : 'UNVERIFIED');
      const [attempt] = fix.attempts();
      assert.deepEqual([attempt!.fixed.length, attempt!.missed.length, attempt!.total], [passes ? 1 : 0, isJudged && !passes ? 1 : 0, isJudged ? 1 : 0]);
    }),
    { numRuns: 40 },
  );
});

test('25819a4: whatever order a fix job is retried in, it is charged once and its units are never lost', () => {
  const op = fc.record({ job: fc.nat(2), do: fc.constantFrom('reserve', 'bind', 'settle', 'release') });
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 16 }), fc.array(op, { maxLength: 24 }), (opening, ops) => {
      const wallet = new LocalFixWallet(join(folder(), 'wallet.json'), 'w', opening);
      for (const { job: n, do: what } of ops) {
        const job = { id: `fix_${n}`, workspace_id: 'w', failed_run_id: 'run' } as never;
        if (what === 'bind') wallet.bind(job, 'verification');
        else if (what === 'settle') wallet.settle(job, 'draft');
        else wallet[what as 'reserve' | 'release'](job);
        const { available, consumed, holds } = wallet.snapshot();
        const held = Object.values(holds).filter((h) => h.state === 'RESERVED').reduce((sum, h) => sum + h.units, 0);
        assert.ok(available >= 0);
        assert.equal(available + consumed + held, opening);
        assert.equal(consumed, Object.values(holds).filter((h) => h.state === 'CONSUMED').length * verifiedFixPolicy.units);
      }
    }),
    { numRuns: 40 },
  );
});

let nextAttempt = 0;
const attemptOn = (fingerprint: string, name: string): RecordProposedAttemptInput => ({
  attempt_id: `a${++nextAttempt}`, fingerprint, problem_name: name, job_id: 'j', claim_id: null, accepted: true, outcome: 'PENDING', what: 'w', files: [], predicted: ['p'],
  provenance: { repository: 'r', test_id: fingerprint, test_hash: 'h', pr_number: 1, pr_head_sha: 's', fix_head_sha: null, model_id: null, domain: 'd' },
  recorded_at: `2026-12-01T00:00:${String(nextAttempt % 60).padStart(2, '0')}Z`,
});

test('0973777: two failures never share a history because their names match, and a merged one is still found by either', () => {
  const fingerprint = fc.constantFrom('f1', 'f2', 'f3', 'f4');
  const op = fc.oneof(
    fc.record({ record: fingerprint, name: title }),
    fc.record({ from: fc.nat(3), into: fc.nat(3) }),
  );
  fc.assert(
    fc.property(fc.array(op, { maxLength: 20 }), (ops) => {
      let doc: SimLedgerDocument = createSimLedger({ workspace_id: 'w', project_id: 'p' });
      // What belongs together: the fingerprints that were merged, and how many attempts each group has.
      let groups: { of: Set<string>; attempts: number }[] = [];
      const idOf = (f: string) => doc.problems.find((p) => [p.fingerprint, ...(p.fingerprints ?? [])].includes(f))?.id;
      for (const o of ops) {
        if ('record' in o) {
          doc = recordProposedAttempt(doc, attemptOn(o.record, o.name));
          const group = groups.find((g) => g.of.has(o.record));
          if (group) group.attempts++;
          else groups.push({ of: new Set([o.record]), attempts: 1 });
          continue;
        }
        const [a, b] = [groups[o.from], groups[o.into]];
        if (!a || !b || a === b) continue;
        const gone = idOf([...a.of][0]!)!;
        const kept = idOf([...b.of][0]!)!;
        doc = mergeProblems(doc, gone, kept);
        assert.equal(resolveProblemId(doc, gone), kept);
        groups = groups.filter((g) => g !== a);
        for (const f of a.of) b.of.add(f);
        b.attempts += a.attempts;
      }
      assert.equal(doc.problems.length, groups.length);
      for (const g of groups) for (const f of g.of) {
        const [found, ...rest] = selectSimContext(doc, { fingerprint: f, maxAttemptsPerProblem: 99, maxChars: 1e6 });
        assert.equal(rest.length, 0);
        assert.equal(found?.attempts.length, g.attempts);
      }
    }),
  );
});
