// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const { chromium } = createRequire(join(process.cwd(), 'package.json'))('playwright');
const stage = process.argv[2];
const ui = process.env.QA_ARMY_UI || 'http://127.0.0.1:4300';
const project = `${ui}/v1/workspaces/local/projects/sample-app`;
const receipt = await readFile('/proof/run/receipt.json');
const { runId, admission, attemptId } = JSON.parse(receipt);
assert.equal(admission.engine.adapter.name, 'e2e');
assert.equal(admission.spend.units, 0);
assert.equal(admission.testAccountId, undefined);
const response = await fetch(`${project}/runs/${runId}/receipt`);
assert.equal(response.status, 200);
assert.deepEqual(Buffer.from(await response.arrayBuffer()), receipt);
const memories = await (await fetch(`${project}/memory`)).json();
const memory = memories.find(m => m.id === 'release-vocabulary' && m.revision === 1);
assert.equal(memory.state, 'approved');
assert.equal(memory.sources[0].digest, admission.candidate.artifactDigest);
assert.deepEqual(admission.memoryRevisions, [{ id: memory.id, revision: 1 }]);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1350, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${ui}/workspace`);
  await page.getByRole('heading', { name: 'Local workspace' }).waitFor();
  const pages = page.getByRole('navigation', { name: 'Project pages' });
  await pages.waitFor();
  assert.deepEqual(await pages.getByRole('link').allTextContents(), ['All Projects', 'Flows', 'Test Accounts', 'Memory', 'Integrations']);
  await pages.getByRole('link', { name: 'Test Accounts' }).click();
  await page.getByRole('heading', { name: 'Test Accounts', exact: true }).waitFor();
  await pages.getByRole('link', { name: 'Memory' }).click();
  await page.getByText('Approved · revision 1', { exact: true }).waitFor();
  await pages.getByRole('link', { name: 'Flows' }).click();
  await page.getByRole('heading', { name: 'Test Groups' }).waitFor();
  await page.getByRole('link', { name: /Latest Run.*Passed/i }).click();
  assert.equal(new URL(page.url()).pathname, '/run/' + runId);
  const detail = page.getByRole('dialog', {name: 'Run detail'});
  await detail.getByRole('heading', { name: 'Release checklist is green' }).waitFor();
  const divider = page.getByRole('separator', { name: 'Resize transcript column and media column' });
  assert.equal(await divider.getAttribute('aria-valuenow'), '45');
  await divider.press('ArrowRight');
  assert.equal(await divider.getAttribute('aria-valuenow'), '47');
  await divider.press('ArrowLeft');
  assert.equal(await divider.getAttribute('aria-valuenow'), '45');
  await page.waitForFunction(() => document.querySelector('img')?.naturalWidth === 1280);
  await page.getByRole('button', { name: 'Check in this browser' }).click();
  await page.getByText('The receipt is consistent with this Run and the evidence this server serves.').waitFor();
  const decoded = await page.locator('video').first().evaluate(async video => {
    video.muted = true;
    const frame = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Video frame timed out')), 10000);
      video.requestVideoFrameCallback(() => { clearTimeout(timeout); resolve([video.videoWidth, video.videoHeight]); });
    });
    await video.play();
    return frame;
  });
  assert.deepEqual(decoded, [800, 450]);
  await page.screenshot({ path: `/proof/${stage}.png`, fullPage: true });
  await page.reload();
  await detail.getByRole('heading', { name: 'Release checklist is green' }).waitFor();
  assert.match(await detail.innerText(), /1 passed/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('region', { name: 'Live View and replay', exact: true }).locator('video').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: `/proof/${stage}-mobile.png`, fullPage: true });
  assert.deepEqual(errors, []);
  const evidence = page.getByRole('region', { name: 'Evidence', exact: true });
  const logFiles = ['step-1-transcript.txt', 'local-browser-lease.txt'];
  for (const name of logFiles) {
    const item = JSON.parse(receipt).evidence.find(row => row.file === name);
    assert.equal(item.attemptId, attemptId);
    const stored = await readFile('/proof/run/evidence/'+name);
    assert.equal(createHash('sha256').update(stored).digest('hex'),item.sha256);
    await evidence.getByRole('button', {name:new RegExp(name.replaceAll('.', '[.]'))}).click();
    await page.waitForFunction(value => document.querySelector('.viewer__text')?.textContent === value, stored.toString('utf8'));
    if (name === 'local-browser-lease.txt') {
      const lease = JSON.parse(stored);
      assert.equal(lease.route.provider, 'local-chromium');
      assert.equal(lease.closure.status, 'verified');
      assert.equal(lease.health.dropped, false);
    }
  }
  const result = { logFiles, stage, runId, attemptId, revision: admission.candidate.revision, receiptSha256: createHash('sha256').update(receipt).digest('hex'), decoded, memoryRevision: memory.revision, adapter: admission.engine.adapter.name, localSpendUnits: admission.spend.units, testAccountSelected: false, keyboardSplit: [45, 47, 45], mobileWidth: 390 };
  await writeFile(`/proof/${stage}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
