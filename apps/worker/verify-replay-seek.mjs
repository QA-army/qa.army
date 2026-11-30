// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// Real local journey: a three-step Test runs through Temporal, Chromium and the e2e runner.
// Each recorded step carries its replay offset, and clicking a step seeks the replay there.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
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
if (keep) await mkdir(keep, { recursive: true });
const digest = value => createHash("sha256").update(value).digest("hex");
const pages = { "/shelf": "Shelf is stocked", "/cart": "Cart is ready", "/checkout": "Checkout is open" };
const servers = [];
async function serve(server) {
  servers.push(server);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}
async function call(url, method = "GET", body) {
  const response = await fetch(url, { method, ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  assert.ok(response.ok, method + " " + new URL(url).pathname + " " + response.status);
  return response.json();
}
const store = await openStore({ pglite: new PGlite() });
const stop = new AbortController();
let work, workerError, ui, chrome;
try {
  // Each page answers after a short pause, so the three steps start at distinct replay offsets.
  const target = await serve(createServer(async (req, res) => {
    const text = pages[req.url];
    if (!text) return res.writeHead(404).end();
    await delay(900);
    res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><html><title>Store</title><body><h1>${text}</h1></body></html>`);
  }));
  const workspaceId = "seek-" + randomUUID().slice(0, 8), projectId = "store";
  const api = await serve(createApiServer({ store, workspaceId }));
  const scope = api + "/v1/workspaces/" + workspaceId + "/projects/" + projectId;
  await call(api + "/v1/workspaces/" + workspaceId, "PUT", { id: workspaceId, name: "Local QA" });
  await call(scope, "PUT", { id: projectId, workspaceId, name: "Store", origin: target });
  const steps = Object.entries(pages).map(([path, text], index) => {
    const source = { url: target + path, excerpt: text, digest: digest(path), observedAt: new Date().toISOString() };
    return { id: "step-" + (index + 1), label: "Check " + path.slice(1), url: source.url, expectedText: text, source };
  });
  const test = { id: "checkout-path", workspaceId, projectId, revision: 1, name: "Walk to checkout",
    contextDigest: digest(JSON.stringify(steps)), memoryRevisions: [], steps };
  await call(scope + "/tests/checkout-path/versions/1", "PUT", test);
  const engine = (await call(api + "/v1/engines")).find(item => item.adapter.name === "e2e");
  const candidate = { revision: digest("seek revision").slice(0, 40), artifactDigest: digest("seek artifact"), previewUrl: target + "/" };
  const admitted = await call(scope + "/runs", "POST", { workspaceId, projectId, testId: test.id, testRevision: 1,
    contextDigest: test.contextDigest, memoryRevisions: [], candidate, engine, spend: { unit: "run", units: 0, reservationId: "seek" }, idempotencyKey: "seek" });
  work = runWorker({ store, address, taskQueue: "replay-seek-" + randomUUID(), signal: stop.signal }).catch(error => { workerError = error; });
  const runUrl = scope + "/runs/" + admitted.runId;
  let run;
  for (const deadline = Date.now() + 120000; Date.now() < deadline; await delay(250)) {
    if (workerError) throw workerError;
    run = await call(runUrl);
    if (["passed", "failed", "error", "cancelled"].includes(run.state) && run.receiptState !== "pending" && run.replayState !== "pending") break;
  }
  assert.equal(run.state, "passed", JSON.stringify(run.steps));
  assert.equal(run.replayState, "ready");
  const offsets = run.steps.map(step => step.replayOffsetMs);
  assert.ok(offsets.every(Number.isSafeInteger), "Every recorded step carries a replay offset: " + offsets);
  assert.ok(offsets[0] < offsets[1] && offsets[1] < offsets[2], "Offsets follow step order: " + offsets);
  // The receipt keeps the same steps, offsets included, and still verifies offline.
  const receipt = await call(runUrl + "/receipt");
  assert.deepEqual(receipt.steps.map(step => step.replayOffsetMs), offsets);
  const files = new Map();
  for (const item of receipt.evidence) files.set(item.file, Buffer.from(await (await fetch(runUrl + "/evidence/" + item.id)).arrayBuffer()));
  assert.equal(verifyReceiptBytes(receipt, candidate, files).integrity, "verified");
  if (keep) await writeFile(join(keep, "replay.webm"), files.get("replay.webm"));

  process.env.QA_ARMY_API_URL = api;
  const root = fileURLToPath(new URL("../ui/", import.meta.url));
  ui = await preview({ root, configFile: join(root, "vite.config.ts"), preview: { host: "127.0.0.1", port: 0 } });
  const origin = "http://127.0.0.1:" + ui.httpServer.address().port;
  chrome = await chromium.launch();
  const result = { runId: run.runId, offsets, seeks: [] };
  for (const [name, viewport] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
    const page = await chrome.newPage({ viewport });
    page.setDefaultTimeout(30000);
    await page.goto(origin + "/run/" + run.runId);
    const video = page.locator("#run-media video");
    await video.waitFor();
    await page.waitForFunction(() => { const v = document.querySelector("#run-media video"); return v && v.readyState >= 1 && v.duration > 0; });
    const currentTime = () => video.evaluate(v => v.currentTime);
    // Clicking the step itself seeks the replay to the step's recorded start.
    await page.getByRole("button", { name: /Check checkout/ }).first().click();
    await page.waitForFunction(ms => Math.abs(document.querySelector("#run-media video").currentTime * 1000 - ms) < 250, offsets[2]);
    result.seeks.push({ name, step: 3, expectedMs: offsets[2], currentTime: await currentTime() });
    if (keep) await page.screenshot({ path: join(keep, `seek-step-3-${name}.png`) });
    // The ▶ time beside a step seeks there too.
    await page.getByRole("button", { name: /^Play step 2 from \d+:\d\d\.\d in the replay$/ }).click();
    await page.waitForFunction(ms => Math.abs(document.querySelector("#run-media video").currentTime * 1000 - ms) < 250, offsets[1]);
    result.seeks.push({ name, step: 2, expectedMs: offsets[1], currentTime: await currentTime() });
    if (keep) await page.screenshot({ path: join(keep, `seek-step-2-${name}.png`) });
    assert.equal(await page.getByRole("button", { name: /in the replay$/ }).count(), 3);
    await page.close();
  }
  if (keep) await writeFile(join(keep, "journey.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  stop.abort();
  await work;
  await chrome?.close();
  await ui?.close();
  for (const server of servers) await new Promise(resolve => server.close(resolve));
  await store.close();
}
