// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { chromium } from "playwright";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { createApiServer } from "@qa-army/api";
import { openStore } from "@qa-army/api/store";
import { executeRun } from "@qa-army/runner";
import { verifyReceiptBytes } from "@qa-army/receipt";
import { runWorker } from "./service.js";

const fixture = async (name) => JSON.parse(await readFile(new URL(import.meta.resolve("@qa-army/contracts/examples/" + name + ".json")), "utf8"));
const bounded = (promise, ms, label) => {
  const timer = new AbortController();
  return Promise.race([promise, delay(ms, undefined, { signal: timer.signal }).then(() => {
    throw new Error("Timed out waiting for " + label);
  })]).finally(() => timer.abort());
};

// Crash injection happens after the real transaction commits, before the
// activity returns. Every browser action, evidence byte and cleanup is real.
async function checkpointCrash() {
  const store = await openStore({ connectionString: process.env.DATABASE_URL });
  const original = store.transaction;
  store.transaction = async (fn) => {
    const result = await original(fn);
    const { rows } = await store.query("SELECT outcome FROM qa_runs WHERE run_id=$1", [process.env.QA_ARMY_CRASH_RUN]);
    if (rows[0]?.outcome) process.exit(86);
    return result;
  };
  async function malformedResult(input) {
    const result = await executeRun({ ...input, async onStep(observation) {
      const invalid = { ...observation, step: { ...observation.step, observed: "" } };
      await assert.rejects(input.onStep(invalid), /observation/i);
      await input.onStep(observation);
    } });
    return { ...result, steps: result.steps.map((step) => ({ ...step, evidenceIds: [] })) };
  }
  await runWorker({ store, runner: process.env.QA_ARMY_E2E_MALFORMED === "1" ? malformedResult : executeRun,
    address: process.env.TEMPORAL_ADDRESS, namespace: process.env.TEMPORAL_NAMESPACE,
    taskQueue: process.env.TEMPORAL_TASK_QUEUE });
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}
const closeServer = (server) => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); };

async function playEvidence(origin, path) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(origin + "/health");
    const frame = await bounded(page.evaluate(async (src) => {
      const video = document.createElement("video");
      video.muted = true;
      video.src = src;
      document.body.append(video);
      const presented = new Promise((resolve) => video.requestVideoFrameCallback(resolve));
      await video.play();
      await presented;
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      const context = canvas.getContext("2d");
      context.drawImage(video, 0, 0);
      return { width: video.videoWidth, height: video.videoHeight, alpha: context.getImageData(0, 0, 1, 1).data[3] };
    }, path), 12000, "a video frame through the scoped evidence URL");
    assert.ok(frame.width > 0 && frame.height > 0 && frame.alpha === 255);
    console.log("Decoded scoped Run replay in Chromium", frame.width, "x", frame.height);
  } finally { await browser.close(); }
}

async function verify() {
  const url = new URL(process.env.QA_ARMY_E2E_DATABASE_URL);
  const address = process.env.TEMPORAL_ADDRESS;
  const namespace = process.env.TEMPORAL_NAMESPACE ?? "default";
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(address)) {
    throw new Error("Verification requires loopback PostgreSQL and Temporal.");
  }
  const suffix = randomUUID().replaceAll("-", "");
  const schema = "qa_worker_e2e_" + suffix;
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  let store, env, api, target;
  const children = new Set();
  const scratch = await mkdtemp(join(tmpdir(), "qa-army-restart-"));
  await writeFile(join(scratch, "unrelated"), "preserve");
  try {
    await admin.query("CREATE SCHEMA " + schema);
    url.searchParams.set("options", "-c search_path=" + schema);
    store = await openStore({ connectionString: url.toString() });
    env = await TestWorkflowEnvironment.createFromExistingServer({ address, namespace });
    const workspaceId = "restart-" + suffix;
    api = createApiServer({ store, workspaceId });
    const apiOrigin = await listen(api);
    const hits = new Map();
    let stalled;
    const html = "<!doctype html><title>Inventory</title><h1>Available titles</h1>";
    const caught = "<!doctype html><title>Inventory</title><h1>Inventory paused</h1>";
    target = createServer((req, res) => {
      if (["/observed", "/caught", "/malformed", "/interrupted"].includes(req.url)) {
        hits.set(req.url, (hits.get(req.url) ?? 0) + 1);
        if (req.url === "/interrupted") { stalled?.(); return; }
      }
      res.writeHead(200, { "content-type": "text/html" }); res.end(req.url === "/caught" ? caught : html);
    });
    const origin = await listen(target);
    async function request(path, method = "GET", body) {
      const res = await fetch(apiOrigin + path, { method, headers: { "content-type": "application/json" },
        body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000) });
      const result = await res.json();
      assert.ok(res.ok, JSON.stringify(result));
      return result;
    }
    const workspacePath = "/v1/workspaces/" + workspaceId;
    const project = { ...await fixture("project"), workspaceId, origin };
    const base = workspacePath + "/projects/" + project.id;
    await request(workspacePath, "PUT", { id: workspaceId, name: "Restart verification" });
    await request(base, "PUT", project);
    const engine = (await request("/v1/engines")).find((choice) => choice.adapter.name === "e2e" && choice.adapter.target === "web");
    assert.ok(engine, "The local API must offer a configured web adapter.");
    for (const path of ["/observed", "/caught", "/malformed", "/interrupted"]) {
      const checked = path !== "/interrupted";
      const expectedVerdict = { "/observed": "passed", "/caught": "failed", "/malformed": "error", "/interrupted": "error" }[path];
      const saved = { ...await fixture("test"), id: path.slice(1), workspaceId, memoryRevisions: [] };
      const sourceUrl = origin + path;
      saved.steps = saved.steps.map((s) => ({ ...s, url: sourceUrl, source: { ...s.source, url: sourceUrl } }));
      await request(base + "/tests/" + saved.id + "/versions/1", "PUT", saved);
      const admission = { ...await fixture("admission"), workspaceId, testId: saved.id, memoryRevisions: [], idempotencyKey: saved.id };
      admission.candidate = { ...admission.candidate, previewUrl: sourceUrl, artifactDigest: createHash("sha256").update(path === "/caught" ? caught : html).digest("hex") };
      admission.engine = engine;
      const admitted = await request(base + "/runs", "POST", admission);
      const runPath = base + "/runs/" + admitted.runId;
      const taskQueue = "qa-army-restart-" + admitted.runId;
      function start(crash) {
        const script = crash ? new URL(import.meta.url) : new URL("./main.js", import.meta.url);
        const child = fork(fileURLToPath(script), crash ? ["--crash-after-checkpoint"] : [], {
          env: { ...process.env, DATABASE_URL: url.toString(), TEMPORAL_ADDRESS: address, TEMPORAL_NAMESPACE: namespace,
            TEMPORAL_TASK_QUEUE: taskQueue, QA_ARMY_CRASH_RUN: admitted.runId, QA_ARMY_RUNNER_SCRATCH_ROOT: scratch,
            QA_ARMY_E2E_MALFORMED: path === "/malformed" ? "1" : "0" },
          stdio: ["ignore", "inherit", "inherit", "ipc"],
        });
        children.add(child);
        const exit = once(child, "exit").finally(() => children.delete(child));
        return { child, exit };
      }
      const boundary = new Promise((resolve) => { stalled = resolve; });
      const initial = start(checked);
      if (!checked) {
        await bounded(Promise.race([boundary, initial.exit.then(() => { throw new Error("Worker exited before target navigation."); })]), 60000, "target navigation");
        initial.child.kill("SIGKILL");
      }
      const [code, signal] = await bounded(initial.exit, 90000, "first worker stopping");
      if (checked) assert.equal(code, 86);
      else {
        assert.equal(signal, "SIGKILL");
        assert.ok((await readdir(scratch)).some((name) => name !== "unrelated"), "The interrupted attempt must leave its scratch for recovery.");
      }
      const before = await request(runPath);
      assert.equal(before.state, checked ? expectedVerdict : "running");
      if (checked) {
        // The provider has closed and the authoritative outcome has committed.
        // A delayed cancellation cannot replace the recorded assertion result.
        assert.deepEqual(await request(runPath + "/cancel", "POST"), before);
        assert.ok((await request(runPath + "/events")).every((event) => event.type !== "cancel_requested"));
      }
      // Redeliver the original outbox entry, as happens when a dispatcher
      // reached Temporal but did not commit its local acknowledgement.
      await store.query("UPDATE qa_dispatch SET dispatched=false WHERE run_id=$1", [admitted.runId]);
      const replacement = start(false);
      try {
        const workflow = env.client.workflow.getHandle("qa-army/" + admitted.runId + "/" + admitted.attemptId);
        await bounded(workflow.result(), 100000, "replacement worker finishing original workflow");
        const history = (await workflow.fetchHistory()).events;
        const scheduled = history.flatMap((e) => e.activityTaskScheduledEventAttributes?.activityType?.name ?? []);
        assert.deepEqual(scheduled, ["executeAttempt", "finalizeAttempt"]);
        const after = await request(runPath);
        const receipt = await request(runPath + "/receipt");
        assert.equal(after.attemptId, admitted.attemptId);
        assert.equal(receipt.verdict, expectedVerdict);
        assert.equal(receipt.cleanup, checked ? "complete" : "error");
        const events = await request(runPath + "/events");
        assert.deepEqual(events.map((e) => e.sequence), events.map((_, i) => i + 1));
        for (const type of ["started", "terminal", "cleanup", "receipt"]) assert.equal(events.filter((e) => e.type === type).length, 1);
        assert.equal(hits.get(path), 1, "The replacement must never navigate again.");
        const files = new Map();
        for (const item of receipt.evidence) {
          const response = await fetch(apiOrigin + runPath + "/evidence/" + item.id);
          assert.ok(response.ok); files.set(item.file, new Uint8Array(await response.arrayBuffer()));
        }
        if (path !== "/malformed") {
          const lease = JSON.parse(Buffer.from(files.get("local-browser-lease.txt")).toString());
          if (checked) {
            assert.equal(lease.schema, "odr.receipt/v1");
            assert.equal(lease.route.provider, "local-chromium");
            assert.equal(lease.closure.status, "verified");
            assert.equal(lease.health.screenshots_ok, 0);
          } else {
            assert.equal(lease.provider, "local-chromium");
            assert.equal(lease.state, "closed");
            assert.equal(lease.closure, "verified:driver");
          }
        }
        const video = receipt.evidence.find((item) => item.kind === "video" && !item.stepId);
        if (video) {
          assert.equal(after.replayState, "ready");
          assert.equal(after.replay.url, runPath + "/evidence/" + video.id);
          const response = await fetch(apiOrigin + after.replay.url);
          assert.equal(response.headers.get("content-type"), "video/webm");
          assert.deepEqual(new Uint8Array(await response.arrayBuffer()), files.get(video.file));
          if (path === "/observed") await playEvidence(apiOrigin, after.replay.url);
        } else {
          assert.equal(after.replayState, "unavailable");
          assert.equal(after.replay, undefined);
          if (path === "/observed" && engine.adapter.capabilities.includes("replay")) assert.fail("Advertised replay was not captured.");
        }
        const proof = verifyReceiptBytes(receipt, admission.candidate, files);
        assert.equal((await store.query("SELECT dispatched FROM qa_dispatch WHERE run_id=$1", [admitted.runId])).rows[0].dispatched, true);
        if (process.env.QA_ARMY_E2E_ARTIFACT_DIR) {
          const directory = join(process.env.QA_ARMY_E2E_ARTIFACT_DIR, admitted.runId);
          await mkdir(join(directory, "evidence"), { recursive: true, mode: 0o700 });
          for (const [name, bytes] of files) await writeFile(join(directory, "evidence", name), bytes, { mode: 0o600 });
          await writeFile(join(directory, "receipt.json"), JSON.stringify(receipt, null, 2), { mode: 0o600 });
          await writeFile(join(directory, "events.json"), JSON.stringify(events, null, 2), { mode: 0o600 });
        }
        if (checked) assert.ok(receipt.evidence.some((item) => item.kind === "screenshot" && item.bytes > 0));
        else {
          assert.equal(receipt.steps[0].status, "unknown");
          assert.deepEqual(await readdir(scratch), ["unrelated"], "Recovery must remove only the interrupted attempt’s scratch.");
        }
        if (path === "/malformed") assert.ok(events.some((event) => event.detail === "Adapter returned an invalid observation."));
        console.log(JSON.stringify({ runId: after.runId, attemptId: after.attemptId, verdict: receipt.verdict,
          cleanup: receipt.cleanup, targetVisits: hits.get(path), activities: scheduled, ...proof }));
      } finally {
        replacement.child.kill("SIGTERM");
        await bounded(replacement.exit, 20000, "replacement worker shutting down");
      }
    }
  } finally {
    await Promise.all([...children].map(async (child) => { const exit = once(child, "exit"); child.kill("SIGKILL"); await exit; }));
    if (target) await closeServer(target);
    if (api) await closeServer(api);
    await env?.teardown();
    await store?.close();
    // Only the uniquely named temporary schema created by this invocation.
    await admin.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await admin.end();
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--crash-after-checkpoint") await checkpointCrash();
else await verify();
