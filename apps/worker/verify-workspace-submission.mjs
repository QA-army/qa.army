// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { chromium } from "playwright";
import { preview } from "vite";
import { verifyReceiptBytes } from "@qa-army/receipt";
import { createApiServer } from "../api/http.mjs";
import { openStore } from "../api/store.mjs";
import { runWorker } from "./service.js";

const address = process.env.QA_ARMY_E2E_TEMPORAL_ADDRESS;
if (!/^127\.0\.0\.1:\d+$/.test(address ?? "")) throw new Error("Set a loopback QA_ARMY_E2E_TEMPORAL_ADDRESS.");
const keep = process.env.QA_ARMY_E2E_ARTIFACT_DIR;
const hash = value => createHash("sha256").update(value).digest("hex");
const html = "<!doctype html><html><title>Stock</title><body><h1>Stockroom</h1><p>Inventory is available</p></body></html>";
const changedHtml = html.replace("Stockroom</h1>", "Backorder</h1>");
let servedHtml = html;
const revision = execFileSync("git", ["rev-parse","HEAD"], {cwd:fileURLToPath(new URL("../../",import.meta.url)),encoding:"utf8"}).trim();
const servers = [];
async function serve(server) {
  servers.push(server); await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  return "http://127.0.0.1:"+server.address().port;
}
async function call(url, method="GET", data) {
  const response=await fetch(url,{method,...(data && {headers:{"content-type":"application/json"},body:JSON.stringify(data)})});
  assert.ok(response.ok, method+" "+new URL(url).pathname+" "+response.status);return response.json();
}
async function retain(name,value) { if(keep) await writeFile(join(keep,name),value); }
const store=await openStore({pglite:new PGlite()});
const signal=new AbortController();
let worker,ui,chrome;
const opened=Promise.withResolvers(), allow=Promise.withResolvers();
try {
  if(keep)await mkdir(keep,{recursive:true});
  const target=await serve(createServer(async (req,res)=>{
    if(req.url!=="/"){res.writeHead(404).end();return;}
    opened.resolve();await allow.promise;res.writeHead(200,{"content-type":"text/html"}).end(servedHtml);
  }));
  const workspace="local", project="stock";
  const api=await serve(createApiServer({store,workspaceId:workspace}));
  const scope=api+"/v1/workspaces/"+workspace+"/projects/"+project;
  await call(api+"/v1/workspaces/"+workspace,"PUT",{id:workspace,name:"Local QA"});
  await call(scope,"PUT",{id:project,workspaceId:workspace,name:"Stockroom",origin:target});
  process.env.QA_ARMY_API_URL=api;
  const root=fileURLToPath(new URL("../ui/",import.meta.url));
  ui=await preview({root,configFile:join(root,"vite.config.ts"),preview:{host:"127.0.0.1",port:0}});
  const origin="http://127.0.0.1:"+ui.httpServer.address().port;
  chrome=await chromium.launch();
  const page=await chrome.newPage({viewport:{width:1360,height:900}});
  page.setDefaultTimeout(30000);
  await page.goto(origin+"/workspace?workspace=local&project=stock");
  const groupsNav=page.getByRole("navigation",{name:"Test Groups",exact:true});
  await groupsNav.getByRole("link",{name:/^Default 0$/}).waitFor();
  await page.getByRole("button",{name:"New group",exact:true}).click();
  await page.getByLabel("Group name",{exact:true}).fill("Inventory checks");
  await page.getByRole("button",{name:"Create group",exact:true}).click();
  const inventoryGroup=groupsNav.getByRole("link",{name:/^Inventory checks 0$/});
  await inventoryGroup.waitFor();
  const groups=await call(scope+"/test-groups");
  const group=groups.find(g=>g.name==="Inventory checks"), defaultGroup=groups.find(g=>g.isDefault);
  assert.equal(new URL(page.url()).searchParams.get("group"),group.id);
  await page.getByRole("button",{name:"New Test",exact:true}).click();
  await page.getByLabel("Test name",{exact:true}).fill("Inventory availability");
  await page.getByLabel("Page URL",{exact:true}).fill(target+"/");
  await page.getByLabel("Observed page text",{exact:true}).fill("Inventory is available");
  const assignmentPath = "**/tests/*/group";
  await page.route(assignmentPath, async route => {
    const assigned = await route.fetch();
    assert.equal(assigned.status(), 200);
    return route.abort("connectionreset");
  }, {times:1});
  await page.getByRole("button",{name:"Save Test",exact:true}).click();
  await page.getByRole("button",{name:"Retry save",exact:true}).waitFor();
  const [pendingTest] = await call(scope+"/tests");
  await page.reload();
  await page.getByRole("button",{name:"Retry save",exact:true}).click();
  await page.getByRole("heading",{name:"Inventory availability",exact:true}).waitFor();
  const [saved]=await call(scope+"/tests");assert.equal(saved.name,"Inventory availability");
  assert.equal(saved.id,pendingTest.id);assert.equal((await call(scope+"/tests")).length,1);
  assert.equal(saved.steps[0].source.digest,hash("Inventory is available"));
  const testUrl=page.url();
  assert.equal(new URL(testUrl).searchParams.get("group"),group.id);
  assert.equal((await call(scope+"/test-groups")).find(g=>g.id===group.id).testIds[0],saved.id);
  await page.getByRole("button",{name:"Run Test",exact:true}).click();
  await page.getByLabel("Git revision",{exact:true}).fill(revision);
  await page.getByLabel("Artifact SHA-256",{exact:true}).fill(hash(html));
  await page.getByLabel("Preview URL",{exact:true}).fill(target+"/");
  const requests=[], responseIds=[];
  await page.route("**/v1/workspaces/local/projects/stock/runs",async route=>{
    if(route.request().method()!=="POST")return route.continue();
    requests.push(route.request().postDataJSON());
    const response=await route.fetch();assert.equal(response.status(),202);
    responseIds.push((await response.json()).runId);
    if(requests.length===1)return route.abort("connectionreset");
    return route.fulfill({response});
  });
  await page.getByRole("button",{name:"Start Run",exact:true}).dblclick();
  await page.getByRole("button",{name:"Retry submission",exact:true}).waitFor();
  assert.equal(requests.length,1);
  await call(scope+"/tests/"+saved.id+"/versions/2","PUT",{...saved, revision:2});
  await page.reload();
  await page.getByRole("button",{name:"Retry submission",exact:true}).click();
  await page.waitForURL("**/run/*");
  assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage).filter(k=>k.startsWith("qa-army-run/"))),[]);
  const runs=await call(scope+"/runs");assert.equal(runs.length,1);const [run]=runs;
  assert.equal(run.state,"queued");assert.deepEqual(requests[0],requests[1]);
  assert.deepEqual(responseIds,[run.runId,run.runId]);assert.ok(page.url().endsWith("/run/"+run.runId));
  await page.getByText("Execution Transcript",{exact:true}).waitFor();
  if(keep)await page.screenshot({path:join(keep,"queued.png")});
  worker=runWorker({store,address,taskQueue:"workspace-submit-"+randomUUID(),signal:signal.signal});
  await Promise.race([opened.promise,worker]);
  await page.reload();await page.getByText("Execution Transcript",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Stop Test"}).or(page.getByText("RUNNING",{exact:true}).first()).first().waitFor();
  if(keep)await page.screenshot({path:join(keep,"executing.png")});
  allow.resolve();
  await page.locator(".step-outcome--passed").waitFor();
  await page.reload();await page.locator(".step-outcome--passed").waitFor();
  const replay = page.locator("video").first();
  await replay.waitFor();
  await page.waitForFunction(() => {const video=document.querySelector("video");return video && video.readyState>=1 && video.videoWidth>0;});
  const replayGeometry = await replay.evaluate(video => [video.videoWidth,video.videoHeight]);
  assert.deepEqual(replayGeometry,[800,450]);
  const canonical=await call(scope+"/runs/"+run.runId);
  const receipt=await call(scope+"/runs/"+run.runId+"/receipt");
  const files=new Map();
  for(const e of receipt.evidence){
    const reply=await fetch(scope+"/runs/"+run.runId+"/evidence/"+e.id);
    assert.ok(reply.ok);const bytes=Buffer.from(await reply.arrayBuffer());files.set(e.file,bytes);await retain(e.file,bytes);
  }
  const lease = JSON.parse(files.get("local-browser-lease.txt"));
  assert.equal(lease.route.provider, "local-chromium");
  assert.equal(lease.closure.status, "verified");
  assert.deepEqual(receipt.evidence.filter(e => e.id !== "local-browser-lease").map(e=>e.kind).sort(),["screenshot","trace","trace","transcript","video"]);
  assert.equal(verifyReceiptBytes(receipt,{revision,artifactDigest:hash(html),previewUrl:target+"/"},files).integrity,"verified");
  const events=await call(scope+"/runs/"+run.runId+"/events");
  if(keep)await page.screenshot({path:join(keep,"passed.png")});
  await page.goto(testUrl);
  await page.getByRole("link",{name:/Latest Run.*Passed/i}).waitFor();
  // A second saved Test checks a different observation on the same initial app.
  await groupsNav.getByRole("link",{name:/^Default 0$/}).click();
  await page.getByText("No saved Tests in this group.",{exact:true}).waitFor();
  await page.getByRole("button",{name:"New Test",exact:true}).click();
  await page.getByLabel("Test name",{exact:true}).fill("Stockroom heading");
  await page.getByLabel("Page URL",{exact:true}).fill(target+"/");
  await page.getByLabel("Observed page text",{exact:true}).fill("Stockroom");
  await page.getByRole("button",{name:"Save Test",exact:true}).click();
  await page.getByRole("heading",{name:"Stockroom heading",exact:true}).waitFor();
  const second=(await call(scope+"/tests")).find(t=>t.name==="Stockroom heading");
  const otherScope=api+"/v1/workspaces/local/projects/elsewhere";
  await call(otherScope,"PUT",{id:"elsewhere",workspaceId:"local",name:"Second Project",origin:target});
  const [foreignGroup]=await call(otherScope+"/test-groups");
  const moveUrl=scope+"/tests/"+second.id+"/group";
  const wrong=await fetch(moveUrl,{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({previousGroupId:defaultGroup.id,previousRevision:1,groupId:foreignGroup.id})});
  assert.equal(wrong.status,404);
  const otherWorkspace=await fetch(api+"/v1/workspaces/foreign/projects/stock/test-groups");assert.equal(otherWorkspace.status,404);
  await page.locator("li.test").filter({has:page.getByRole("heading",{name:"Stockroom heading",exact:true})}).getByText("Test details",{exact:true}).click();
  await page.getByRole("combobox",{name:"Test Group for Stockroom heading",exact:true}).selectOption(group.id);
  await groupsNav.getByRole("link",{name:/^Inventory checks 2$/}).click();
  await page.reload();
  const secondRow=page.locator("li.test").filter({has:page.getByRole("heading",{name:"Stockroom heading",exact:true})});
  await secondRow.getByRole("button",{name:"Run Test",exact:true}).click();
  servedHtml=changedHtml;
  await secondRow.getByLabel("Artifact SHA-256",{exact:true}).fill(hash(changedHtml));
  await secondRow.getByRole("button",{name:"Start Run",exact:true}).click();
  await page.waitForURL("**/run/*");await page.locator(".step-outcome--failed").waitFor();
  // The Run page shows the failed step before the Run finalizes its evidence and receipt.
  const redId=page.url().split("/").at(-1);
  let redReport=await call(scope+"/runs/"+redId);
  for(let i=0;i<150&&["queued","running"].includes(redReport.state);i++){await new Promise(r=>setTimeout(r,200));redReport=await call(scope+"/runs/"+redId);}
  assert.equal(redReport.admission.testId,second.id);assert.equal(redReport.state,"failed");
  await page.getByRole("navigation",{name:"Breadcrumb"}).getByRole("link",{name:"Stockroom heading"}).click();
  assert.equal(new URL(page.url()).searchParams.get("group"),group.id);
  await page.reload();
  await secondRow.getByRole("link",{name:/Latest Run.*Failed/i}).waitFor();
  await page.locator("li.test").filter({has:page.getByRole("heading",{name:"Inventory availability",exact:true})}).getByRole("link",{name:/Latest Run.*Passed/i}).waitFor();
  const finalGroups=await call(scope+"/test-groups");
  assert.deepEqual(finalGroups.find(g=>g.id===group.id).testIds.sort(),[saved.id,second.id].sort());
  // A delayed move must not win after the Test moved away and returned.
  const originalMove = {previousGroupId:defaultGroup.id, previousRevision:1, groupId:group.id};
  await call(moveUrl, "PUT", originalMove);
  await call(moveUrl, "PUT", {previousGroupId:group.id, previousRevision:2, groupId:defaultGroup.id});
  const staleMove = await fetch(moveUrl, {method:"PUT", headers:{"content-type":"application/json"}, body:JSON.stringify(originalMove)});
  assert.equal(staleMove.status, 409);
  const refreshed = (await call(scope+"/test-groups")).find(item=>item.id===defaultGroup.id);
  assert.equal(refreshed.membershipRevisions[second.id], 3);
  await call(moveUrl, "PUT", {...originalMove, previousRevision:3});
  const groupEvidence={delayedMoveStatus:staleMove.status, groupId:group.id,assignedTests:[saved.id,second.id],foreignProjectAssignmentRejected:wrong.status,foreignWorkspaceRead:otherWorkspace.status,
    latestChecks:{[saved.id]:{runId:run.runId,state:"passed"},[second.id]:{runId:redId,state:redReport.state}},immutableRevisions:(await call(scope+"/tests")).length};
  await retain("groups.json",JSON.stringify(groupEvidence,null,2));
  if(keep){
    await page.screenshot({path:join(keep,"workspace.png"),fullPage:true});
    await page.locator('[aria-labelledby="tests-heading"]').screenshot({path:join(keep,"group-verdicts.png")});
  }
  const failedReceipt=await call(scope+"/runs/"+redId+"/receipt");assert.equal(failedReceipt.verdict,"failed");
  const failedFiles = new Map();
  for(const e of failedReceipt.evidence){
    const response=await fetch(scope+"/runs/"+redId+"/evidence/"+e.id);assert.ok(response.ok);
    const bytes=Buffer.from(await response.arrayBuffer());failedFiles.set(e.file,bytes);
    await retain("red-"+e.file,bytes);
  }
  assert.equal(verifyReceiptBytes(failedReceipt,{revision,artifactDigest:hash(changedHtml),previewUrl:target+"/"},failedFiles).integrity,"verified");
  await retain("red-receipt.json",JSON.stringify(failedReceipt,null,2));
  await retain("receipt.json",JSON.stringify(receipt,null,2));
  const report={runId:run.runId,attemptId:run.attemptId,revision,artifactDigest:hash(html),testId:saved.id,testRevision:saved.revision,
    sameRunAfterLostAcknowledgementAndRefresh:true,requestsForFirstTest:requests.filter(a=>a.testId===saved.id).length,runsForFirstTest:(await call(scope+"/runs")).filter(r=>r.admission.testId===saved.id).length,
    workflow:canonical.admission.engine.name,adapter:canonical.admission.engine.adapter.name,
    states:["queued","running",canonical.state],runPath:"/run/"+run.runId,replayGeometry,events:events.map(e=>e.type),
    step:receipt.steps[0].status,evidence:receipt.evidence.map(e=>({kind:e.kind,sha256:e.sha256})),cleanup:receipt.cleanup,offlineReceipt:"verified"};
  await retain("journey.json",JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{
  allow.resolve();signal.abort();await worker;await chrome?.close();await ui?.close();
  for(const server of servers)await new Promise(resolve=>server.close(resolve));await store.close();
}
