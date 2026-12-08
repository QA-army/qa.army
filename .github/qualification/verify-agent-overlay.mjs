// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const [dir, proof] = process.argv.slice(2);
const source = path => pathToFileURL(join(process.cwd(), path)).href;
const { agentTool } = await import(source('apps/cli/verify-agent-stdio.mjs'));
const api = 'http://127.0.0.1:4400';
const env = { PATH:process.env.PATH, HOME:dir, QA_ARMY_PR_JOB:process.env.QA_ARMY_PR_JOB, QA_ARMY_API:api };
const candidate = JSON.parse(await readFile(join(dir,'build.json')));
const args = ['apps/cli/pr-diff.mjs','--pr','catalog#1','--diff',join(dir,'change.patch'),'--coverage',join(dir,'coverage.json'),'--candidate',join(dir,'build.json')];
// An agent-style client: list the applicable Tests, submit, follow each Run to its
// verdict over the same stdio MCP server, then fetch the evidence and receipt.
const tool = async (name, args) => {
  const reply = await agentTool(env, name, args);
  assert.ok(!reply.isError, name + ' failed on the Compose overlay.');
  return JSON.parse(reply.content[0].text);
};
const inspected = await tool('inspect_current_diff');
assert.equal(inspected.revision, candidate.revision);
assert.deepEqual(inspected.tests.map(t => t.id), ['release-checklist']);
const result = await agentTool(env,'test_current_diff');
assert.ok(!result.isError, 'The local MCP submission failed on the Compose overlay.');
const submitted = JSON.parse(result.content[0].text);
const cli = extra => JSON.parse(execFileSync(process.execPath,[...args,...extra],{env,encoding:'utf8'}));
assert.deepEqual(cli([]), submitted);
const { deliveryId } = cli(['--prepare',process.env.QA_ARMY_PR_CONTEXT_DIR]);
const response = await fetch(api+'/v1/workspaces/local/projects/sample-app/pr-diff-runs',{
  method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({deliveryId})
});
assert.equal(response.status,202);
assert.deepEqual(await response.json(),submitted);
assert.deepEqual(submitted.runs.map(item=>item.kind),['regression','dynamic']);
const runs = [];
for (const row of submitted.runs) {
  const url = api + row.runPath;
  let followed;
  for (let i=0;i<300;i++) {
    followed = await tool('read_diff_run', { runId: row.runId });
    if (followed.receiptState==='available') break;
    await delay(500);
  }
  assert.equal(followed.state,'passed');
  assert.equal(api + followed.receiptPath, url + '/receipt');
  const bytes = Buffer.from(await (await fetch(url+'/receipt')).arrayBuffer());
  const receipt = JSON.parse(bytes);
  assert.equal(receipt.admission.candidate.revision, candidate.revision);
  assert.equal(receipt.admission.candidate.artifactDigest, candidate.artifactDigest);
  assert.equal(receipt.cleanup,'complete');
  const lifecycle = receipt.evidence.find(item => item.id === 'local-browser-lease');
  assert.ok(lifecycle);
  assert.equal(lifecycle.attemptId, receipt.attemptId);
  assert.deepEqual(receipt.evidence.filter(item => item !== lifecycle).map(item => item.kind).sort(), ['screenshot','trace','trace','transcript','video']);
  const saved = join(dir, 'agent-' + row.runId);
  await mkdir(join(saved, 'evidence'), { recursive: true });
  await writeFile(join(saved, 'receipt.json'), bytes);
  for (const item of receipt.evidence) {
    const res = await fetch(url+'/evidence/'+item.id);
    assert.equal(res.status,200);
    const artifact = Buffer.from(await res.arrayBuffer());
    await writeFile(join(saved, 'evidence', item.file), artifact);
    assert.equal(createHash('sha256').update(artifact).digest('hex'),item.sha256);
    if (item.id === 'local-browser-lease') {
      const record = JSON.parse(artifact);
      assert.equal(record.route.provider, 'local-chromium');
      assert.equal(record.closure.status, 'verified');
      assert.equal(record.health.dropped, false);
    }
  }
  const offline = JSON.parse(execFileSync(process.execPath, ['packages/receipt/cli.js', '--receipt', join(saved, 'receipt.json'),
    '--evidence', join(saved, 'evidence'), '--revision', candidate.revision, '--artifact-digest', candidate.artifactDigest], { encoding: 'utf8' }));
  assert.equal(offline.integrity, 'verified');
  runs.push({kind:row.kind,runId:row.runId,attemptId:row.attemptId,verdict:receipt.verdict,receiptSha256:createHash('sha256').update(bytes).digest('hex')});
}
await writeFile(join(proof,'agent-overlay.json'), JSON.stringify({sourceRevision:process.env.CANDIDATE_SHA, fixtureSha:candidate.revision,artifactDigest:candidate.artifactDigest,contextMount:'read-only',agentJourney:['inspect_current_diff','test_current_diff','read_diff_run','evidence','receipt'],listedTests:inspected.tests,firstAdmission:'stdio MCP',redeliveries:['CLI','HTTP'],runs},null,2));
