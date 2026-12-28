// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
//
// Real PostgreSQL, Temporal, admission, dispatch, activities and receipts in
// separate worker processes. Only the browser is replaced, by a fixed delay.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { Client, Connection } from "@temporalio/client";
import { DefaultLogger, Runtime } from "@temporalio/worker";
import { openStore } from "@qa-army/api/store";
import { operations } from "../api/service.mjs";
import { runWorker } from "./service.js";
import { finalizeAttempt } from "./state.js";

const model = { QA_ARMY_LOCAL_MODEL_URL: "http://127.0.0.1:11434/v1", QA_ARMY_LOCAL_MODEL_NAME: "synthetic", QA_ARMY_LOCAL_MODEL_FAMILY: "qwen3-vl" };
const open = (state) => state === "queued" || state === "running";
const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

async function worker() {
  Runtime.install({ logger: new DefaultLogger("ERROR", () => {}) });
  const durations = JSON.parse(process.env.QA_ARMY_QUEUE_DURATIONS);
  const store = await openStore({ connectionString: process.env.DATABASE_URL });
  if (process.env.QA_ARMY_QUEUE_FAIL_PUBLISH === "1") {
    // Reject exactly one transaction: the first after an outcome commits.
    const original = store.transaction;
    let failed = false;
    store.transaction = async (fn) => {
      if (!failed && (await store.query("SELECT 1 FROM qa_runs WHERE outcome IS NOT NULL")).rows.length) {
        failed = true;
        process.send({ type: "publish_failed" });
        throw new Error("Injected database failure.");
      }
      return original(fn);
    };
  }
  const stop = new AbortController();
  process.on("SIGTERM", () => stop.abort());
  async function runner({ run, test }) {
    process.send({ type: "started", runId: run.runId, at: Date.now() });
    await delay(durations[run.admission.engine.adapter.name]);
    const { id, label, expectedText } = test.steps[0];
    const bytes = Buffer.from(expectedText);
    const descriptor = { id: "transcript", workspaceId: run.workspaceId, projectId: run.projectId, runId: run.runId, attemptId: run.attemptId,
      stepId: id, kind: "transcript", file: "observed.txt", mediaType: "text/plain", bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex") };
    process.send({ type: "ended", runId: run.runId, at: Date.now() });
    return { state: "passed", cleanupState: "complete", evidence: [{ descriptor, bytes }],
      steps: [{ id, sequence: 1, label, expected: expectedText, status: "passed", observed: expectedText, evidenceIds: [descriptor.id] }] };
  }
  await runWorker({ store, runner, localModel: {}, address: process.env.TEMPORAL_ADDRESS, namespace: process.env.TEMPORAL_NAMESPACE,
    taskQueue: "qa-army-runs", signal: stop.signal, shutdownGraceTime: "1s" });
  await store.close();
  process.disconnect();
}

// Each scenario gets its own schema, Temporal namespace and worker processes.
async function scenario({ workers = 2, durations, failPublish = false }, body) {
  const url = new URL(process.env.QA_ARMY_E2E_DATABASE_URL);
  const address = process.env.TEMPORAL_ADDRESS;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(address)) {
    throw new Error("Verification requires loopback PostgreSQL and Temporal.");
  }
  const suffix = randomUUID().replaceAll("-", "");
  const schema = "qa_queue_e2e_" + suffix, namespace = "qa-queue-" + suffix;
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  const connection = await Connection.connect({ address });
  const children = [];
  let store;
  try {
    await connection.workflowService.registerNamespace({ namespace, workflowExecutionRetentionPeriod: { seconds: 86400 } });
    await admin.query("CREATE SCHEMA " + schema);
    url.searchParams.set("options", "-c search_path=" + schema);
    store = await openStore({ connectionString: url.toString() });
    const client = new Client({ connection, namespace });
    for (;;) {
      try { await client.workflow.count(); break; } catch { await delay(200); }
    }
    const ops = operations(store, undefined, model);
    const scope = { workspaceId: "queue", projectId: "queue-project" }, origin = "https://queue.example.test";
    const digest = "1".repeat(64);
    await ops.putWorkspace({ workspaceId: scope.workspaceId }, { id: scope.workspaceId, name: "Queue verification" });
    await ops.putProject(scope, { id: scope.projectId, workspaceId: scope.workspaceId, name: "Queue", origin });
    await ops.saveTestVersion({ ...scope, testId: "queue-test", revision: 1 }, { ...scope, id: "queue-test", revision: 1, name: "Open Inventory",
      contextDigest: digest, memoryRevisions: [], steps: [{ id: "heading", label: "Verify the heading", url: origin + "/", expectedText: "Inventory",
        source: { url: origin + "/", excerpt: "Inventory", digest, observedAt: "2026-01-01T00:00:00Z" } }] });
    const engines = ops.listEngines();
    const started = new Map(), ended = new Map(), visible = new Map(), admitted = new Map();
    let publishFailures = 0;
    for (let i = 0; i < workers; i++) {
      const child = fork(fileURLToPath(import.meta.url), ["--worker"], { env: { ...process.env, DATABASE_URL: url.toString(),
        TEMPORAL_NAMESPACE: namespace, QA_ARMY_QUEUE_DURATIONS: JSON.stringify(durations), QA_ARMY_QUEUE_FAIL_PUBLISH: failPublish ? "1" : "0" } });
      children.push(child);
      child.on("message", ({ type, runId, at }) => {
        if (type === "started") started.set(runId, at);
        else if (type === "ended") ended.set(runId, at);
        else publishFailures++;
      });
    }
    await delay(6000); // Let every process bundle workflows and start polling.
    const context = {
      store, client, started, ended, visible, admitted, publishFailures: () => publishFailures,
      async admit(name) {
        const run = await ops.admitRun(scope, { ...scope, testId: "queue-test", testRevision: 1, contextDigest: digest, memoryRevisions: [],
          candidate: { revision: "a".repeat(40), artifactDigest: "b".repeat(64), previewUrl: origin + "/" },
          engine: engines.find(({ adapter }) => adapter.name === name && adapter.target === "web"),
          spend: { unit: "run", units: 0, reservationId: "local" }, idempotencyKey: randomUUID() });
        admitted.set(run.runId, Date.now());
        return { runId: run.runId, attemptId: run.attemptId };
      },
      async until(done, ms = 300000) {
        for (const deadline = Date.now() + ms; ;) {
          const { rows } = await store.query("SELECT run_id,snapshot->>'state' AS state FROM qa_runs");
          for (const row of rows) if (!open(row.state) && !visible.has(row.run_id)) visible.set(row.run_id, Date.now());
          if (done()) return;
          assert.ok(Date.now() < deadline, "Timed out waiting for Runs.");
          await delay(10);
        }
      },
      // Workflow completion includes the finalizeAttempt activity.
      settled: (refs) => Promise.all(refs.map((ref) => client.workflow.getHandle(workflowId(ref)).result())),
      async record(ref) {
        const { rows: [run] } = await store.query("SELECT snapshot,receipt,outcome FROM qa_runs WHERE run_id=$1", [ref.runId]);
        const { rows: events } = await store.query("SELECT event FROM qa_events WHERE run_id=$1 ORDER BY sequence", [ref.runId]);
        return { ...run, events: events.map(({ event }) => event) };
      },
    };
    return await body(context);
  } finally {
    await Promise.all(children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exit = once(child, "exit");
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
      await exit;
      clearTimeout(timer);
    }));
    await store?.close();
    await connection.close();
    // Only the uniquely named temporary schema created by this invocation.
    await admin.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await admin.end();
  }
}

const workflowId = (ref) => "qa-army/" + ref.runId + "/" + ref.attemptId;

// Identity and time differ on every Run. Everything else must be identical.
function digest(record, ref) {
  const text = JSON.stringify(record, (key, value) => key === "idempotencyKey" ? undefined : value)
    .replaceAll(ref.runId, "RUN").replaceAll(ref.attemptId, "ATTEMPT").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME");
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

async function summarize(context, refs) {
  await context.settled(refs);
  const { started, ended, visible, admitted } = context;
  const records = await Promise.all(refs.map((ref) => context.record(ref)));
  const lag = [...ended].map(([runId, at]) => visible.get(runId) - at);
  const first = Math.min(...admitted.values());
  return {
    runs: refs.length,
    passed: records.filter(({ snapshot }) => snapshot.state === "passed").length,
    notStarted: records.filter(({ events }) => events.some((event) => event.detail === "Execution did not start.")).length,
    executed: started.size,
    verdictDelayMs: { median: median(lag), min: Math.min(...lag), max: Math.max(...lag) },
    executionMs: Math.max(...ended.values()) - first,
    allVisibleMs: Math.max(...visible.values()) - first,
    records: [...new Set(records.map((record, i) => digest(record, refs[i])))].sort(),
  };
}

const queue = (count, ms) => scenario({ durations: { e2e: ms, midscene: ms } }, async (context) => {
  const refs = await Promise.all(Array.from({ length: count }, () => context.admit("e2e")));
  await context.until(() => context.visible.size === count);
  return summarize(context, refs);
});

const mixed = (ms) => scenario({ durations: { e2e: ms, midscene: 1000 } }, async (context) => {
  const refs = [await context.admit("e2e")];
  await context.until(() => context.started.size === 1);
  for (let i = 0; i < 4; i++) refs.push(await context.admit("midscene"));
  await context.until(() => context.visible.size === refs.length);
  return summarize(context, refs);
});

async function fallback() {
  await scenario({ workers: 1, durations: { e2e: 500 }, failPublish: true }, async (context) => {
    const ref = await context.admit("e2e");
    await context.until(() => context.visible.size === 1);
    await context.settled([ref]);
    assert.equal(context.publishFailures(), 1);
    const before = await context.record(ref);
    assert.equal(before.snapshot.state, "passed");
    assert.ok(before.receipt);
    for (let i = 0; i < 2; i++) assert.equal(await finalizeAttempt(context.store, ref), false);
    assert.deepEqual(await context.record(ref), before);
    for (const type of ["terminal", "cleanup", "receipt"]) assert.equal(before.events.filter((event) => event.type === type).length, 1);
  });
}

async function cancelWaiting() {
  return scenario({ workers: 1, durations: { e2e: 45000, midscene: 500 } }, async (context) => {
    const long = await context.admit("e2e");
    await context.until(() => context.started.has(long.runId));
    const waiting = await context.admit("midscene");
    const handle = context.client.workflow.getHandle(workflowId(waiting));
    for (;;) {
      const activities = await handle.describe().then(({ raw }) => raw.pendingActivities ?? [], () => []);
      if (activities.some(({ lastStartedTime }) => lastStartedTime)) break;
      await delay(100);
    }
    const cancelledAt = Date.now();
    await handle.cancel();
    await context.until(() => context.visible.has(waiting.runId));
    const leftAfterMs = context.visible.get(waiting.runId) - cancelledAt;
    assert.ok(!context.ended.has(long.runId), "A cancelled waiting Run must not stay until the executing Run ends.");
    const next = await context.admit("midscene");
    await context.until(() => context.visible.size === 3);
    await context.settled([long, waiting, next]);
    assert.ok(!context.started.has(waiting.runId), "A cancelled waiting Run must never execute.");
    assert.equal((await context.record(waiting)).snapshot.state, "error");
    for (const ref of [long, next]) assert.equal((await context.record(ref)).snapshot.state, "passed");
    return { leftAfterMs };
  });
}

async function verify() {
  const busy = await queue(6, 2000);
  assert.equal(busy.passed, 6);
  assert.ok(busy.verdictDelayMs.max < 1500, "A verdict waited for other queued Runs: " + JSON.stringify(busy));
  console.log(JSON.stringify({ scenario: "queue", ...busy }));
  const shared = await mixed(30000);
  assert.equal(shared.passed, 5, JSON.stringify(shared));
  console.log(JSON.stringify({ scenario: "mixed", ...shared }));
  await fallback();
  console.log(JSON.stringify({ scenario: "fallback", passed: true }));
  console.log(JSON.stringify({ scenario: "cancel-waiting", ...await cancelWaiting() }));
}

const [command, ...values] = process.argv.slice(2);
if (command === "--worker") await worker();
else if (command === "queue") console.log(JSON.stringify(await queue(Number(values[0]), Number(values[1]))));
else if (command === "mixed") console.log(JSON.stringify(await mixed(Number(values[0]))));
else await verify();
