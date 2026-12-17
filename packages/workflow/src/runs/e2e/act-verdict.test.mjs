import assert from 'node:assert/strict';
import test from 'node:test';
import { correctActPassed } from './act-verdict.mjs';

/** The five taps from run_5fd651e5ee75435dbb291059772e235a step "Click once on Open project". */
const OPEN_PROJECT_TAPS = ['n78009', 'n84009', 'n93009', 'n102009', 'n111009'].map((id) => ({
  outcome: `[tap] tap #${id} failed: LOCATOR_NOT_FOUND: the target node left the screen before the action reached it`,
}));

test('agent.act does not pass when every tap failed or no action ran', () => {
  const openProject = correctActPassed(
    'act',
    { status: 'passed', summary: 'I clicked on "Open project" for the app.qa.army project.' },
    OPEN_PROJECT_TAPS,
  );
  assert.deepEqual(openProject, { status: 'failed', summary: 'No action in this step succeeded.' });

  // run_1ad34fe5c43f408393fcba59c8be3936: agent.act "click All projects", five LOCATOR_NOT_FOUND taps, no navigation.
  const allProjects = correctActPassed('act', { status: 'passed', summary: 'Clicked All projects.' }, OPEN_PROJECT_TAPS);
  assert.equal(allProjects.status, 'failed');

  assert.equal(correctActPassed('act', { status: 'passed', summary: 'Done.' }, []).status, 'failed');
});

test('a passed act that succeeded, and a non-act verdict, stay passed', () => {
  const succeeded = { status: 'passed', summary: 'Opened the project.' };
  assert.equal(
    correctActPassed('act', succeeded, [{ outcome: '[tap] Tapped #n12 "Open project"' }]),
    succeeded,
  );
  const asserted = { status: 'passed', summary: 'The heading is there.' };
  assert.equal(correctActPassed('assert', asserted, []), asserted);
});
