// SPDX-License-Identifier: MIT
// E2E journey for the PR check's durability (L1): one prCheckWorkflow on a preview, its worker
// killed (SIGKILL, the whole process group, e2e and Chromium included) once the child's Run is admitted
// and its e2e runner is mid-steps (the reference stores Step results when an attempt ends, so none is
// stored yet), then a new worker on the same store and the same start delivered
// again. The journey passes only when the redelivered start is rejected for the same parent ID, the
// child keeps its ID, the Test has one Run row (admitted once: one admitPrCheckRun and one child start
// in the parent's history) and that Run ends with a terminal verdict on the restarted worker.
// Temporal: a lost worker is noticed by the activity's heartbeat timeout and the reference
// testRunWorkflow's runLanes tries the attempt again (https://docs.temporal.io/encyclopedia/detecting-activity-failures).
//
//   TEMPORAL_ADDRESS            a Temporal service for this journey (e.g. temporal server start-dev)
//   QA_ARMY_DURABILITY_TARGET   good (default) or broken. On the broken preview the claim never holds, so
//                               e2e waits out its deadline and the lost runner is still running when the
//                               next attempt's farm prepares: the farm's stop path is exercised for sure
//   QA_ARMY_E2E_ARTIFACT_DIR    where receipts and histories are written (default: a temp dir)
//   QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE: the Bedrock model the agent and judge use
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { SqliteStore } from "./src/store/sqlite.ts";

const here = dirname(fileURLToPath(import.meta.url));
const address = process.env.TEMPORAL_ADDRESS;
if (!address) throw new Error("Set TEMPORAL_ADDRESS to a Temporal service for this journey");
const out = process.env.QA_ARMY_E2E_ARTIFACT_DIR ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-durability-")));
const state = await mkdtemp(join(tmpdir(), "qa-pr-check-durability-state-"));
await mkdir(out, { recursive: true });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TARGET = process.env.QA_ARMY_DURABILITY_TARGET === "broken" ? "broken" : "good";
const build = join(here, `fixtures/pr-target/${TARGET}`);
const hash = createHash("sha1");
for (const name of (await readdir(build)).sort()) hash.update(name).update(await readFile(join(build, name)));
const headSha = hash.digest("hex");
const server = createServer(async (req, res) => {
  const file = join(build, new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html").replace(/^\/+/, ""));
  if (!file.startsWith(build) || req.method !== "GET") { res.writeHead(404).end(); return; }
  try { res.writeHead(200, { "content-type": extname(file) === ".html" ? "text/html; charset=utf-8" : "application/octet-stream" }).end(await readFile(file)); } catch { res.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const previewUrl = `http://127.0.0.1:${server.address().port}/`;

// The saved Web Test, as verify-pr-check.mjs seeds it.
const db = join(state, "runs.db");
const evidenceDir = join(state, "evidence");
const store = new SqliteStore(db);
const teamId = "team-pr-check-l1";
const at = new Date().toISOString();
const project = {
  teamId, id: crypto.randomUUID(), shortId: "prcl1", name: "PR Check L1 Project", url: previewUrl, projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: previewUrl },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
const test = {
  teamId, id: crypto.randomUUID(), title: "Open Project Integrations", enabled: true, platform: "web", settings: {},
  steps: [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: "The GitHub integration is shown as Connected" }],
  projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at,
};
await store.createProject(project);
await store.createTest(test);

// Each worker is the leader of its own process group, so one kill takes e2e and Chromium with it.
const logs = [];
function startWorker(label) {
  const w = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
    env: { ...process.env, TEMPORAL_ADDRESS: address, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: evidenceDir, QA_ARMY_WORK_DIR: join(state, "work") },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  w.stdout.on("data", (d) => logs.push(`[${label}] ${d}`));
  w.stderr.on("data", (d) => logs.push(`[${label}] ${d}`));
  return w;
}
/** Every live process under `root` (its descendants by parent PID), whatever process group each joined. */
function descendants(root) {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean);
  const kids = new Map();
  for (const [, pid, ppid, cmd] of rows) kids.set(ppid, [...(kids.get(ppid) ?? []), { pid, cmd }]);
  const found = [];
  const walk = (pid) => { for (const k of kids.get(String(pid)) ?? []) { found.push(k); walk(k.pid); } };
  walk(root);
  return found;
}
const alive = (pids) => pids.filter((pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } });

const connection = await Connection.connect({ address });
const client = new WorkflowClient({ connection });
const verificationId = `vrf-l1-durable-${headSha.slice(0, 12)}-${Date.now().toString(36)}`;
const input = {
  actorId: "actor-pr-check-l1", deliveryHash: createHash("sha256").update(`delivery/${verificationId}`).digest("hex"),
  teamId, projectId: project.id, repo: "QA-army/pr-check-fixture", prNumber: 3, headSha, previewUrl,
  verificationId, attempt: 1, tests: [{ testId: test.id, revision: test.updatedAt, coverage: "regression" }],
};
const workflowId = `prcheck/${verificationId}/1`;
const childId = `${verificationId}/${test.id}/1`;
const timeline = [];
const mark = (what, extra = {}) => { timeline.push({ at: new Date().toISOString(), what, ...extra }); console.log(`---- ${what} ${JSON.stringify(extra)}`); };

let first = startWorker("worker-1");
const handle = await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId, args: [input], workflowExecutionTimeout: "30 minutes" });
mark("started", { workflowId, firstRunId: handle.firstExecutionRunId });

// Wait for the durable checkpoint: the Run admitted (its row exists) and running, the child's runFlow
// started on the device queue (in Temporal), and e2e executing the Test's steps for a few seconds. The
// reference engine stores Step results when the attempt ends (runs/e2e/device-engine.ts), so mid-steps
// is the e2e process alive, not a stored Step result.
const E2E_PROCESS = /node_modules\/\.bin\/e2e|\/e2e\/dist\/|\be2e run\b/;
const MID_STEPS_MS = Number(process.env.QA_ARMY_KILL_AFTER_MS ?? 4000);
let runId = null;
let atKill = null;
let e2eSince = null;
let pendingAtKill = null;
let before = [];
for (const deadline = Date.now() + 240_000; Date.now() < deadline; await sleep(150)) {
  const run = (await store.listRuns(teamId, { testId: test.id }, { limit: 10 })).items[0];
  if (run) runId = run.id;
  if (run && run.status !== "queued" && run.status !== "running") break; // too late: it ended before the kill
  if (run?.status !== "running") continue;
  const tree = descendants(first.pid);
  if (!tree.some((p) => E2E_PROCESS.test(p.cmd))) continue;
  e2eSince ??= Date.now();
  if (Date.now() - e2eSince < MID_STEPS_MS) continue;
  const pending = (await client.getHandle(childId).describe().catch(() => null))?.raw?.pendingActivities ?? [];
  const runFlow = pending.find((a) => a.activityType?.name === "runFlow");
  if (!runFlow) continue;
  pendingAtKill = { activityId: runFlow.activityId, state: runFlow.state, attempt: runFlow.attempt };
  atKill = run;
  before = tree;
  break;
}
check(atKill !== null && (atKill.stepResults?.length ?? 0) === 0, `the worker is killed mid-steps: Run ${runId} running, runFlow ${JSON.stringify(pendingAtKill)}, e2e executing for ${e2eSince ? Date.now() - e2eSince : 0} ms, no Step result stored yet`);
process.kill(-first.pid, "SIGKILL");
mark("worker-1 killed (SIGKILL, process group)", { runId, stepsStored: atKill?.stepResults?.length ?? null, workerDescendants: before.length });
await sleep(1500);
// The reference runner starts e2e in its own process group (suite-engine.ts spawnRunner, detached), so
// e2e and Chromium outlive the worker; the farm of the next attempt must stop them (farm.ts prepare()).
const survivors = before.filter((p) => alive([p.pid]).length > 0).map((p) => ({ pid: p.pid, cmd: p.cmd.slice(0, 160) }));
mark("after the kill", { e2eProcessesBefore: before.filter((p) => E2E_PROCESS.test(p.cmd)).length, survivors: survivors.length });
// When the last survivor ends, whoever ends it: on its own (its run finished) or stopped by the next attempt's farm.
let survivorsEndedAt = survivors.length === 0 ? Date.now() : null;
const watchSurvivors = setInterval(() => {
  if (survivorsEndedAt === null && alive(survivors.map((p) => p.pid)).length === 0) survivorsEndedAt = Date.now();
}, 200);

// The same start delivered again, then a new worker on the same store.
let redelivery;
try {
  await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId, args: [input] });
  redelivery = "started-again";
} catch (e) { redelivery = e instanceof WorkflowExecutionAlreadyStartedError ? "rejected (already started)" : String(e); }
// And as the release owner redelivers it: Signal-With-Start signals the open parent, never starts another.
const resent = await client.signalWithStart("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId, args: [input], signal: "prEvent", signalArgs: [{ deliveryHash: input.deliveryHash, headSha }] });
mark("start redelivered", { redelivery, signalWithStartRunId: resent.signaledRunId });
const second = startWorker("worker-2");
mark("worker-2 started");

let summary;
try {
  summary = await handle.result();
} finally {
  process.kill(-second.pid, "SIGINT");
  await writeFile(join(out, "worker.log"), logs.join(""));
}
mark("parent completed", { aggregate: summary.aggregate });
clearInterval(watchSurvivors);
if (survivorsEndedAt !== null) mark("survivors of the kill ended", { at: new Date(survivorsEndedAt).toISOString() });
const leftAtEnd = before.filter((p) => alive([p.pid]).length > 0).map((p) => ({ pid: p.pid, cmd: p.cmd.slice(0, 160) }));
const stopLines = logs.join("").split("\n").filter((l) => l.includes("stopped the e2e runner a lost attempt left running"));
check(leftAtEnd.length === 0, `no e2e or browser process of the killed worker outlives the check (${before.length} before the kill, ${survivors.length} survived it, ${leftAtEnd.length} left at the end)`);
const childEvents = JSON.parse(JSON.stringify(await client.getHandle(childId).fetchHistory())).events ?? []; // times as strings
const runFlowIds = childEvents.filter((e) => e.activityTaskScheduledEventAttributes?.activityType?.name === "runFlow").map((e) => String(e.eventId));
const retryStarted = childEvents.find((e) => String(e.activityTaskStartedEventAttributes?.scheduledEventId ?? "") === runFlowIds[1]);
const retryStartedAt = retryStarted ? Number(retryStarted.eventTime?.seconds ?? 0) * 1000 + Math.floor(Number(retryStarted.eventTime?.nanos ?? 0) / 1e6) : null;
const endedBeforeRetry = survivorsEndedAt !== null && retryStartedAt !== null && survivorsEndedAt < retryStartedAt;
check(survivors.length === 0 || stopLines.length > 0 || endedBeforeRetry,
  stopLines.length > 0
    ? `the next attempt's farm stopped the runner the lost worker left (${stopLines.length} stop line(s) in worker-2's log)`
    : `the runner the lost worker left ended on its own before the next attempt started (${survivors.length} survivors; ended ${survivorsEndedAt && retryStartedAt ? Math.round((retryStartedAt - survivorsEndedAt) / 1000) : "?"} s before it), so no stop was needed`);
for (const o of leftAtEnd) { try { process.kill(Number(o.pid), "SIGKILL"); } catch {} } // leave nothing running after the journey

const parentHistory = await handle.fetchHistory();
const child = client.getHandle(childId);
const childHistory = await child.fetchHistory();
await writeFile(join(out, "parent-history.json"), JSON.stringify(parentHistory, null, 1));
await writeFile(join(out, "child-history.json"), JSON.stringify(childHistory, null, 1));
const description = await handle.describe();
const childDescription = await child.describe();
const scheduled = (history, type) => history.events.filter((e) => e.activityTaskScheduledEventAttributes?.activityType?.name === type).length;
const childStarts = parentHistory.events.filter((e) => e.startChildWorkflowExecutionInitiatedEventAttributes).length;
const timeouts = childHistory.events.filter((e) => e.activityTaskTimedOutEventAttributes).map((e) => ({ eventId: String(e.eventId), type: e.activityTaskTimedOutEventAttributes.failure?.timeoutFailureInfo?.timeoutType ?? null }));
const runs = (await store.listRuns(teamId, { testId: test.id }, { limit: 10 })).items;
const run = runs[0];
const item = summary.items[0];

check(redelivery.startsWith("rejected"), `the redelivered start is rejected for the same parent ID ${workflowId}`);
check(description.runId === handle.firstExecutionRunId && resent.signaledRunId === description.runId, `the parent kept one execution (${description.runId}); Signal-With-Start signalled it`);
check(item.childWorkflowId === childId && childDescription.raw?.workflowExecutionInfo?.parentExecution?.workflowId === workflowId, `the child kept its ID ${childId} under the same parent`);
check(runs.length === 1 && run.id === runId && item.runId === runId, `one Run row for the Test (${runs.length}), the one admitted before the kill (${runId})`);
check(run?.createdAt === atKill?.createdAt, "the Run row was not created again (createdAt unchanged)");
check(scheduled(parentHistory, "admitPrCheckRun") === 1 && childStarts === 1, `admitted once: admitPrCheckRun scheduled ${scheduled(parentHistory, "admitPrCheckRun")}, child started ${childStarts}`);
check(timeouts.length >= 1, `the lost attempt was detected by Temporal: ${JSON.stringify(timeouts)}`);
check(scheduled(childHistory, "runFlow") === 2, `the reference runLanes ran the attempt again: runFlow scheduled ${scheduled(childHistory, "runFlow")}`);
check(["completed", "failed"].includes(run?.status) && ["PASSED", "FAILED"].includes(item.status), `a terminal verdict on the restarted worker: Run ${run?.status}, ${item.status} (stamp ${run?.statusStamp?.status})`);
check(Array.isArray(run?.externalRef?.attempts) && run.externalRef.attempts.length === 1, `the lost attempt is noted on the Run: ${JSON.stringify(run?.externalRef?.attempts)}`);

await writeFile(join(out, "receipt.json"), JSON.stringify({
  parent: { workflowId, runId: description.runId, status: description.status.name, historyEvents: parentHistory.events.length, redelivery },
  child: { workflowId: childId, runId: childDescription.runId, status: childDescription.status.name, historyEvents: childHistory.events.length, activityTimeouts: timeouts },
  killedAt: { runFlow: pendingAtKill, e2eRunningMs: MID_STEPS_MS, stepResults: atKill?.stepResults ?? null, status: atKill?.status ?? null, workerDescendants: before.map((p) => ({ pid: p.pid, cmd: p.cmd.slice(0, 160) })), survivorsOfKill: survivors, leftAtEnd, farmStopLines: stopLines.map((l) => l.replace(/^\[worker-2\] /, "").slice(0, 300)) },
  runRows: runs.length, run: { id: run?.id, status: run?.status, createdAt: run?.createdAt, startedAt: run?.startedAt, completedAt: run?.completedAt, statusStamp: run?.statusStamp, attempts: run?.externalRef?.attempts ?? null, evidenceFacts: run?.evidenceFacts ?? null },
  summary, timeline,
}, null, 2));
await connection.close();
server.close();
await writeFile(join(out, "journey.json"), JSON.stringify({ failures, out, state }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) failed; artifacts in ${out}` : `\nPR check durability journey passed; artifacts in ${out}`);
process.exit(failures.length ? 1 : 0);
