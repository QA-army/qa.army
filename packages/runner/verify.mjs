// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeRun, getAdapter } from "./index.js";
import { projectE2eSubsteps } from "./e2e-substeps.js";
import { getConfiguredAdapters, readLocalModel } from "./registry.js";
import { verifyAccountMedia } from "./verify-account-media.mjs";
import { verifyTestAccount } from "./verify-test-account.mjs";
import { verifyInterruptedScratch } from "./verify-interruption.mjs";
import { verifyPlayback } from "./verify-playback.mjs";
import { verifyOdrCloudPool } from "./verify-odr-cloud-pool.mjs";
import { verifyPerfMemoryAndMultiBug } from "./verify-perf-memory-bugs.mjs";
import { deviceProviders, withDeviceSession } from "./devices.js";

async function listen(server) {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}
const example = async name => JSON.parse(await readFile(new URL(import.meta.resolve("@qa-army/contracts/examples/" + name + ".json"))));
const run = await example("queued");
const test = await example("test");
const project = await example("project");
const first = test.steps[0];
let outsideCalls = 0;
const outside = createServer((_req, res) => { outsideCalls++; res.end("Unexpected visit"); });
const otherOrigin = await listen(outside);
const seen = [];
const fixture = createServer((req, res) => {
  seen.push(req.url);
  if (req.url === "/redirect") { res.writeHead(302, { location: otherOrigin }); res.end(); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end("<!doctype html><html lang='en'><title>Catalog</title><body style='background:rgb(30,120,200)'><h1>Available titles</h1><script>console.info('catalog ready');</script></body></html>");
});
const origin = await listen(fixture);
const ledger = await mkdtemp(join(tmpdir(), "qa-army-route-"));
try {
  await verifyOdrCloudPool();
  await verifyPerfMemoryAndMultiBug(structuredClone(run), structuredClone(test), structuredClone(project));
  await verifyTestAccount(run, test, project);
  await verifyAccountMedia(run, test, project);
  project.origin = origin;
  run.admission.candidate.previewUrl = origin;
  run.admission.engine.adapter = getAdapter("e2e", "web");
  first.url = origin;
  const events = [];
  const result = await executeRun({ run, test, project, onStep: async item => events.push(item) });
  assert.equal(result.state, "passed", JSON.stringify(result.steps));
  assert.equal(result.cleanupState, "complete");
  assert.equal(events.length, 1);
  assert.equal(result.steps[0].substeps, undefined, "Step.substeps emission is deferred until main schema lands");
  const projectedSubsteps = projectE2eSubsteps(first.id, [], {
    navigatedUrl: origin,
    expectation: first.expectedText,
    observed: "Expected text was visible.",
    passed: true,
  });
  assert.ok(projectedSubsteps.length >= 2, "Expected structured e2e substeps");
  assert.ok(projectedSubsteps.some(s => s.tag === "check" && s.expectation === first.expectedText));
  const consoleArtifact = result.evidence.find(file => file.descriptor.id === "console" && file.descriptor.kind === "trace");
  const networkArtifact = result.evidence.find(file => file.descriptor.id === "network" && file.descriptor.kind === "trace");
  assert.ok(consoleArtifact, "Expected console.ndjson evidence artifact");
  assert.ok(networkArtifact, "Expected network.ndjson evidence artifact");
  assert.match(consoleArtifact.bytes.toString("utf8"), /catalog ready/);
  assert.match(networkArtifact.bytes.toString("utf8"), /network\.request/);
  const frame = result.evidence.find(file => file.descriptor.kind === "screenshot");
  assert.equal(frame.bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(createHash("sha256").update(frame.bytes).digest("hex"), frame.descriptor.sha256);
  assert.equal(result.replayState, "ready", "A pinned Chromium/ffmpeg installation should produce a recording.");
  const video = result.evidence.find(file => file.descriptor.kind === "video");
  assert.equal(video.descriptor.mediaType, "video/webm");
  assert.equal(video.descriptor.stepId, undefined);
  assert.equal(createHash("sha256").update(video.bytes).digest("hex"), video.descriptor.sha256);
  const decoded = await verifyPlayback(video.bytes);
  console.log("Verified real Chromium replay", decoded.width, "x", decoded.height, video.bytes.length, "bytes.");
  await verifyInterruptedScratch({ run, project, test });
  run.admission.candidate.previewUrl = origin + "/build/a/";
  const bound = await executeRun({ run, project, test: { ...test, steps: [
    { ...first, url: origin + "/items" }, { ...first, id: "details", url: origin + "/details" }
  ] } });
  assert.equal(bound.state, "passed", JSON.stringify(bound.steps));
  assert.ok(bound.steps[0].replayOffsetMs >= 0);
  assert.ok(bound.steps[1].replayOffsetMs > bound.steps[0].replayOffsetMs);
  assert.equal(bound.replayState, "ready");
  assert.ok(seen.includes("/build/a/items"));
  assert.ok(!seen.includes("/items"));
  assert.ok(bound.evidence.find(file => file.descriptor.kind === "transcript").bytes.toString().includes(origin + "/build/a/items"));
  run.admission.candidate.previewUrl = origin + "/build/b/detail";
  const sibling = await executeRun({ run, project, test: { ...test, steps: [{ ...first, url: origin + "/build/a/detail" }] } });
  assert.equal(sibling.state, "error");
  assert.ok(!seen.includes("/build/a/detail"));
  run.admission.candidate.previewUrl = origin;
  const miss = await executeRun({ run, project, test: { ...test, steps: [{ ...first, expectedText: "Missing title" }] } });
  assert.equal(miss.state, "failed", JSON.stringify(miss.steps));
  assert.equal(miss.cleanupState, "complete");
  assert.ok(miss.evidence.some(file => file.descriptor.kind === "screenshot"));
  const redirected = await executeRun({ run, project, test: { ...test, steps: [{ ...first, url: origin + "/redirect" }] } });
  assert.equal(redirected.state, "error");
  const foreign = await executeRun({ run, project, test: { ...test, steps: [{ ...first, url: otherOrigin }] } });
  assert.equal(foreign.state, "error");
  assert.equal(outsideCalls, 0);
  assert.equal((await executeRun({ run, project, test, signal: AbortSignal.abort() })).state, "cancelled");
  run.admission.engine.adapter = getAdapter("midscene", "web");
  const unavailable = await executeRun({ run, project, test });
  assert.equal(unavailable.state, "error");
  assert.equal(unavailable.steps[0].observed, "Local vision model is not configured.");
  assert.deepEqual(getConfiguredAdapters({}).map(a => a.name), ["e2e"]);
  const settings = { QA_ARMY_LOCAL_MODEL_URL: "http://127.0.0.1:8088/v1", QA_ARMY_LOCAL_MODEL_NAME: "vision",
    QA_ARMY_LOCAL_MODEL_FAMILY: "qwen3-vl" };
  assert.deepEqual(getConfiguredAdapters(settings).map(a => a.name), ["e2e", "midscene"]);
  assert.equal(readLocalModel({ ...settings, QA_ARMY_LOCAL_MODEL_URL: "https://remote.example.test" }), undefined);
  assert.ok(deviceProviders().length > 0);
  await assert.rejects(withDeviceSession({ platform: "android", minutes: 1, home: ledger, provider: "unavailable-fixture" },
    () => assert.fail("Unallocated session entered")), error => error.code === "route_refused");
  console.log("Passed local Chromium text and screenshot, candidate-base routing, sibling-build refusal, assertion mismatch, redirect/origin refusal, cancellation, model availability and free-only device refusal.");
} finally {
  fixture.closeAllConnections(); outside.closeAllConnections();
  await Promise.all([new Promise(done => fixture.close(done)), new Promise(done => outside.close(done))]);
  await rm(ledger, { recursive: true, force: true });
}
