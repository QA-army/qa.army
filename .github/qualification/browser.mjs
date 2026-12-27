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
  assert.deepEqual(await pages.getByRole('link').allTextContents(), ['Overview', 'Bugs', 'Test Accounts', 'Memory']);
  await pages.getByRole('link', { name: 'Bugs' }).click();
  await page.getByRole('region', { name: 'Project Bugs' }).waitFor();
  await pages.getByRole('link', { name: 'Test Accounts' }).click();
  await page.getByRole('heading', { name: 'Test Accounts', exact: true }).waitFor();
  await pages.getByRole('link', { name: 'Memory' }).click();
  await page.getByText('Approved · revision 1', { exact: true }).waitFor();
  await pages.getByRole('link', { name: 'Overview' }).click();
  await page.getByText('release-vocabulary · revision 1').waitFor();
  await page.getByRole('link', { name: 'Runs of this Test' }).click();
  await page.locator(`a[href="/run/${runId}"]`).first().click();
  await page.getByRole('heading', { name: 'Release checklist is green' }).waitFor();
  // The Run opens as a modal surface over the Workspace with its verdict, summary and diagnostics.
  const run = page.getByRole('dialog', { name: 'Release checklist is green · Run' });
  await run.waitFor();
  await run.getByRole('region', { name: 'Run result summary' }).waitFor();
  await run.getByRole('tab', { name: /^Run facts/ }).waitFor();
  const divider = page.getByRole('separator', { name: 'Resize transcript and browser columns' });
  assert.equal(await divider.getAttribute('aria-valuenow'), '45');
  await divider.press('ArrowRight');
  assert.equal(await divider.getAttribute('aria-valuenow'), '47');
  await divider.press('ArrowLeft');
  assert.equal(await divider.getAttribute('aria-valuenow'), '45');
  await page.waitForFunction(() => document.querySelector('img')?.naturalWidth === 1280);
  // The receipt is one line until it is opened.
  await run.locator('summary').filter({ hasText: /^\s*Receipt/ }).click();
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
  // A step's replay offset seeks the replay to that step without changing the verdict.
  const seekButton = run.getByRole('button', { name: /^Go to \d+:\d\d$/ }).first();
  await seekButton.waitFor();
  const runJson = await (await fetch(`${ui}/v1/workspaces/local/projects/sample-app/runs/${runId}`)).json();
  const offsetMs = runJson.steps.find(step => step.sequence === 1)?.replayOffsetMs;
  assert(Number.isFinite(offsetMs) && offsetMs >= 0, 'Step 1 has no replay offset');
  await page.locator('video').first().evaluate(video => { video.pause(); video.currentTime = Math.max(0, video.duration - 0.05); });
  await seekButton.click();
  await page.waitForFunction(ms => Math.abs(document.querySelector('video').currentTime - ms / 1000) < 0.25, offsetMs);
  const seek = { step: 1, offsetMs, currentTime: await page.locator('video').first().evaluate(video => video.currentTime) };
  await page.screenshot({ path: `/proof/${stage}.png`, fullPage: true });
  await page.reload();
  await page.getByRole('heading', { name: 'Release checklist is green' }).waitFor();
  assert.match(await page.locator('main').innerText(), /Passed\s+1\b/i);
  assert.match(await page.locator('main').innerText(), /1 steps/i);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('region', { name: 'Recording display', exact: true }).locator('video').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: `/proof/${stage}-mobile.png`, fullPage: true });
  // Close returns to the Test in its Workspace and leaves the Run as it is.
  await page.getByRole('button', { name: 'Close Run' }).click();
  await page.waitForURL(url => url.pathname === '/workspace' && url.searchParams.has('test'));
  assert.deepEqual(errors, []);
  // OpenDeviceRouter's local Chromium lease belongs to this attempt and closed verified.
  const leaseItem = JSON.parse(receipt).evidence.find(row => row.file === 'local-browser-lease.txt');
  assert.equal(leaseItem?.attemptId, attemptId);
  const leaseBytes = await readFile('/proof/run/evidence/local-browser-lease.txt');
  assert.equal(createHash('sha256').update(leaseBytes).digest('hex'), leaseItem.sha256);
  const lease = JSON.parse(leaseBytes);
  assert.equal(lease.route.provider, 'local-chromium');
  assert.equal(lease.closure.status, 'verified');
  assert.equal(lease.health.dropped, false);
  const result = { stage, runId, attemptId, revision: admission.candidate.revision, receiptSha256: createHash('sha256').update(receipt).digest('hex'), decoded, memoryRevision: memory.revision, keyboardSplit: [45, 47, 45], mobileWidth: 390, seek };
  await writeFile(`/proof/${stage}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
