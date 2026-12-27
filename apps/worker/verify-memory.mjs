// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
//
// Run after building the UI with the Project Memory tab. Start a local Temporal dev server first.
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Client, Connection } from "@temporalio/client";
import { PGlite } from "@electric-sql/pglite";
import { chromium } from "playwright";
import { preview } from "vite";
import { createApiServer } from "@qa-army/api";
import { openStore } from "@qa-army/api/store";
import { runWorker } from "./service.js";

const skills = process.argv.includes("--skills");
const out = process.env.QA_ARMY_MEMORY_OUT;
if (out) await mkdir(out, { recursive: true });
const workspaceId = "memory-workshop", projectId = "catalog", testId = "catalog-availability";
const projectPath = "/v1/workspaces/" + workspaceId + "/projects/" + projectId;
const fixture = await readFile(new URL("../../docs/quickstart/sample-app/index.html", import.meta.url));
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", cwd: fileURLToPath(new URL("../..", import.meta.url)) }).trim();
const sha = (data) => createHash("sha256").update(data).digest("hex");
const sourceText = "All checks passed";
const baseFact = skills ? "Read the <output> label before comparing the result." : "The checklist shows the completion result.";
const correctedFact = "The checklist displays All checks passed when it is complete.";
const target = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }); res.end(fixture);
});
async function listen(server) {
  server.listen(0,"127.0.0.1"); await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}
async function stop(server) {
  if (!server?.listening) return;
  const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed;
}
const targetOrigin = await listen(target);
const store = await openStore({ pglite: new PGlite() });
const apiServer = createApiServer({ store, workspaceId });
const apiBase = await listen(apiServer);
const controller = new AbortController();
const taskQueue = "qa-memory-" + randomUUID();
const address = process.env.TEMPORAL_ADDRESS || "127.0.0.1:7233";
const worker = runWorker({ store, address, taskQueue, signal: controller.signal, dispatchInterval: 100 });
let workerFailure;
worker.catch((e) => { workerFailure = e; });
let vite, browser, temporal;
async function api(method, path, data, expected = 200) {
  const response = await fetch(apiBase + path, { method, headers: data ? { "content-type": "application/json" } : {}, body: data ? JSON.stringify(data) : undefined });
  const result = await response.json();
  assert.equal(response.status, expected, method + " " + path + ": " + JSON.stringify(result));
  return result;
}
const testPath = (n) => projectPath + "/tests/" + testId + "/versions/" + n;
const runPath = (id) => projectPath + "/runs/" + id;
async function finish(admission) {
  const run = await api("POST", projectPath + "/runs", admission, 202);
  const expires = Date.now() + 90000;
  while (Date.now() < expires) {
    if (workerFailure) throw workerFailure;
    const live = await api("GET", runPath(run.runId));
    if (["passed","failed","error","cancelled"].includes(live.state)) {
      assert.equal(live.state, "passed", JSON.stringify(live.steps));
      assert.equal(live.cleanupState, "complete");
      assert(live.evidence.some((e) => e.kind === "screenshot"));
      const receipt = await api("GET", runPath(run.runId) + "/receipt");
      assert.deepEqual(receipt.admission.memoryRevisions, admission.memoryRevisions);
      return live;
    }
    await delay(150);
  }
  throw Error("Timed out waiting for Run " + run.runId);
}
try {
  await api("PUT","/v1/workspaces/" + workspaceId,{ id: workspaceId, name: "Memory workshop" });
  await api("PUT",projectPath,{ id: projectId, workspaceId, name: "Demo catalog", origin: targetOrigin });
  const source = { url: targetOrigin + "/", excerpt: sourceText, digest: sha(fixture), observedAt: new Date().toISOString() };
  const test = await api("PUT", testPath(1), { id: testId, projectId, workspaceId, revision: 1, name: "Check catalog", contextDigest: sha(JSON.stringify(source)), memoryRevisions: [],
    steps: [{ id: "availability", label: "Read the result", url: source.url, expectedText: sourceText, source }] });
  const [engine] = (await api("GET","/v1/engines")).filter((e) => e.adapter.name === "e2e");
  const admission = (t, key) => ({ projectId, workspaceId, idempotencyKey: key, testId, testRevision: t.revision, contextDigest: t.contextDigest, memoryRevisions: t.memoryRevisions,
    engine, spend: { unit: "run", units: 0, reservationId: "local" }, candidate: { revision, artifactDigest: sha(fixture), previewUrl: source.url } });
  const sourceRun = await finish(admission(test, "source-run"));
  vite = await preview({ root: fileURLToPath(new URL("../ui/", import.meta.url)), preview: { host: "127.0.0.1", port: 0, proxy: { "/v1": { target: apiBase, changeOrigin: false } } } });
  const uiBase = vite.resolvedUrls.local[0];
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(new URL("/workspace?workspace=" + workspaceId + "&project=" + projectId, uiBase).href);
  const tab = page.getByRole("tab",{name:"Memory",exact:true}).or(page.getByRole("button",{name:"Memory",exact:true})).or(page.getByRole("link",{name:"Memory",exact:true}));
  await tab.click();
  const eligible = () => api("GET", projectPath + "/memory/eligible-skills");
  if (skills) {
    const request = { id: "checklist-skill", runId: sourceRun.runId, text: baseFact };
    const intake = projectPath + "/memory/skill-proposals";
    await api("POST", intake, { ...request, state: "approved" }, 422);
    await api("POST", intake.replace("/projects/catalog/", "/projects/other/"), request, 404);
    const submitted = await api("POST", intake, request);
    assert.deepEqual(await api("POST", intake, request), submitted);
    const direct = { ...submitted, id: "unreviewed-skill", state: "approved" };
    await api("PUT", projectPath + "/memory/unreviewed-skill/versions/1", direct, 409);
    await api("POST", intake,{ ...request, text: "Different generated content with the same proposal ID" },409);
    assert.equal(submitted.kind, "hermes_skill");
    assert.equal(submitted.state, "proposed");
    assert.deepEqual(await eligible(), []);
    await page.getByRole("link", {name:"Skill review", exact:true}).click();
    await page.reload();
    await page.getByText(baseFact, {exact:true}).waitFor();
    assert.equal(await page.locator(".skill-text output").count(), 0);
    await page.getByText("Source Test " + testId + " · revision 1", {exact:true}).click();
    await page.getByRole("link", {name:"Source Run " + sourceRun.runId}).waitFor();
  } else {
    await page.getByLabel("Proposed fact").fill(baseFact);
    await page.getByLabel("Source Test").selectOption(testId + "/1");
    await page.getByLabel("Source Run").selectOption(sourceRun.runId);
    await page.getByRole("button",{name:"Propose fact"}).click();
    await page.getByText("Proposal saved for review.",{exact:true}).waitFor();
  }
  const [proposal] = await api("GET", projectPath + "/memory");
  assert.deepEqual(proposal.provenance, {testId,testRevision:1,runId:sourceRun.runId, ...(skills ? {attemptId:sourceRun.attemptId} : {})});
  const versions = projectPath + "/memory/" + proposal.id + "/versions/";
  await api("PUT",versions + "2",{ ...proposal, revision: 2, state: "approved", text: "Changed during approval" },422);
  await api("PUT",versions + "3",{ ...proposal, revision: 3 },409);
  const candidateTest = { ...test, id: "review-control", memoryRevisions: [{id:proposal.id,revision:1}] };
  await api("PUT", projectPath + "/tests/review-control/versions/1", candidateTest);
  await api("POST", projectPath + "/runs", {...admission(candidateTest,"unapproved"),testId:"review-control"},409);
  const badSource = { ...proposal, id: "provenance-control", provenance: { ...proposal.provenance, testId:"review-control",testRevision:1,runId:sourceRun.runId } };
  await api("PUT",projectPath + "/memory/provenance-control/versions/1",badSource,422);
  await page.getByRole("button",{name:"Approve revision"}).click();
  await page.getByText("Revision approved.",{exact:true}).waitFor();
  if (skills) {
    const other = "/v1/workspaces/" + workspaceId + "/projects/other";
    await api("PUT", other, {id:"other", workspaceId, name:"Second Project", origin:targetOrigin});
    assert.deepEqual(await api("GET", other + "/memory/eligible-skills"), []);
    assert.deepEqual(await api("GET", other + "/memory"), []);
    await api("GET", other + "/runs/" + sourceRun.runId, undefined, 404);
    await api("GET", projectPath.replace(workspaceId, "other-workspace") + "/memory/eligible-skills", undefined, 404);
    const [approved] = await eligible();
    assert.deepEqual([approved.id, approved.revision, approved.text], [proposal.id, 2, baseFact]);
    await api("PUT", versions + "3",{...approved, revision:3, text:"Unreviewed change"},409);
    await api("PUT", versions + "3",{...approved, revision:3, kind:undefined, state:"proposed"},409);
  }
  await page.getByLabel(skills ? "Test for approved skills" : "Test for approved facts").selectOption(testId);
  await page.getByRole("button",{name:"Pin approved revision 2 to Test"}).click();
  await page.getByText(/Saved Check catalog revision 2/).waitFor();
  const testVersion = async (n) => (await api("GET",projectPath+"/tests")).find((t) => t.id===testId && t.revision===n);
  const original = await testVersion(2);
  const first = await finish(admission(original,"first-supply"));
  assert.equal(first.suppliedMemory[0].text,baseFact);
  if (skills) assert.deepEqual(first.suppliedMemory, await eligible());
  await page.getByRole("button",{name:skills ? "Correct skill" : "Correct fact"}).click();
  await page.getByLabel(skills ? "Corrected skill" : "Corrected fact").fill(correctedFact);
  await page.getByRole("button",{name:"Submit correction"}).click();
  await page.getByText("Correction saved for review.",{exact:true}).waitFor();
  if (skills) assert.deepEqual(await eligible(), first.suppliedMemory);
  await page.getByRole("button",{name:"Approve revision"}).click();
  await page.getByText("Revision approved.",{exact:true}).waitFor();
  await api("POST",projectPath+"/runs",admission(original,"stale-pin"),409);
  await page.getByRole("button",{name:"Pin approved revision 4 to Test"}).click();
  await page.getByText(/Saved Check catalog revision 3/).waitFor();
  const current = await testVersion(3);
  const second = await finish(admission(current,"second-supply"));
  assert.equal(second.suppliedMemory[0].text,correctedFact);
  if (skills) assert.deepEqual(await eligible(), second.suppliedMemory);
  await page.getByRole("button",{name:skills ? "Archive skill" : "Archive fact"}).click();
  await page.getByText("Archived for future Runs.",{exact:true}).waitFor();
  if (skills) {
    assert.deepEqual(await eligible(), []);
    await api("PUT", versions + "6", {...proposal, revision:6},409);
  }
  await api("POST",projectPath+"/runs",admission(current,"archived-pin"),409);
  await page.getByText("Revision history (5)",{exact:true}).click();
  await page.getByRole("link",{name:"Supplied to Run "+first.runId}).waitFor();
  await page.getByRole("link",{name:"Supplied to Run "+second.runId}).waitFor();
  if (out) await page.screenshot({path:join(out,"project-memory.png"),fullPage:true});
  await page.getByRole("link",{name:"Supplied to Run "+first.runId}).click();
  await page.reload();
  await page.locator("summary").filter({hasText:"Facts linked to this Run"}).click();
  await page.getByText(baseFact,{exact:false}).waitFor();
  assert.equal(await page.getByText(correctedFact,{exact:true}).count(),0);
  if (out) await page.screenshot({path:join(out,"original-run.png"),fullPage:true});
  assert.deepEqual((await api("GET",runPath(first.runId))).suppliedMemory,first.suppliedMemory);
  temporal = await Connection.connect({address});
  const historyClient = new Client({connection: temporal});
  const workflowId = "qa-army/"+first.runId+"/"+first.attemptId;
  const workflow = (await historyClient.workflow.getHandle(workflowId).describe()).type;
  assert.equal(workflow, "testRunWorkflow");
  const evidence = {status:"passed", kind: proposal.kind ?? "fact", provenance: proposal.provenance,candidateRevision:revision,store:"PGlite",workflow,workflowId,taskQueue,sourceRunId:sourceRun.runId,
    projectId,workspaceId,testId,memoryId:proposal.id,original:{runId:first.runId,attemptId:first.attemptId,pin:first.admission.memoryRevisions,state:first.state},
    corrected:{runId:second.runId,attemptId:second.attemptId,pin:second.admission.memoryRevisions,state:second.state},
    explicitlyDenied:["modified approval","stale revision write","unrelated source Run","unapproved revision","superseded pin","archived pin"],assertions:["two real browser Runs received distinct approved revisions","refresh preserved original Run after archival","Test and Run provenance resolved in Project scope"]};
  console.log(JSON.stringify(evidence,null,2));
  if(out) await writeFile(join(out,"journey.json"),JSON.stringify(evidence,null,2)+"\n");
} finally {
  await temporal?.close();
  await browser?.close();
  if(vite) await stop(vite.httpServer);
  controller.abort();
  await worker.catch(() => {});
  await stop(apiServer); await store.close(); await stop(target);
}
