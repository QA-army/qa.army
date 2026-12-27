// SPDX-License-Identifier: MIT
// Property tests for Tier 1 SIM ledger (2dc5cfd) and ScoutCoordinator routePath forwarding (1cfd19d).
import { Clock } from './support/temporal.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import {
  createSimLedger,
  failureFingerprint,
  mergeProblems,
  reconcileAttemptOutcome,
  recordProposedAttempt,
  resolveProblemId,
  scrubSimText,
  selectSimContext,
} from '../../src/fix/sim-ledger.ts';

const { RunScoutWorkflow } = await import('../../src/temporal/scout-coordinator.ts');

const baseProvenance = (testId: string) => ({
  repository: 'org/app',
  test_id: testId,
  test_hash: 'h1',
  pr_number: 42,
  pr_head_sha: 'a'.repeat(40),
  fix_head_sha: null,
  model_id: 'claude-sonnet-5-5',
  domain: 'web' as const,
});

test('2dc5cfd: distinct fingerprints stay isolated even under identical problem names, and PENDING attempts never report predicted checks as missed', () => {
  const idArb = fc.stringMatching(/^[a-z0-9_-]{3,12}$/);
  const labelArb = fc.stringMatching(/^[A-Za-z0-9 ]{3,24}$/).filter((s) => s.trim().length > 0);
  const posArb = fc.integer({ min: 1, max: 20 });
  const predArb = fc.uniqueArray(fc.stringMatching(/^t[0-9]#assert:[0-9]$/), { minLength: 1, maxLength: 5 });

  fc.assert(
    fc.property(idArb, idArb, posArb, posArb, labelArb, predArb, (t1, t2, p1, p2, sharedName, predicted) => {
      fc.pre(t1 !== t2 || p1 !== p2);
      const fp1 = failureFingerprint({ testId: t1, assertionPosition: p1, assertionTitle: sharedName });
      const fp2 = failureFingerprint({ testId: t2, assertionPosition: p2, assertionTitle: sharedName });
      assert.notEqual(fp1, fp2);

      let doc = createSimLedger({ repository: 'org/app' });
      doc = recordProposedAttempt(doc, {
        attempt_id: 'att-1',
        fingerprint: fp1,
        problem_name: sharedName,
        job_id: 'j1',
        claim_id: 'c1',
        accepted: true,
        outcome: 'PENDING',
        what: 'Try fix 1',
        files: ['src/a.ts'],
        predicted,
        provenance: baseProvenance(t1),
        recorded_at: '2026-12-07T00:00:00.000Z',
      });
      // Distinct fingerprint with identical problem_name must open a separate problem entry.
      doc = recordProposedAttempt(doc, {
        attempt_id: 'att-2',
        fingerprint: fp2,
        problem_name: sharedName,
        job_id: 'j2',
        claim_id: 'c2',
        accepted: true,
        outcome: 'VERIFICATION_FAILED',
        what: 'Try fix 2',
        files: ['src/b.ts'],
        predicted,
        provenance: baseProvenance(t2),
        recorded_at: '2026-12-07T00:01:00.000Z',
      });

      assert.equal(doc.problems.length, 2);
      const pending = doc.problems[0]!.attempts[0]!;
      assert.deepEqual(pending.missed, [], 'unevaluated PENDING attempt must not mark predicted checks as missed');
      assert.equal(pending.observed_at, null);
      const failed = doc.problems[1]!.attempts[0]!;
      assert.deepEqual(failed.missed, [...predicted].sort());

      // Reconciling a PENDING attempt updates its outcome and missed checks cleanly.
      const reconciled = reconcileAttemptOutcome(doc, {
        attempt_id: 'att-1',
        outcome: 'VERIFIED',
        observed_fixed: predicted,
        observed_at: '2026-12-07T00:02:00.000Z',
      });
      assert.equal(reconciled.problems[0]!.attempts[0]!.outcome, 'VERIFIED');
      assert.deepEqual(reconciled.problems[0]!.attempts[0]!.missed, []);
    }),
  );
});

test('2dc5cfd: merging problems preserves alias resolution and fingerprint lookups across arbitrary merge chains', () => {
  fc.assert(
    fc.property(fc.integer({ min: 2, max: 6 }), fc.array(fc.tuple(fc.nat(10), fc.nat(10)), { minLength: 1, maxLength: 8 }), (count, pairs) => {
      let doc = createSimLedger({ repository: 'org/app' });
      const fps: string[] = [];
      for (let i = 0; i < count; i++) {
        const fp = failureFingerprint({ testId: `t-${i}`, assertionPosition: i + 1, assertionTitle: `Assertion ${i}` });
        fps.push(fp);
        doc = recordProposedAttempt(doc, {
          attempt_id: `att-${i}`,
          fingerprint: fp,
          problem_name: `Problem ${i}`,
          job_id: `j-${i}`,
          claim_id: `c-${i}`,
          accepted: true,
          outcome: 'VERIFICATION_FAILED',
          what: `Attempt ${i}`,
          files: [`src/f${i}.ts`],
          predicted: [`t-${i}#assert:${i + 1}`],
          provenance: baseProvenance(`t-${i}`),
          recorded_at: `2026-12-07T00:0${i}:00.000Z`,
        });
      }
      const initialIds = doc.problems.map((p) => p.id);
      for (const [a, b] of pairs) {
        const fromId = initialIds[a % initialIds.length]!;
        const intoId = initialIds[b % initialIds.length]!;
        doc = mergeProblems(doc, fromId, intoId);
      }

      const activeIds = new Set(doc.problems.map((p) => p.id));
      for (const id of initialIds) {
        const resolved = resolveProblemId(doc, id);
        assert.ok(activeIds.has(resolved), `${id} resolved to non-active ${resolved}`);
      }
      // Every original fingerprint still matches its merged problem in selectSimContext and new attempts.
      for (const fp of fps) {
        const ctx = selectSimContext(doc, { fingerprint: fp });
        assert.equal(ctx.length, 1, `merged fingerprint ${fp} must still be found`);
      }
      const beforeCount = doc.problems.length;
      const appended = recordProposedAttempt(doc, {
        attempt_id: 'att-after-merge',
        fingerprint: fps[0]!,
        problem_name: 'After merge',
        job_id: 'j-after',
        claim_id: 'c-after',
        accepted: true,
        outcome: 'PENDING',
        what: 'Follow-up',
        files: ['src/f0.ts'],
        predicted: ['t-0#assert:1'],
        provenance: baseProvenance('t-0'),
        recorded_at: '2026-12-07T01:00:00.000Z',
      });
      assert.equal(appended.problems.length, beforeCount, 'recording against a merged fingerprint must reuse the merged problem');
    }),
    { numRuns: 50 },
  );
});

test('2dc5cfd: scrubSimText strips secrets and respects maxLen', () => {
  const token = fc.stringMatching(/^[A-Za-z0-9_-]{14,28}$/);
  const limit = fc.integer({ min: 20, max: 300 });
  fc.assert(
    fc.property(token, limit, (tok, maxLen) => {
      const secret = `sk-${tok}`;
      const scrubbed = scrubSimText(`Failed with Bearer ${tok} and ${secret} ?token=${tok}`, maxLen);
      assert.ok(scrubbed.length <= maxLen);
      assert.ok(!scrubbed.includes(tok));
      assert.ok(!scrubbed.includes(secret));
    }),
  );
});

test('1cfd19d: RunScoutWorkflow forwards routePath as startRoute whenever startRoute is omitted', async () => {
  const route = fc.constantFrom('/checkout', '/billing/plans', '/settings/team', '/projects/:uuid');
  const startRoute = fc.option(route, { nil: undefined });
  const routePath = fc.option(route, { nil: undefined });

  await fc.assert(
    fc.asyncProperty(startRoute, routePath, async (explicitStart, fallbackRoute) => {
      const seen: { args: unknown[] }[] = [];
      await new Clock().run(
        () =>
          RunScoutWorkflow({
            signalId: 'sig-1',
            workspaceId: 'w1',
            projectId: 'p1',
            targetUrl: 'https://app.example/',
            surface: 'web',
            message: 'Investigate error',
            ...(explicitStart ? { startRoute: explicitStart } : {}),
            ...(fallbackRoute ? { routePath: fallbackRoute } : {}),
          }),
        {
          activities: {},
          child: (_type, opts) => {
            seen.push({ args: opts.args });
            return {
              ended: 'finished',
              summary: 'ok',
              stepsCompleted: 1,
              findings: [],
              screensPlaced: 1,
              newScreens: 0,
            };
          },
        },
      );
      assert.equal(seen.length, 1);
      const childInput = seen[0]!.args[0] as { startRoute?: string };
      assert.equal(childInput.startRoute, explicitStart ?? fallbackRoute);
    }),
    { numRuns: 30 },
  );
});
