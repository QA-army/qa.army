// SPDX-License-Identifier: MIT
// E2E journey for the Verified Fix seam inside prCheckWorkflow (behind VERIFIED_FIX_PATCH): the parent
// itself, at its normal end and before the TERMINAL publication, asks for one fix job per FAILED child
// whose FAILED assertion was judged on a frame, when the Workspace opted in. The fix control queue here
// is a stand-in (a recording requestVerifiedFix and fixtures/verified-fix/stub-fix-workflows.ts); the
// real fix job is verify-verified-fix.mjs. One saved Test: open Integrations, assert its heading
// (holds on both previews), assert GitHub Connected (fails on the broken preview).
//   F. opted in, broken preview: the child is FAILED on the second assertion (step position 2), the
//      parent requests one job keyed fix:{verificationId}:1:{runId}, starts verified-fix-{jobId} once,
//      links it on the item it publishes at TERMINAL, and the conclusion stays failure.
//   P. opted in, good preview: PASSED, no fix requested.
//   O. not opted in (no verifiedFix), broken preview: FAILED, no marker, no fix requested.
// Every item's assertions carry stepId and position of the saved step they judged.
//
//   TEMPORAL_ADDRESS, QA_ARMY_E2E_ARTIFACT_DIR, QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE as for verify-pr-check.mjs
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";
import { SqliteStore } from "./src/store/sqlite.ts";

const here = dirname(fileURLToPath(import.meta.url));
const address = process.env.TEMPORAL_ADDRESS;
if (!address) throw new Error("Set TEMPORAL_ADDRESS to a Temporal service for this journey");
const out = process.env.QA_ARMY_E2E_ARTIFACT_DIR ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-verified-fix-")));
const state = await mkdtemp(join(tmpdir(), "qa-pr-check-verified-fix-state-"));
await mkdir(out, { recursive: true });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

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
const teamId = "team-pr-check-verified-fix";
const at = new Date().toISOString();
const project = {
  teamId, id: crypto.randomUUID(), shortId: "prcvf", name: "PR Check Verified Fix Project", url: url("good"), projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: url("good") },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
const HEADING = "The Integrations heading is visible";
const ASSERTION = "The GitHub integration is shown as Connected";
const test = {
  teamId, id: crypto.randomUUID(), title: "Open Project Integrations", enabled: true, platform: "web", settings: {},
  steps: [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: HEADING }, { type: "assert", title: ASSERTION }],
  projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at,
};
await store.createProject(project);
await store.createTest(test);

const worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
  env: { ...process.env, TEMPORAL_ADDRESS: address, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: join(state, "evidence"), QA_ARMY_WORK_DIR: join(state, "work"), QA_ARMY_DEVICE_SLOTS: "3" },
  stdio: ["ignore", "pipe", "pipe"],
});
const workerLog = [];
worker.stdout.on("data", (d) => workerLog.push(String(d)));
worker.stderr.on("data", (d) => workerLog.push(String(d)));

// The fix control queue's stand-in: requestVerifiedFix records each request and answers one job per key.
const requests = [];
const native = await NativeConnection.connect({ address });
const fixControl = await Worker.create({
  connection: native, taskQueue: "qa-fix-control", workflowsPath: join(here, "fixtures/verified-fix/stub-fix-workflows.ts"),
  activities: {
    async requestVerifiedFix(input) {
      requests.push(input);
      return { jobId: createHash("sha256").update(input.key).digest("hex").slice(0, 32), created: requests.filter((r) => r.key === input.key).length === 1 };
    },
  },
});
const fixRunning = fixControl.run();

const connection = await Connection.connect({ address });
const client = new WorkflowClient({ connection });
const stamp = Date.now().toString(36);
const owner = "actor-workspace-owner";
const startCheck = (name, input) => {
  const verificationId = `vrf-l2-fix-${name}-${stamp}`;
  const full = { actorId: "actor-pr-check-verified-fix", deliveryHash: createHash("sha256").update(verificationId).digest("hex"), teamId, projectId: project.id, repo: "QA-army/pr-check-fixture", prNumber: 9, verificationId, attempt: 1, tests: [{ testId: test.id, revision: test.updatedAt, coverage: "regression" }], ...input };
  return client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${verificationId}/1`, args: [full], workflowExecutionTimeout: "30 minutes" });
};
const decode = (p) => JSON.parse(Buffer.from(p.payloads[0].data, "base64").toString("utf8"));
function facts(history) {
  const events = history.events ?? [];
  const markers = events.filter((e) => e.markerRecordedEventAttributes).map((e) => {
    const d = e.markerRecordedEventAttributes.details?.["patch-data"]?.payloads?.[0]?.data;
    return d ? Buffer.from(d, "base64").toString("utf8") : e.markerRecordedEventAttributes.markerName;
  });
  const ordered = events.map((e) => {
    const a = e.activityTaskScheduledEventAttributes;
    if (a) return { id: Number(e.eventId), what: a.activityType?.name, input: a.activityType?.name === "publishPrCheck" ? decode(a.input) : null };
    const c = e.startChildWorkflowExecutionInitiatedEventAttributes;
    if (c) return { id: Number(e.eventId), what: `startChild ${c.workflowType?.name}`, workflowId: c.workflowId, taskQueue: c.taskQueue?.name, parentClosePolicy: c.parentClosePolicy };
    return null;
  }).filter(Boolean);
  return { markers, ordered };
}

const receipts = {};
try {
  const optIn = { optedIn: true, ownerActorId: owner, maxJobs: 3 };
  const handles = {
    F: await startCheck("failed", { headSha: sha.broken, previewUrl: url("broken"), verifiedFix: optIn }),
    P: await startCheck("passed", { headSha: sha.good, previewUrl: url("good"), verifiedFix: optIn }),
    O: await startCheck("no-opt-in", { headSha: sha.broken, previewUrl: url("broken") }),
  };
  for (const [name, handle] of Object.entries(handles)) {
    const summary = await handle.result();
    const history = await handle.fetchHistory();
    await mkdir(join(out, name), { recursive: true });
    await writeFile(join(out, name, "parent-history.json"), JSON.stringify(history, null, 1));
    await writeFile(join(out, name, "summary.json"), JSON.stringify(summary, null, 2));
    for (const item of summary.items.filter((i) => i.runId)) await writeFile(join(out, name, "child-history.json"), JSON.stringify(await client.getHandle(item.childWorkflowId).fetchHistory(), null, 1));
    receipts[name] = { summary, facts: facts(JSON.parse(JSON.stringify(history))) };
  }
  const link = receipts.F.summary.items[0]?.fix;
  if (link?.workflowId) {
    const fixHandle = client.getHandle(link.workflowId);
    receipts.F.fixResult = await fixHandle.result();
    await writeFile(join(out, "F", "fix-workflow-history.json"), JSON.stringify(await fixHandle.fetchHistory(), null, 1));
    // A repeated trigger finds the same job: the job's workflow ID refuses a second start.
    try { await client.start("verifiedFixWorkflow", { taskQueue: "qa-fix-control", workflowId: link.workflowId, args: [{ jobId: link.jobId, actorId: owner }], workflowIdReusePolicy: "REJECT_DUPLICATE" }); receipts.F.duplicateStart = "started-twice"; }
    catch (error) { receipts.F.duplicateStart = error instanceof WorkflowExecutionAlreadyStartedError ? "WorkflowExecutionAlreadyStartedError" : String(error); }
  }
} finally {
  worker.kill("SIGINT");
  fixControl.shutdown();
  await fixRunning.catch(() => {});
  await connection.close();
  for (const s of Object.values(servers)) s.close();
  await writeFile(join(out, "worker.log"), workerLog.join(""));
  await writeFile(join(out, "fix-requests.json"), JSON.stringify(requests, null, 2));
}

const F = receipts.F, P = receipts.P, O = receipts.O;
const f = F.summary.items[0];
const failedA = f?.assertions?.find((a) => a.title === ASSERTION);
const headingA = f?.assertions?.find((a) => a.title === HEADING);
check(f?.status === "FAILED" && failedA?.status === "FAILED" && failedA.evaluated && Boolean(failedA.judgedFrame), `F: child Run ${f?.runId} FAILED on "${ASSERTION}", judged on ${failedA?.judgedFrame}`);
check(failedA?.stepId === "position:2" && failedA?.position === 2 && headingA?.stepId === "position:1" && headingA?.position === 1 && headingA?.status === "PASSED", `F: assertions name their saved step: heading ${headingA?.stepId} ${headingA?.status}, Connected ${failedA?.stepId} ${failedA?.status}`);
check(F.facts.markers.some((m) => m.includes("prcheck-verified-fix")), "F: the parent recorded the prcheck-verified-fix patch marker");
const fRequests = requests.filter((r) => r.check.verificationId === F.summary.verificationId);
const key = `fix:${F.summary.verificationId}:1:${f?.runId}`;
check(fRequests.length === 1 && fRequests[0].key === key && fRequests[0].actorId === owner && fRequests[0].failed.assertion === ASSERTION && fRequests[0].failed.runId === f?.runId && fRequests[0].failed.testId === test.id && fRequests[0].check.headSha === sha.broken,
  `F: one fix request, key ${fRequests[0]?.key}, for the owner, on the failed Run and assertion at the exact head`);
check(f?.fix?.state === "REQUESTED" && f.fix.key === key && f.fix.workflowId === `verified-fix-${f.fix.jobId}` && f.fix.failedRunId === f.runId, `F: the item carries the fix link ${f?.fix?.workflowId} (${f?.fix?.state})`);
const fixStarts = F.facts.ordered.filter((o) => o.what === "startChild verifiedFixWorkflow");
const terminal = F.facts.ordered.filter((o) => o.what === "publishPrCheck").at(-1);
check(fixStarts.length === 1 && fixStarts[0].taskQueue === "qa-fix-control" && fixStarts[0].workflowId === f?.fix?.workflowId && (fixStarts[0].parentClosePolicy === 2 || String(fixStarts[0].parentClosePolicy).includes("ABANDON")),
  `F: the parent started ${fixStarts[0]?.workflowId} once on qa-fix-control with parent close ${fixStarts[0]?.parentClosePolicy}`);
check(terminal && fixStarts[0] && fixStarts[0].id < terminal.id && terminal.input?.phase === "TERMINAL" && terminal.input?.items?.[0]?.fix?.workflowId === f?.fix?.workflowId,
  `F: the fix started (event ${fixStarts[0]?.id}) before the TERMINAL publication (event ${terminal?.id}), which carries the link`);
check(F.summary.conclusion === "failure" && F.summary.aggregate === "FAILED", `F: the conclusion is unchanged: ${F.summary.aggregate} / ${F.summary.conclusion}`);
check(F.fixResult?.jobId === f?.fix?.jobId && F.fixResult?.actorId === owner, `F: the fix job's workflow ran with job ${F.fixResult?.jobId} for ${F.fixResult?.actorId}`);
check(F.duplicateStart === "WorkflowExecutionAlreadyStartedError", `F: a repeated start of the job's workflow is refused (${F.duplicateStart})`);
const p = P.summary.items[0];
check(p?.status === "PASSED" && !p.fix && requests.every((r) => r.check.verificationId !== P.summary.verificationId) && P.summary.conclusion === "success", `P: PASSED on the good preview, no fix requested, conclusion ${P.summary.conclusion}`);
check(p?.assertions?.every((a) => a.stepId === `position:${a.position}`) && p.assertions.map((a) => a.position).join(",") === "1,2", `P: assertion positions ${p?.assertions?.map((a) => a.stepId).join(", ")}`);
const o = O.summary.items[0];
check(o?.status === "FAILED" && !o.fix && requests.every((r) => r.check.verificationId !== O.summary.verificationId) && !O.facts.markers.some((m) => m.includes("prcheck-verified-fix")) && O.summary.conclusion === "failure",
  `O: not opted in: FAILED, no marker, no fix request, conclusion ${O.summary.conclusion}`);

await writeFile(join(out, "journey.json"), JSON.stringify({ failures, state, test: { id: test.id, revision: test.updatedAt }, duplicateStart: F.duplicateStart }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) failed; artifacts in ${out}` : `\nPR check Verified Fix seam journey passed; artifacts in ${out}`);
process.exit(failures.length ? 1 : 0);
