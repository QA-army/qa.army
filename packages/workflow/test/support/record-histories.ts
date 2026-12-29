// SPDX-License-Identifier: MIT
// Records the histories in test/histories with the workflows of an earlier runner, so that a replay on this
// checkout proves that Runs which were open during a release still finish.
//
//   node test/support/record-histories.ts <workflows.ts of the earlier runner> <output directory>
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { finding, startHarness } from './pr-check-harness.ts';

const [workflows, out] = process.argv.slice(2);
if (!workflows || !out) throw new Error('usage: record-histories.ts <workflows.ts> <output directory>');
await mkdir(out, { recursive: true });
const harness = await startHarness(resolve(workflows));
const save = async (name: string, workflowId: string) => {
  const history = await harness.client.getHandle(workflowId).fetchHistory();
  // A stack trace holds the paths of the machine that recorded it, and a replay does not read it.
  const kept = JSON.stringify(history, (key, value: unknown) => (key === 'stackTrace' ? undefined : value));
  await writeFile(join(out, `${name}-history.json`), `${kept}\n`);
};
try {
  const goal = (id: string, words: string) => ({ id, goal: words, acceptanceCriteria: ['The order is placed'] });

  // Three findings, and the one that is replayed does not happen again.
  harness.script.findings = { Checkout: [finding('f1', 2, 'Pay does nothing'), finding('f2', 5, 'Uneven spacing'), finding('f3', 1, 'Checkout is down')] };
  await harness.check('prv_findings', { exploreGoals: [goal('g1', 'Checkout works')] });
  await save('pr-check-findings', 'prcheck/prv_findings/1');

  // Two goals whose findings are saved as one Test: the second child cannot start, and the check ends there.
  harness.script.findings = { Checkout: [finding('f1', 2, 'Pay does nothing')], Basket: [finding('f1', 2, 'Pay does nothing')] };
  harness.script.reproTestId = () => 'tst_shared';
  await harness.check('prv_shared', { exploreGoals: [goal('g1', 'Checkout works'), goal('g2', 'Basket works')] }).catch(() => {});
  await save('pr-check-duplicate-child', 'prcheck/prv_shared/1');

  await harness.loseSession('run_session_closed');
  await save('test-run-lost-session', 'run_session_closed');
  console.log('steps run:', harness.stepsRun.join(' '));
} finally {
  await harness.close();
}
