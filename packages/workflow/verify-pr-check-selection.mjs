// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildRegressionPickerPrompt,
  parseRegressionPickerResponse,
  scoreRegressionCandidatesDeterministically,
  selectRegressionCandidatesWithLlm,
} from './dist/temporal/pr-check-selection.js';

const savedTests = Array.from({ length: 50 }, (_, idx) => ({
  testId: `tst_${String(idx + 1).padStart(2, '0')}`,
  revision: 'rev_1',
  name: `Journey ${idx + 1}`,
  description: idx === 41 ? 'Verifies billing settings save and reload.' : undefined,
  priority: idx < 15 ? 'P0' : 'P1',
  rank: idx + 1,
  routes: [`/route-${idx + 1}`],
  boundFiles: idx === 41 ? ['src/features/billing/BillingForm.tsx'] : [],
  alreadyHeld: idx < 15,
}));

// 1. Diff-matched test must beat 15 alreadyHeld tests when requestedRegressionCount > 0.
const det = scoreRegressionCandidatesDeterministically({
  savedTests,
  changedPaths: ['src/features/billing/BillingForm.tsx'],
  impactedRoutes: ['/route-42'],
  requestedRegressionCount: 5,
});
assert.equal(det.selected.length, 5);
assert.equal(det.selected[0]?.testId, 'tst_42');

// 2. requestedRegressionCount === 0 preserves held tests in mode 'held'.
const held = await selectRegressionCandidatesWithLlm({
  savedTests,
  changedPaths: ['src/features/billing/BillingForm.tsx'],
  impactedRoutes: [],
  requestedRegressionCount: 0,
});
assert.equal(held.mode, 'held');
assert.equal(held.selectedRegression.length, 15);

// 3. Prompt builder + JSON response parser (including markdown fence stripping and garbage rejection).
const prompt = buildRegressionPickerPrompt({
  changedPaths: ['src/features/billing/BillingForm.tsx'],
  impactedRoutes: ['/billing'],
  requestedCount: 5,
  candidates: [savedTests[41]],
});
assert.ok(prompt.user.includes('tst_42'));
assert.ok(prompt.user.includes('Verifies billing settings save and reload.'));
const parsedFenced = parseRegressionPickerResponse(
  '```json\n{"selectedTestIds":["tst_42","tst_01"],"rationale":"Matches billing diff."}\n```',
);
assert.deepEqual(parsedFenced, {
  selectedTestIds: ['tst_42', 'tst_01'],
  rationale: 'Matches billing diff.',
});
assert.equal(parseRegressionPickerResponse('not json at all'), null);

// 4. LLM picker filters hallucinated IDs, deduplicates, tops up deterministically, and falls back on error.
const llmResult = await selectRegressionCandidatesWithLlm({
  savedTests,
  changedPaths: ['src/features/billing/BillingForm.tsx'],
  impactedRoutes: ['/route-42'],
  requestedRegressionCount: 5,
  llmPick: async (req) => {
    assert.equal(req.requestedCount, 5);
    assert.equal(req.candidates.length, 50);
    return {
      selectedTestIds: ['tst_42', 'tst_hallucinated', 'tst_30', 'tst_25', 'tst_42'],
      rationale: 'Picked billing test and related flows.',
    };
  },
});
assert.equal(llmResult.mode, 'decision-model');
assert.deepEqual(llmResult.selectedRegression.map((t) => t.testId).slice(0, 3), ['tst_42', 'tst_30', 'tst_25']);
assert.equal(llmResult.selectedRegression.length, 5);

const fallbackResult = await selectRegressionCandidatesWithLlm({
  savedTests,
  changedPaths: ['src/features/billing/BillingForm.tsx'],
  impactedRoutes: ['/route-42'],
  requestedRegressionCount: 5,
  llmPick: async () => {
    throw new Error('rate limited');
  },
});
assert.equal(fallbackResult.mode, 'deterministic-fallback');
assert.equal(fallbackResult.selectedRegression.length, 5);
assert.equal(fallbackResult.selectedRegression[0]?.testId, 'tst_42');

// 5. CLI smoke test (--llm off).
const tmp = await mkdtemp(join(tmpdir(), 'qa-army-select-'));
try {
  const diffPath = join(tmp, 'changes.patch');
  const testsPath = join(tmp, 'tests.json');
  await writeFile(
    diffPath,
    'diff --git a/src/features/billing/BillingForm.tsx b/src/features/billing/BillingForm.tsx\n--- a/src/features/billing/BillingForm.tsx\n+++ b/src/features/billing/BillingForm.tsx\n@@ -1 +1 @@\n-old\n+new\n',
  );
  await writeFile(testsPath, JSON.stringify(savedTests));
  const cliPath = resolve(import.meta.dirname, '../../apps/cli/select-regression.mjs');
  const out = JSON.parse(
    execFileSync(
      process.execPath,
      [cliPath, '--diff', diffPath, '--tests', testsPath, '--count', '5', '--routes', '/route-42', '--llm', 'off'],
      { encoding: 'utf8' },
    ),
  );
  assert.equal(out.mode, 'deterministic-fallback');
  assert.equal(out.changedPathsCount, 1);
  assert.equal(out.candidatesCount, 50);
  assert.equal(out.selected.length, 5);
  assert.equal(out.selected[0]?.testId, 'tst_42');
} finally {
  await rm(tmp, { recursive: true, force: true });
}

console.log('Intelligent regression selection (pure helper, LLM picker, CLI) verified.');
