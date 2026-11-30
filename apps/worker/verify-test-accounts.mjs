// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { Client, Connection } from "@temporalio/client";
import { chromium } from "playwright";
import { preview } from "vite";
import { createApiServer } from "../api/http.mjs";
import { openStore } from "../api/store.mjs";
import { verifyReceiptBytes } from "@qa-army/receipt";
import { exerciseAccountDiff } from "../cli/verify-account-diff.mjs";
import { runWorker } from "./service.js";

const address = process.env.QA_ARMY_E2E_TEMPORAL_ADDRESS;
if (!/^127\.0\.0\.1:\d+$/.test(address ?? "")) throw new Error("Set a loopback QA_ARMY_E2E_TEMPORAL_ADDRESS.");
const fixtureRoot = await mkdtemp(join(tmpdir(), "qa-account-"));
const retained = process.env.QA_ARMY_E2E_ARTIFACT_DIR;
if (retained) await mkdir(retained, { recursive: true, mode: 0o700 });
const username = "user-" + randomUUID();
const password = "secret-" + randomUUID();
const session = randomUUID();
const protectedValues = [username, password, session];
const safe = value => !protectedValues.some(s => String(value).includes(s));
const schema = await openStore({ pglite: new PGlite() });
const stop = new AbortController();
const resources = [];
const originalStore = process.env.QA_ARMY_TEST_ACCOUNT_SECRETS_DIR;
let work, workerError, apiserver, server, ui, baseline, chrome, temporal;
let foreignRequests = 0, posts = 0, authenticatedPages = 0;
const reviewedHtml = "<!doctype html><html><head><title>Members</title></head><body><h1>Signed into staging</h1><p>Private orders are ready</p></body></html>";
let servedHtml = reviewedHtml;
const turn = randomUUID();
const digest = text => createHash("sha256").update(text).digest("hex");
async function serve(server) {
  resources.push(server);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}
async function request(method, url, expected, value) {
  const res = await fetch(url, { method, ...(value === undefined ? {} : {
    headers: { "content-type": "application/json" }, body: JSON.stringify(value),
  }) });
  const text = await res.text();
  assert.ok(safe(text), "Credentials in API response");
  assert.equal(res.status, expected, method + " " + new URL(url).pathname + " " + res.status);
  return JSON.parse(text);
}
async function waitFor(read, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (workerError) throw workerError;
    const result = await read();
    if (result) return result;
    await delay(150);
  }
  throw new Error("Timed out waiting for account witness.");
}
async function retain(name, bytes) {
  if (retained) await writeFile(join(retained,name),bytes,{mode:0o600});
}
try {
  const secretsDirectory = join(fixtureRoot, "secrets");
  await mkdir(secretsDirectory, { mode: 0o700 });
  process.env.QA_ARMY_TEST_ACCOUNT_SECRETS_DIR = secretsDirectory;
  const foreign = await serve(createServer((_req, res) => { foreignRequests++; res.writeHead(418).end(); }));
  let target;
  server = createServer(async (req,res) => {
    res.setHeader("content-type","text/html");
    if (req.url === "/signin" || req.url === "/wrong-signin") {
      const action = req.url === "/signin" ? "/session" : foreign + "/session";
      res.end('<form action="'+action+'" method="POST"><label>Username<input name="username"></label><label>Password<input type="password" name="password"></label><button type="submit">Sign in</button></form>');
    } else if (req.url === "/session" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const fields = new URLSearchParams(body);
      if (fields.get("username") !== username || fields.get("password") !== password) return res.writeHead(401).end();
      posts++;
      res.writeHead(303, { location:"/protected", "set-cookie":"qa_session="+session+"; HttpOnly; SameSite=Strict; Path=/" }).end();
    } else if (req.url === "/protected" && req.headers.cookie === "qa_session="+session) {
      authenticatedPages++;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(servedHtml);
    } else res.writeHead(req.url === "/protected" ? 401 : 404).end();
  });
  target = await serve(server);
  const workspaceId = "accounts-"+turn, projectId = "staging";
  const contextDirectory = join(fixtureRoot, "pr-context");
  apiserver = createApiServer({ store:schema, workspaceId, env:{ ...process.env, QA_ARMY_PR_CONTEXT_DIR: contextDirectory } });
  const api = await serve(apiserver);
  process.env.QA_ARMY_API_URL = api;
  const uiRoot = fileURLToPath(new URL("../ui", import.meta.url));
  ui = await preview({root:uiRoot, configFile:join(uiRoot,"vite.config.ts"), preview:{host:"127.0.0.1",port:0}});
  const uiOrigin = "http://127.0.0.1:"+ui.httpServer.address().port;
  const ws = api+"/v1/workspaces/"+workspaceId, project = ws+"/projects/"+projectId;
  await request("PUT",ws,200,{id:workspaceId,name:"Local QA"});
  await request("PUT",project,200,{id:projectId,workspaceId,name:"Staging catalog",origin:target});
  const src = {url:target+"/protected",excerpt:"Private orders are ready",digest:digest("protected order fixture"),observedAt:new Date().toISOString()};
  const test = { id:"orders", workspaceId,projectId,revision:1,name:"See staging orders",contextDigest:digest(JSON.stringify(src)),memoryRevisions:[],
    steps:[{id:"see-orders",label:"Check protected orders",url:src.url,expectedText:src.excerpt,source:src}] };
  await request("PUT",project+"/tests/orders/versions/1",200,test);
  chrome = await chromium.launch();
  const page = await chrome.newPage({viewport:{width:1200,height:850}});
  await page.goto(uiOrigin+"/workspace?workspace="+workspaceId+"&project="+projectId);
  await page.getByRole("link",{name:"Test Accounts",exact:true}).click();
  await page.getByLabel("Account name").fill("Staging shopper");
  await page.getByLabel("Login URL").fill(target+"/signin");
  await page.getByLabel("Signed-in confirmation text").fill("Signed into staging");
  await page.getByRole("button",{name:"Save account",exact:true}).click();
  await page.getByText("Staging shopper",{exact:true}).first().waitFor();
  const [account] = await request("GET",project+"/test-accounts",200);
  assert.match(account.id,/^tac_[a-f0-9]{32}$/);
  const secretPath = join(secretsDirectory, account.id + ".json");
  async function exportCredentials(html) {
    const approvedObservation = {testId: "orders", testRevision: 2, stepId: "see-orders", documentSha256: digest(html)};
    await writeFile(secretPath, JSON.stringify({workspaceId, projectId, loginOrigin: target, username, password, approvedObservation}), {mode: 0o600});
  }
  await exportCredentials(reviewedHtml);
  await page.getByLabel("Saved Test",{exact:true}).selectOption("orders");
  await page.getByLabel("Test Account",{exact:true}).selectOption(account.id);
  await page.getByRole("button",{name:"Save Test revision"}).click();
  await page.getByText("Saved Test revision 2 with the selected account.").waitFor();
  await page.reload();
  await page.getByText("Staging shopper",{exact:true}).first().waitFor();
  if (retained) await page.screenshot({path:join(retained,"test-accounts.png")});
  const engine = (await request("GET",api+"/v1/engines",200)).find(e=>e.adapter.name==="e2e");
  const candidate = {revision:digest("account example revision").slice(0,40),artifactDigest:digest("account example artifact"),previewUrl:target+"/"};
  const taskQueue = "test-accounts-"+turn;
  temporal = await Connection.connect({address});
  const client = new Client({connection:temporal});
  function admissionFor(testId, testRevision, key) {
    return {workspaceId,projectId,testId,testRevision,contextDigest:test.contextDigest,memoryRevisions:[],candidate,engine,spend:{unit:"run",units:0,reservationId:key},idempotencyKey:key};
  }
  async function witness(testId, testRevision, key, verdict, expectedMedia = ["transcript"]) {
    const run = await request("POST",project+"/runs",202,admissionFor(testId, testRevision, key));
    return verifyRun(run, candidate, key, verdict, expectedMedia);
  }
  async function verifyRun(run, candidate, key, verdict, expectedMedia, expectedType = "testRunWorkflow") {
    const url = project+"/runs/"+run.runId;
    await waitFor(async () => {
      const state = await request("GET",url,200);
      return ["passed","failed","error","cancelled"].includes(state.state);
    });
    const receipt = await request("GET",url+"/receipt",200);
    assert.equal(receipt.verdict,verdict,JSON.stringify(receipt.steps.map(s=>({status:s.status,observed:s.observed}))));
    assert.deepEqual(receipt.evidence.filter(item => item.id !== "local-browser-lease").map(item => item.kind).sort(), [...expectedMedia].sort());
    const files = new Map();
    for (const item of receipt.evidence) {
      const media = await fetch(url+"/evidence/"+item.id);
      assert.equal(media.status,200);
      const bytes=Buffer.from(await media.arrayBuffer());
      assert.ok(protectedValues.every(v=>!bytes.includes(Buffer.from(v))),"Credentials in retained evidence");
      files.set(item.file,bytes);
      await retain(key+"-"+item.file,bytes);
    }
    const odr = JSON.parse(files.get("local-browser-lease.txt"));
    assert.equal(odr.route.provider, "local-chromium");
    assert.equal(odr.closure.status, "verified");
    assert.equal(odr.usage.usd_estimate, 0);
    assert.equal(odr.health.screenshots_ok, 0, "The lifecycle driver must never probe account pixels.");
    assert.equal(odr.timings_ms.first_frame, undefined);
    assert.doesNotMatch(JSON.stringify(odr), /devtools|ws:\/\/|cdpEndpoint|user-data-dir/i);
    const integrity=verifyReceiptBytes(receipt,candidate,files);
    assert.equal(integrity.integrity,"verified");
    const firstFile = receipt.evidence[0].file;
    const modified = new Map(files);
    const modifiedBytes = Buffer.from(files.get(firstFile));
    modifiedBytes[0] ^= 1;
    modified.set(firstFile, modifiedBytes);
    assert.throws(() => verifyReceiptBytes(receipt, candidate, modified), /Hash or size mismatch/);
    assert.equal(receipt.cleanup,"complete");
    const workflowId="qa-army/"+run.runId+"/"+run.attemptId;
    const workflow=client.workflow.getHandle(workflowId);
    await workflow.result();
    const history=await workflow.fetchHistory();
    const start = history.events.find(event => event.workflowExecutionStartedEventAttributes)?.workflowExecutionStartedEventAttributes;
    const workflowType = start?.workflowType?.name;
    assert.equal(workflowType, expectedType);
    assert.deepEqual(history.events.flatMap(event => event.activityTaskScheduledEventAttributes?.activityType?.name ?? []), ["executeAttempt", "finalizeAttempt"]);
    assert.ok(safe(JSON.stringify(history)),"Credentials in workflow history");
    await retain(key+"-receipt.json",JSON.stringify(receipt,null,2));
    return {url,runId:run.runId,workflowId,workflowType,verdict,steps:receipt.steps.map(s=>s.status),accountId:receipt.admission.testAccountId,evidence:receipt.evidence.map(e=>e.kind),integrity,tamperingRejected:true,cleanup:receipt.cleanup};
  }
  // Simulate an old dispatcher that reached Temporal and lost the outbox acknowledgement.
  const pending = await request("POST", project+"/runs", 202, admissionFor("orders", 2, "account-authenticated"));
  const ref = { runId: pending.runId, attemptId: pending.attemptId };
  await client.workflow.start("qaRun", {
    taskQueue, workflowId: "qa-army/"+ref.runId+"/"+ref.attemptId, args:[ref], workflowIdReusePolicy:"REJECT_DUPLICATE",
  });
  work = runWorker({store:schema,address,taskQueue,signal:stop.signal}).catch(error => { workerError=error; });
  const authenticated = await verifyRun(pending, candidate, "account-authenticated", "passed", ["screenshot", "transcript", "video"], "qaRun");
  assert.equal(authenticated.accountId,account.id); assert.equal(posts,1); assert.ok(authenticatedPages>0);
  await page.goto(uiOrigin+"/run/"+authenticated.runId);
  await page.getByText("Check protected orders",{exact:true}).first().waitFor();
  const photo = page.getByRole("img", {name: /Screenshot for step/});
  await photo.waitFor({state: "visible"});
  await photo.evaluate(image => image.decode());
  const screenshot = await photo.evaluate(image => ({width: image.naturalWidth, height: image.naturalHeight}));
  assert.ok(screenshot.width > 0 && screenshot.height > 0);
  const video = page.locator("#run-media video");
  await video.waitFor({state: "visible"});
  const replay = await video.evaluate(async video => {
    video.muted = true;
    const presented = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Replay presented no frame")), 10000);
      video.requestVideoFrameCallback(() => { clearTimeout(timeout); resolve(); });
    });
    await video.play();
    await presented;
    const result = {width: video.videoWidth, height: video.videoHeight};
    video.pause();
    return result;
  });
  assert.ok(replay.width > 0 && replay.height > 0);
  if (retained) await page.screenshot({path:join(retained,"authenticated-run.png")});

  // Revisit the same account-bound Run from its Project and by its durable URL.
  const [group] = (await request("GET", project + "/test-groups", 200)).filter(group => group.testIds.includes(test.id));
  assert.ok(group);
  const workspaceUrl = new URL("/workspace", uiOrigin);
  workspaceUrl.search = new URLSearchParams({workspace: workspaceId, project: projectId, test: test.id, group: group.id});
  const directUrl = new URL("/run/" + authenticated.runId, uiOrigin).href;
  const baselineDist = process.env.QA_ARMY_E2E_BASELINE_UI;
  let baselineOrigin;
  if (baselineDist && retained) {
    baseline = await preview({root: uiRoot, configFile: join(uiRoot, "vite.config.ts"), build: {outDir: baselineDist},
      preview: {host: "127.0.0.1", port: 0}});
    baselineOrigin = "http://127.0.0.1:" + baseline.httpServer.address().port;
  }
  const navigation = {};
  for (const [size, viewport] of Object.entries({desktop: {width: 1440, height: 900}, mobile: {width: 390, height: 844}})) {
    await page.setViewportSize(viewport);
    if (baselineOrigin) {
      await page.goto(baselineOrigin + workspaceUrl.pathname + workspaceUrl.search);
      await page.getByRole("link", {name: /Latest Run.*Passed/i}).waitFor();
      await page.screenshot({path: join(retained, size + "-before-workspace.png")});
      await page.goto(baselineOrigin + new URL(directUrl).pathname);
      await page.getByRole("heading", {name: test.name, exact: true}).waitFor();
      await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
      await page.screenshot({path: join(retained, size + "-before-run.png")});
    }
    await page.goto(workspaceUrl.href);
    const openerId = "workspace-view-run-" + projectId + "-" + test.id;
    const opener = page.locator("#" + openerId);
    await opener.waitFor();
    assert.equal(await opener.getAttribute("href"), new URL(directUrl).pathname);
    const selectedHref = page.url();
    const capture = async surface => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (retained) await page.screenshot({path: join(retained, size + "-" + surface + ".png")});
    };
    await capture("workspace");
    await page.getByRole("link", {name: "Integrations", exact: true}).click();
    await page.reload();
    await page.getByRole("heading", {name: "Integrations", exact: true}).waitFor();
    await page.getByText("OpenDeviceRouter", {exact:true}).waitFor();
    await page.getByText("stdio MCP", {exact:true}).waitFor();
    await capture("integrations");
    await page.goBack();
    await opener.click();
    const dialog = page.getByRole("dialog", {name: "Run detail", exact: true});
    await dialog.waitFor();
    assert.equal(page.url(), directUrl);
    await dialog.getByRole("button", {name: "Show step in replay"}).click();
    assert.equal(await dialog.locator("video").evaluate(v => v.currentTime), 0);
    await dialog.evaluate(node => node.scrollTo(0,0));
    await capture("run");
    await page.reload();
    await dialog.getByRole("heading", {name: test.name, exact: true}).waitFor();
    await page.keyboard.press("Escape");
    await page.waitForURL(selectedHref);
    await page.waitForFunction(id => document.activeElement?.id === id, openerId);
    await page.goForward();
    await dialog.waitFor();
    await page.goBack();
    await page.waitForFunction(id => document.activeElement?.id === id, openerId);
    await opener.click();
    await dialog.getByRole("button", {name: "Close Run", exact: true}).click();
    await page.waitForFunction(id => document.activeElement?.id === id, openerId);
    const direct = await chrome.newPage({viewport});
    try {
      await direct.goto(directUrl);
      await direct.getByRole("heading", {name: test.name, exact: true}).waitFor();
      assert.equal(await direct.getByRole("dialog").count(), 0);
      await direct.reload();
      await direct.getByRole("button", {name: "Show step in replay"}).waitFor();
      await direct.getByRole("button", {name: "Close Run", exact: true}).click();
      await direct.locator("#" + openerId).waitFor();
      const returned = new URL(direct.url());
      for (const key of ["workspace", "project", "test", "group"]) assert.equal(returned.searchParams.get(key), workspaceUrl.searchParams.get(key));
    } finally { await direct.close(); }
    navigation[size] = {viewport, runId: authenticated.runId, groupId: group.id, testId: test.id, openerId, seekMs: 0,
      dialogRefresh: true, backForward: true, escapeAndCloseRestoredFocus: true, directLinkReturnedToTest: true};
  }
  await retain("workspace-run-navigation.json", JSON.stringify(navigation, null, 2));

  // Even when this page still satisfies the Test, a changed target cannot inherit approval.
  servedHtml = reviewedHtml.replace("</body>", "<p>Private account screen</p></body>");
  const changed = await witness("orders", 2, "changed-response", "passed");

  // An exact digest alone cannot approve a form or credential-bearing body for recording.
  servedHtml = reviewedHtml.replace("</body>", "<form><label>Account<input value='" + username + "'></label></form></body>");
  await exportCredentials(servedHtml);
  const sensitive = await witness("orders", 2, "sensitive-form", "passed");
  servedHtml = reviewedHtml;
  await exportCredentials(reviewedHtml);
  const {revoked,...metadata}=account;
  const rejectedId="tac_"+randomUUID().replaceAll("-","");
  const foreignInput={...metadata,id:rejectedId,loginUrl:foreign+"/signin",allowedOrigins:[foreign]};
  await request("PUT",project+"/test-accounts/"+rejectedId,422,foreignInput);
  const wrong={...metadata,id:rejectedId,name:"Mismatched form",loginUrl:target+"/wrong-signin"};
  await request("PUT",project+"/test-accounts/"+rejectedId,200,wrong);
  await request("PUT",project+"/tests/orders/versions/3",200,{...test,revision:3,testAccountId:rejectedId});
  const refused=await witness("orders",3,"account-wrong-origin","error");
  assert.equal(posts,3); assert.equal(foreignRequests,0);
  const rejected=await request("GET",refused.url,200);
  assert.match(rejected.steps[0].observed,/outside the approved/i);
  const delivery = await exerciseAccountDiff({
    directory: fixtureRoot, contextDirectory, api, target, workspaceId, projectId, accountId: account.id, html: reviewedHtml, request,
  });
  const accountCoverage = [];
  for (const row of delivery.runs) {
    const evidence = await verifyRun(row, delivery.candidate, "diff-"+row.kind, "passed", ["screenshot", "transcript", "video"]);
    accountCoverage.push(evidence);
  }
  assert.equal(accountCoverage[0].accountId, account.id);
  assert.equal(accountCoverage[1].accountId, undefined);
  assert.equal(posts, 4);
  assert.equal(foreignRequests, 0);
  const revokedAccount=await request("DELETE",project+"/test-accounts/"+account.id,200);
  assert.equal(revokedAccount.revoked,true);
  await request("PUT",project+"/tests/orders/versions/4",409,{...test,revision:4,testAccountId:account.id});
  await request("POST",project+"/runs",409,{
    workspaceId,projectId,testId:"orders",testRevision:2,contextDigest:test.contextDigest,memoryRevisions:[],
    candidate,engine,spend:{unit:"run",units:0,reservationId:"revoked"},idempotencyKey:"new-after-revocation",
  });
  const sourceRevision=execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8", cwd:fileURLToPath(new URL("../..", import.meta.url))}).trim();
  const result={sourceRevision,accountCoverage,authenticated,refused,changedResponse:changed,sensitiveForm:sensitive,screenshot,replay,authenticatedPosts:posts,authenticatedPageReads:authenticatedPages,offOriginRequests:foreignRequests,
    forbiddenRegistrationStatus:422,revokedAdmissionRefused:true,scope:workspaceId,customerPath:"Workspace → Test Accounts → new Test revision → API admission → Temporal → e2e → Run page",
    capturedAt:new Date().toISOString()};
  await retain("witness.json",JSON.stringify(result,null,2)+"\n");
  assert.ok(safe(JSON.stringify(result)));
  console.log(JSON.stringify(result));
} finally {
  stop.abort();
  await work;
  await temporal?.close();
  await chrome?.close();
  await baseline?.close();
  await ui?.close();
  for (const res of resources) await new Promise(resolve=>res.close(resolve));
  await schema.close();
  if (originalStore === undefined) delete process.env.QA_ARMY_TEST_ACCOUNT_SECRETS_DIR;
  else process.env.QA_ARMY_TEST_ACCOUNT_SECRETS_DIR = originalStore;
  await rm(fixtureRoot,{recursive:true,force:true});
}
