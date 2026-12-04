// SPDX-License-Identifier: MIT
// E2E journey for fan-out under the device cap (local, bounded by this machine). One PR check X starts
// 10 children (PR_CHECK_MAX_TESTS) on a worker with QA_ARMY_DEVICE_SLOTS=10. Once all 10 Web attempts
// run, a second check Y starts an 11th child. Its runFlow task waits in Temporal's device task queue
// (SCHEDULED on the server, held by no worker process), then starts when one of the 10 ends.
// Overlap is measured from each child's own history: runFlow started and ended (the device interval) and
// the child workflow's start and end (from the parents' histories). The peaks are reported as measured.
//
//   TEMPORAL_ADDRESS, QA_ARMY_E2E_ARTIFACT_DIR, QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE as for verify-pr-check.mjs
//   QA_ARMY_FANOUT_SLOTS   device slots for the worker (default 10)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient } from "@temporalio/client";
import { SqliteStore } from "./src/store/sqlite.ts";

const here = dirname(fileURLToPath(import.meta.url));
const address = process.env.TEMPORAL_ADDRESS;
if (!address) throw new Error("Set TEMPORAL_ADDRESS to a Temporal service for this journey");
const slots = Number(process.env.QA_ARMY_FANOUT_SLOTS ?? 10);
const out = process.env.QA_ARMY_E2E_ARTIFACT_DIR ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-fanout-")));
const state = await mkdtemp(join(tmpdir(), "qa-pr-check-fanout-state-"));
await mkdir(out, { recursive: true });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const builds = { good: join(here, "fixtures/pr-target/good"), broken: join(here, "fixtures/pr-target/broken") };
async function digest(dir) {
  const hash = createHash("sha1");
  for (const name of (await readdir(dir)).sort()) hash.update(name).update(await readFile(join(dir, name)));
  return hash.digest("hex");
}
function serve(dir) {
  const server = createServer(async (req, res) => {
    const file = join(dir, new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html").replace(/^\/+/, ""));
    if (!file.startsWith(dir) || req.method !== "GET") { res.writeHead(404).end(); return; }
    try { res.writeHead(200, { "content-type": extname(file) === ".html" ? "text/html; charset=utf-8" : "application/octet-stream" }).end(await readFile(file)); } catch { res.writeHead(404).end(); }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}
const servers = { good: await serve(builds.good), broken: await serve(builds.broken) };
const url = (k) => `http://127.0.0.1:${servers[k].address().port}/`;
const sha = { good: await digest(builds.good), broken: await digest(builds.broken) };

const db = join(state, "runs.db");
const store = new SqliteStore(db);
const teamId = "team-pr-check-fanout";
const at = new Date().toISOString();
const project = {
  teamId, id: crypto.randomUUID(), shortId: "prcfo", name: "PR Check Fan-out Project", url: url("good"), projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: url("good") },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
// X's Tests look for a state the broken preview never shows, so each Web attempt runs for its full wait.
const xTests = Array.from({ length: 10 }, (_, i) => ({
  teamId, id: crypto.randomUUID(), title: `GitHub shows Connected ${i + 1}`, enabled: true, platform: "web", settings: {},
  steps: [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: "The GitHub integration is shown as Connected" }],
  projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at,
}));
const yTest = {
  teamId, id: crypto.randomUUID(), title: "Open Project Integrations", enabled: true, platform: "web", settings: {},
  steps: [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: "The Integrations heading is visible" }],
  projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at,
};
await store.createProject(project);
for (const t of [...xTests, yTest]) await store.createTest(t);

const worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
  env: { ...process.env, TEMPORAL_ADDRESS: address, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: join(state, "evidence"), QA_ARMY_WORK_DIR: join(state, "work"), QA_ARMY_DEVICE_SLOTS: String(slots) },
  stdio: ["ignore", "pipe", "pipe"],
});
const workerLog = [];
worker.stdout.on("data", (d) => workerLog.push(String(d)));
worker.stderr.on("data", (d) => workerLog.push(String(d)));
const connection = await Connection.connect({ address });
const client = new WorkflowClient({ connection });
const stamp = Date.now().toString(36);
const ref = (t) => ({ testId: t.id, revision: t.updatedAt, coverage: "regression" });
const inputOf = (name, extra) => {
  const verificationId = `vrf-l3-fan-${name}-${stamp}`;
  return { actorId: "actor-pr-check-fanout", deliveryHash: createHash("sha256").update(verificationId).digest("hex"), teamId, projectId: project.id, repo: "QA-army/pr-check-fixture", prNumber: 13, verificationId, attempt: 1, ...extra };
};
const start = (input) => client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${input.verificationId}/1`, args: [input], workflowExecutionTimeout: "40 minutes" });
const plain = async (handle) => JSON.parse(JSON.stringify(await handle.fetchHistory()));
const time = (e) => { const t = e.eventTime; return t?.seconds !== undefined ? Number(t.seconds) * 1000 + Math.floor((t.nanos ?? 0) / 1e6) : Date.parse(t); };
/** runFlow's state on the server: SCHEDULED (waiting for a device slot), STARTED, or none. */
async function runFlowState(childId) {
  try {
    const p = ((await client.getHandle(childId).describe()).raw.pendingActivities ?? []).find((a) => a.activityType?.name === "runFlow");
    if (!p) return "none";
    return p.state === 2 || p.state === "PENDING_ACTIVITY_STATE_STARTED" ? "STARTED" : p.state === 1 || p.state === "PENDING_ACTIVITY_STATE_SCHEDULED" ? "SCHEDULED" : String(p.state);
  } catch { return "none"; }
}
/** The device interval: runFlow's (last) started and ended times, from the child's history. */
function runFlowInterval(history) {
  const scheduled = new Map();
  let interval = null;
  for (const e of history.events) {
    const s = e.activityTaskScheduledEventAttributes;
    if (s?.activityType?.name === "runFlow") scheduled.set(String(e.eventId), { scheduledAt: time(e) });
    const st = e.activityTaskStartedEventAttributes;
    if (st && scheduled.has(String(st.scheduledEventId))) Object.assign(scheduled.get(String(st.scheduledEventId)), { startedAt: time(e), attempt: st.attempt });
    for (const k of ["activityTaskCompletedEventAttributes", "activityTaskFailedEventAttributes", "activityTaskTimedOutEventAttributes"]) {
      const c = e[k];
      if (c && scheduled.has(String(c.scheduledEventId))) interval = { ...scheduled.get(String(c.scheduledEventId)), endedAt: time(e), how: k.replace("activityTask", "").replace("EventAttributes", "") };
    }
  }
  return interval;
}
/** The child's own span, from its parent's history: started and ended events. */
function childSpans(parentHistory) {
  const spans = new Map();
  for (const e of parentHistory.events) {
    const s = e.childWorkflowExecutionStartedEventAttributes;
    if (s) spans.set(s.workflowExecution.workflowId, { startedAt: time(e) });
    for (const k of ["childWorkflowExecutionCompletedEventAttributes", "childWorkflowExecutionFailedEventAttributes", "childWorkflowExecutionCanceledEventAttributes"]) {
      const c = e[k];
      if (c && spans.has(c.workflowExecution.workflowId)) spans.get(c.workflowExecution.workflowId).endedAt = time(e);
    }
  }
  return spans;
}
/** Most intervals open at once: a sweep over starts (+1) and ends (-1); an end at the same instant closes first. */
function peak(intervals) {
  const points = intervals.flatMap((i) => [[i.startedAt, 1], [i.endedAt, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let open = 0, max = 0, at = null;
  for (const [t, d] of points) { open += d; if (open > max) { max = open; at = t; } }
  return { max, at };
}

const receipt = { slots, samples: [] };
try {
  const X = inputOf("x", { headSha: sha.broken, previewUrl: url("broken"), tests: xTests.map(ref) });
  const Y = inputOf("y", { headSha: sha.good, previewUrl: url("good"), tests: [ref(yTest)] });
  const xChildren = xTests.map((t) => `${X.verificationId}/${t.id}/1`);
  const yChild = `${Y.verificationId}/${yTest.id}/1`;
  const xHandle = await start(X);
  let started = 0;
  for (let i = 0; i < 300 && started < 10; i++) {
    started = (await Promise.all(xChildren.map(runFlowState))).filter((s) => s === "STARTED").length;
    if (started < 10) await sleep(1000);
  }
  receipt.xAllStartedAt = new Date().toISOString();
  check(started === 10, `X: all 10 Web attempts running at once (${started} STARTED on the device queue)`);
  const yHandle = await start(Y);
  // Sample the server's view until the 11th starts: how many run, and whether the 11th waits.
  let yStartedSample = null, sawWaiting = null;
  for (let i = 0; i < 600; i++) {
    const states = await Promise.all([...xChildren, yChild].map(runFlowState));
    const sample = { at: new Date().toISOString(), running: states.filter((s) => s === "STARTED").length, x: states.slice(0, 10).join(","), y: states[10] };
    receipt.samples.push(sample);
    if (states[10] === "SCHEDULED" && sample.running === 10 && !sawWaiting) sawWaiting = sample;
    if (states[10] === "STARTED" || (states[10] === "none" && sawWaiting)) { yStartedSample = sample; break; }
    await sleep(500);
  }
  receipt.sawWaiting = sawWaiting;
  receipt.yStartedSample = yStartedSample;
  check(Boolean(sawWaiting), `Y: the 11th runFlow waited on the server (SCHEDULED) while ${sawWaiting?.running} ran, at ${sawWaiting?.at}`);

  const [x, y] = [await xHandle.result(), await yHandle.result()];
  const xParent = await plain(xHandle), yParent = await plain(yHandle);
  await mkdir(join(out, "X"), { recursive: true });
  await mkdir(join(out, "Y"), { recursive: true });
  await writeFile(join(out, "X", "parent-history.json"), JSON.stringify(xParent, null, 1));
  await writeFile(join(out, "Y", "parent-history.json"), JSON.stringify(yParent, null, 1));
  const intervals = [];
  for (const id of [...xChildren, yChild]) {
    const h = await plain(client.getHandle(id));
    const side = id === yChild ? "Y" : "X";
    await writeFile(join(out, side, `child-${id.split("/")[1].slice(0, 8)}-history.json`), JSON.stringify(h, null, 1));
    intervals.push({ child: id, side, ...runFlowInterval(h) });
  }
  const spans = new Map([...childSpans(xParent), ...childSpans(yParent)]);
  const childIntervals = [...spans.entries()].map(([child, s]) => ({ child, ...s }));
  const devicePeak = peak(intervals.filter((i) => i.startedAt && i.endedAt));
  const childPeak = peak(childIntervals.filter((i) => i.startedAt && i.endedAt));
  const t0 = Math.min(...intervals.map((i) => i.scheduledAt ?? Infinity));
  receipt.intervals = intervals.map((i) => ({ child: i.child, side: i.side, scheduledS: (i.scheduledAt - t0) / 1000, startedS: (i.startedAt - t0) / 1000, endedS: (i.endedAt - t0) / 1000, waitedS: (i.startedAt - i.scheduledAt) / 1000, how: i.how, attempt: i.attempt }));
  receipt.childIntervals = childIntervals.map((i) => ({ child: i.child, startedS: (i.startedAt - t0) / 1000, endedS: (i.endedAt - t0) / 1000 }));
  receipt.devicePeak = { ...devicePeak, atS: (devicePeak.at - t0) / 1000 };
  receipt.childPeak = { ...childPeak, atS: (childPeak.at - t0) / 1000 };
  receipt.summaries = { X: { aggregate: x.aggregate, conclusion: x.conclusion, counts: x.counts }, Y: { aggregate: y.aggregate, conclusion: y.conclusion, counts: y.counts } };

  const yI = intervals.find((i) => i.side === "Y");
  const firstXEnd = Math.min(...intervals.filter((i) => i.side === "X").map((i) => i.endedAt));
  check(devicePeak.max === slots, `device intervals: peak ${devicePeak.max} Web attempts at once (cap ${slots}), at +${receipt.devicePeak.atS}s`);
  check(childPeak.max === 11, `child workflow intervals: peak ${childPeak.max} children open at once (the 11th open while it waited)`);
  check(yI?.startedAt >= firstXEnd && yI.startedAt - yI.scheduledAt > 1000, `Y: its runFlow was scheduled at +${(yI.scheduledAt - t0) / 1000}s, waited ${(yI.startedAt - yI.scheduledAt) / 1000}s, and started at +${(yI.startedAt - t0) / 1000}s, after the first of the 10 ended (+${(firstXEnd - t0) / 1000}s)`);
  check(intervals.filter((i) => i.side === "X").every((i) => i.attempt === 1) && yI?.attempt === 1, `every runFlow ran once (attempts ${intervals.map((i) => i.attempt).join(",")}): the wait was a queue, not a retry`);
  check(x.items.length === 10 && x.items.every((i) => i.status === "FAILED") && y.items[0]?.status === "PASSED", `verdicts kept: X ${JSON.stringify(x.counts)} (${x.conclusion}), Y ${y.items[0]?.status} (${y.conclusion})`);
} finally {
  worker.kill("SIGINT");
  await connection.close();
  for (const s of Object.values(servers)) s.close();
  await writeFile(join(out, "worker.log"), workerLog.join(""));
}
await writeFile(join(out, "fanout.json"), JSON.stringify({ ...receipt, failures, state }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) failed; artifacts in ${out}` : `\nPR check fan-out journey passed: device peak ${receipt.devicePeak?.max}, child peak ${receipt.childPeak?.max}; artifacts in ${out}`);
process.exit(failures.length ? 1 : 0);
