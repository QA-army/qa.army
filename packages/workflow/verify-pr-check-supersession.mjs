// SPDX-License-Identifier: MIT
// E2E journey for supersession (L2, behind SUPERSESSION_PATCH): a newer head replaces the head an open
// PR check is running on. The worker has a Test Account pool of 3, and the superseded checks hold all 3,
// so the new head's Run can lease an account only after a superseded child released one.
//   A. head 1, 2 Tests running. B starts on head 2 with supersedes [A, Z]. A's children are asked to
//      cancel, each runs its own cleanup (releaseUser, sweepDevice) and ends CANCELLED, then A publishes
//      CANCELLED (SUPERSEDED) to head 1 only and completes. B signals A before its first publication,
//      records Z (already closed) as not signalled, and publishes to head 2 only.
//   C. head 1, 1 Test running. A repeat delivery of the same head changes nothing; a prEvent for head 3
//      supersedes it the same way.
//   Z. an over-cap check that ended before B started: B's signal finds it closed, and its history is unchanged.
//
//   TEMPORAL_ADDRESS, QA_ARMY_E2E_ARTIFACT_DIR, QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE as for verify-pr-check.mjs
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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
const out = process.env.QA_ARMY_E2E_ARTIFACT_DIR ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-supersession-")));
const state = await mkdtemp(join(tmpdir(), "qa-pr-check-supersession-state-"));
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
const servers = { head2: await serve(builds.good), broken: await serve(builds.broken) };
const url = (k) => `http://127.0.0.1:${servers[k].address().port}/`;
const head1 = await digest(builds.broken);
const head2 = "2".repeat(40), head3 = "3".repeat(40);

const db = join(state, "runs.db");
const store = new SqliteStore(db);
const teamId = "team-pr-check-supersession";
const at = new Date().toISOString();
const project = {
  teamId, id: crypto.randomUUID(), shortId: "prcss", name: "PR Check Supersession Project", url: url("head2"), projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: url("head2") },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
const mkTest = (title, steps) => ({ teamId, id: crypto.randomUUID(), title, enabled: true, platform: "web", settings: {}, steps, projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at });
const tests = [
  mkTest("Open Project Integrations", [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: "The Integrations heading is visible" }]),
  mkTest("GitHub shows Connected", [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: "The GitHub integration is shown as Connected" }]),
  mkTest("GitHub shows its repository", [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: "The GitHub card shows the repository acme/console" }]),
];
await store.createProject(project);
for (const t of tests) await store.createTest(t);

// Generated Test Accounts for this journey only (no login step uses them; each Run still leases one).
const pool = { users: Array.from({ length: 3 }, (_, i) => ({ email: `supersession-${i + 1}@example.test`, password: randomBytes(18).toString("base64url"), label: `supersession-${i + 1}` })) };
await writeFile(join(state, "test-users.json"), JSON.stringify(pool), { mode: 0o600 });

const worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
  env: { ...process.env, TEMPORAL_ADDRESS: address, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: join(state, "evidence"), QA_ARMY_WORK_DIR: join(state, "work"), QA_ARMY_DEVICE_SLOTS: "4", QA_ARMY_TEST_USERS: JSON.stringify(pool) },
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
  const verificationId = `vrf-l2-sup-${name}-${stamp}`;
  return { actorId: "actor-pr-check-supersession", deliveryHash: createHash("sha256").update(verificationId).digest("hex"), teamId, projectId: project.id, repo: "QA-army/pr-check-fixture", prNumber: 11, verificationId, attempt: 1, ...extra };
};
const start = (input) => client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${input.verificationId}/1`, args: [input], workflowExecutionTimeout: "30 minutes" });

const decode = (p) => JSON.parse(Buffer.from(p.payloads[0].data, "base64").toString("utf8"));
const plain = async (handle) => JSON.parse(JSON.stringify(await handle.fetchHistory()));
const time = (e) => { const t = e.eventTime; return t?.seconds !== undefined ? Number(t.seconds) * 1000 + Math.floor((t.nanos ?? 0) / 1e6) : Date.parse(t); };
/** Activity facts of a history: type, scheduled/started/completed event IDs and completion time. */
function activities(history) {
  const byId = new Map();
  for (const e of history.events) {
    const s = e.activityTaskScheduledEventAttributes;
    if (s) byId.set(String(e.eventId), { name: s.activityType?.name, scheduled: Number(e.eventId), input: s.input });
    const st = e.activityTaskStartedEventAttributes;
    if (st && byId.get(String(st.scheduledEventId))) byId.get(String(st.scheduledEventId)).started = Number(e.eventId);
    const c = e.activityTaskCompletedEventAttributes;
    if (c && byId.get(String(c.scheduledEventId))) Object.assign(byId.get(String(c.scheduledEventId)), { completed: Number(e.eventId), at: time(e) });
  }
  return [...byId.values()];
}
const lastEvent = (history) => Object.keys(history.events.at(-1)).find((k) => k.endsWith("EventAttributes"));
const markers = (history) => history.events.filter((e) => e.markerRecordedEventAttributes).map((e) => {
  const d = e.markerRecordedEventAttributes.details?.["patch-data"]?.payloads?.[0]?.data;
  return d ? Buffer.from(d, "base64").toString("utf8") : "";
});
// A running activity's started event is written only when it ends, so a running runFlow is read from describe.
async function runFlowStarted(childId) {
  try { return ((await client.getHandle(childId).describe()).raw.pendingActivities ?? []).some((p) => p.activityType?.name === "runFlow" && (p.state === 2 || p.state === "PENDING_ACTIVITY_STATE_STARTED")); } catch { return false; }
}

const receipt = {};
try {
  // Z: closed before B starts.
  const Z = inputOf("closed", { headSha: head1, previewUrl: url("broken"), tests: Array.from({ length: 11 }, (_, i) => ({ testId: `t${i}`, revision: at, coverage: "regression" })) });
  const zHandle = await start(Z);
  await zHandle.result();
  const zBefore = (await plain(zHandle)).events.length;

    // A and C run assertions that do not hold on the broken preview: the agent keeps looking, so they are mid-run when superseded.
  const A = inputOf("a", { headSha: head1, previewUrl: url("broken"), tests: [ref(tests[1]), ref(tests[2])] });
  const C = inputOf("c", { headSha: head1, previewUrl: url("broken"), tests: [ref(tests[1])] });
  const aHandle = await start(A);
  const cHandle = await start(C);
  const aChildren = [tests[1], tests[2]].map((t) => `${A.verificationId}/${t.id}/1`);
  const cChildren = [`${C.verificationId}/${tests[1].id}/1`];
  for (let i = 0; i < 240; i++) {
    const ready = await Promise.all([...aChildren, ...cChildren].map(runFlowStarted));
    if (ready.every(Boolean)) break;
    await sleep(1000);
  }
  receipt.allStartedAtMs = Date.now();
  await sleep(5_000); // e2e mid-run, every pool account held
  receipt.supersededAtMs = Date.now();

  await cHandle.signal("prEvent", { deliveryHash: C.deliveryHash, headSha: head1 }); // a repeat delivery: no change
  const B = inputOf("b", { headSha: head2, previewUrl: url("head2"), tests: [ref(tests[0])], supersedes: [`prcheck/${A.verificationId}/1`, `prcheck/${Z.verificationId}/1`] });
  const bHandle = await start(B);
  const newDelivery = createHash("sha256").update(`${C.verificationId}:head3`).digest("hex");
  await sleep(3000);
  const cStillRunning = (await cHandle.describe()).status.name === "RUNNING";
  await cHandle.signal("prEvent", { deliveryHash: newDelivery, headSha: head3 });

  const [a, b, c] = [await aHandle.result(), await bHandle.result(), await cHandle.result()];
  const histories = { A: await plain(aHandle), B: await plain(bHandle), C: await plain(cHandle), Z: await plain(zHandle) };
  const childHistories = {};
  for (const id of [...aChildren, ...cChildren, ...b.items.map((i) => i.childWorkflowId)]) childHistories[id] = await plain(client.getHandle(id));
  for (const [name, h] of Object.entries(histories)) {
    await mkdir(join(out, name), { recursive: true });
    await writeFile(join(out, name, "parent-history.json"), JSON.stringify(h, null, 1));
  }
  for (const [id, h] of Object.entries(childHistories)) {
    const side = id.startsWith(A.verificationId) ? "A" : id.startsWith(C.verificationId) ? "C" : "B";
    await writeFile(join(out, side, `child-${id.split("/")[1].slice(0, 8)}-history.json`), JSON.stringify(h, null, 1));
  }
  const runs = {};
  for (const item of [...a.items, ...b.items, ...c.items]) if (item.runId) runs[item.runId] = (await store.getRun(teamId, item.runId))?.status ?? null;
  Object.assign(receipt, { summaries: { A: a, B: b, C: c }, runs, zBefore, zAfter: histories.Z.events.length, cStillRunning, newDelivery });
  await writeFile(join(out, "summaries.json"), JSON.stringify(receipt.summaries, null, 2));

  // A: superseded by B's signal.
  const publishes = (h) => activities(h).filter((x) => x.name === "publishPrCheck").map((x) => ({ ...decode(x.input)[0] ?? decode(x.input), event: x.scheduled }));
  const aPub = publishes(histories.A), bPub = publishes(histories.B), cPub = publishes(histories.C);
  check(markers(histories.A).some((m) => m.includes("prcheck-supersession")), "A: the parent recorded the prcheck-supersession patch marker");
  check(a.conclusion === "cancelled" && a.items.every((i) => i.status === "CANCELLED" && i.reason?.startsWith(`SUPERSEDED: head ${head2} replaced head ${head1}`)), `A: every item CANCELLED as superseded, conclusion ${a.conclusion} (${a.items[0]?.reason})`);
  check(a.supersededBy?.verificationId === B.verificationId && a.supersededBy?.workflowId === `prcheck/${B.verificationId}/1` && a.supersededBy?.headSha === head2, `A: supersededBy ${a.supersededBy?.workflowId} on ${a.supersededBy?.headSha?.slice(0, 8)}`);
  check(lastEvent(histories.A) === "workflowExecutionCompletedEventAttributes", `A: the parent completed (${lastEvent(histories.A)}), it was not itself cancelled`);
  for (const id of aChildren) {
    const h = childHistories[id], acts = activities(h);
    const lease = acts.find((x) => x.name === "provisionUser"), release = acts.find((x) => x.name === "releaseUser"), sweep = acts.find((x) => x.name === "sweepDevice");
    const cancelRequested = h.events.find((e) => e.workflowExecutionCancelRequestedEventAttributes);
    check(Boolean(cancelRequested) && lease?.completed && release?.completed > cancelRequested?.eventId && sweep?.completed && lastEvent(h) === "workflowExecutionCanceledEventAttributes",
      `A child ${id.split("/")[1].slice(0, 8)}: cancel requested (event ${cancelRequested?.eventId}), Test Account released (event ${release?.completed}), device swept (event ${sweep?.completed}), ended ${lastEvent(h)}`);
  }
  const childEndIds = histories.A.events.filter((e) => e.childWorkflowExecutionCanceledEventAttributes || e.childWorkflowExecutionCompletedEventAttributes || e.childWorkflowExecutionFailedEventAttributes).map((e) => Number(e.eventId));
  const aTerminal = aPub.at(-1);
  check(childEndIds.length === 2 && aTerminal?.phase === "TERMINAL" && Math.max(...childEndIds) < aTerminal.event, `A: TERMINAL published (event ${aTerminal?.event}) after both children ended (events ${childEndIds.join(", ")})`);
  check(aPub.length >= 2 && aPub.every((p) => p.headSha === head1), `A: all ${aPub.length} publications on its own head ${head1.slice(0, 8)} (${[...new Set(aPub.map((p) => p.headSha.slice(0, 8)))].join(", ")})`);
  check(a.items.every((i) => runs[i.runId] === "cancelled"), `A: Run rows ${a.items.map((i) => runs[i.runId]).join(", ")}`);

  // B: the new head.
  const signalEvent = histories.B.events.filter((e) => e.signalExternalWorkflowExecutionInitiatedEventAttributes).map((e) => ({ id: Number(e.eventId), to: e.signalExternalWorkflowExecutionInitiatedEventAttributes.workflowExecution?.workflowId }));
  check(signalEvent.length === 2 && bPub[0] && signalEvent.every((s) => s.id < bPub[0].event), `B: signalled ${signalEvent.map((s) => s.to).join(", ")} before its first publication (event ${bPub[0]?.event})`);
  check(b.superseded?.length === 2 && b.superseded[0].signalled === true && b.superseded[1].signalled === false, `B: superseded ${JSON.stringify(b.superseded?.map((s) => [s.workflowId.split("/")[1], s.signalled, s.detail?.slice(0, 60)]))}`);
  check(bPub.every((p) => p.headSha === head2) && b.headSha === head2, `B: all ${bPub.length} publications on head ${head2.slice(0, 8)}`);
  check(b.items[0]?.status === "PASSED" && b.conclusion === "success", `B: ${b.items[0]?.status}, conclusion ${b.conclusion}`);
  const bLease = activities(childHistories[b.items[0].childWorkflowId]).find((x) => x.name === "provisionUser");
  const releases = [...aChildren, ...cChildren].map((id) => activities(childHistories[id]).find((x) => x.name === "releaseUser")?.at).filter(Boolean);
  check(bLease?.at && releases.length > 0 && bLease.at >= Math.min(...releases), `B: its Run leased a Test Account (${new Date(bLease?.at).toISOString()}) only after a superseded child released one (first release ${new Date(Math.min(...releases)).toISOString()}); pool of 3 was fully held`);

  // C: superseded by a prEvent on another head; the repeat delivery changed nothing.
  check(cStillRunning, "C: a repeat delivery of its own head left the check running");
  check(c.conclusion === "cancelled" && c.supersededBy?.deliveryHash === newDelivery && c.supersededBy?.headSha === head3 && c.items[0]?.reason?.startsWith(`SUPERSEDED: head ${head3}`), `C: superseded by the head-3 delivery, conclusion ${c.conclusion}`);
  check(cPub.every((p) => p.headSha === head1), `C: all ${cPub.length} publications on its own head ${head1.slice(0, 8)}`);
  const cChild = childHistories[cChildren[0]], cActs = activities(cChild);
  check(cActs.find((x) => x.name === "releaseUser")?.completed && lastEvent(cChild) === "workflowExecutionCanceledEventAttributes", `C child: Test Account released, ended ${lastEvent(cChild)}`);

  // Z: closed, untouched.
  check(receipt.zAfter === receipt.zBefore, `Z: the closed check's history is unchanged (${receipt.zBefore} events)`);
} finally {
  worker.kill("SIGINT");
  await connection.close();
  for (const s of Object.values(servers)) s.close();
  await writeFile(join(out, "worker.log"), workerLog.join(""));
}
await writeFile(join(out, "journey.json"), JSON.stringify({ failures, state, runs: receipt.runs, zBefore: receipt.zBefore, zAfter: receipt.zAfter }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) failed; artifacts in ${out}` : `\nPR check supersession journey passed; artifacts in ${out}`);
process.exit(failures.length ? 1 : 0);
