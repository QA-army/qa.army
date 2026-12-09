// SPDX-License-Identifier: MIT
// E2E journey for differential acceptance of Dynamic coverage inside one prCheckWorkflow (L2, behind
// DYNAMIC_DIFFERENTIAL_PATCH). One saved Dynamic Test whose distinguishing assertion holds on the good
// preview and not on the broken one:
//   A. head = good, base = broken: the head Run PASSES, the base Run FAILS the assertion, so
//      dynamicValidated is true and the conclusion stays success.
//   B. head = good, base = good: the base Run passes the assertion too, so it does not distinguish the
//      change: dynamicValidated is false and success becomes action_required.
//   C. 6 Dynamic Tests, each a subject, with a base: 6 head + 6 base Runs > 10, refused up front.
// Each check must start its base child only after its head child ended, admit the base Run with
// chargeable false (the head Run stays chargeable), and keep the base Run out of aggregate and counts.
//
//   TEMPORAL_ADDRESS, QA_ARMY_E2E_ARTIFACT_DIR, QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE as for verify-pr-check.mjs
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
const out = process.env.QA_ARMY_E2E_ARTIFACT_DIR ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-differential-")));
const state = await mkdtemp(join(tmpdir(), "qa-pr-check-differential-state-"));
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
const servers = { good: await serve(builds.good), broken: await serve(builds.broken), good2: await serve(builds.good) };
const url = (k) => `http://127.0.0.1:${servers[k].address().port}/`;
const sha = { good: await digest(builds.good), broken: await digest(builds.broken) };

const db = join(state, "runs.db");
const store = new SqliteStore(db);
const teamId = "team-pr-check-differential";
const at = new Date().toISOString();
const project = {
  teamId, id: crypto.randomUUID(), shortId: "prcdf", name: "PR Check Differential Project", url: url("good"), projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: url("good") },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
const ASSERTION = "The GitHub integration is shown as Connected";
const test = {
  teamId, id: crypto.randomUUID(), title: "Dynamic: GitHub shows Connected", enabled: true, platform: "web", settings: {},
  steps: [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: ASSERTION }],
  projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at,
};
await store.createProject(project);
await store.createTest(test);

const worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
  env: { ...process.env, TEMPORAL_ADDRESS: address, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: join(state, "evidence"), QA_ARMY_WORK_DIR: join(state, "work"), QA_ARMY_DEVICE_SLOTS: "2" },
  stdio: ["ignore", "pipe", "pipe"],
});
const workerLog = [];
worker.stdout.on("data", (d) => workerLog.push(String(d)));
worker.stderr.on("data", (d) => workerLog.push(String(d)));
const connection = await Connection.connect({ address });
const client = new WorkflowClient({ connection });
const stamp = Date.now().toString(36);
const subject = { testId: test.id, revision: test.updatedAt, assertion: ASSERTION };
const startCheck = (name, input) => {
  const verificationId = `vrf-l2-diff-${name}-${stamp}`;
  const full = { actorId: "actor-pr-check-differential", deliveryHash: createHash("sha256").update(verificationId).digest("hex"), teamId, projectId: project.id, repo: "QA-army/pr-check-fixture", prNumber: 7, verificationId, attempt: 1, ...input };
  return client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${verificationId}/1`, args: [full], workflowExecutionTimeout: "30 minutes" });
};

/** Parent history facts: each child's start and end order, admissions with their chargeable flag, the patch marker. */
function facts(history) {
  const events = history.events ?? [];
  const decode = (p) => JSON.parse(Buffer.from(p.payloads[0].data, "base64").toString("utf8"));
  const children = new Map();
  const timeline = [];
  for (const e of events) {
    const s = e.startChildWorkflowExecutionInitiatedEventAttributes;
    if (s) { children.set(String(e.eventId), s.workflowId); timeline.push({ id: Number(e.eventId), what: "start", child: s.workflowId }); }
    for (const key of ["childWorkflowExecutionCompletedEventAttributes", "childWorkflowExecutionFailedEventAttributes", "childWorkflowExecutionCanceledEventAttributes"]) {
      const c = e[key];
      if (c) timeline.push({ id: Number(e.eventId), what: "end", child: c.workflowExecution?.workflowId });
    }
  }
  const admissions = events.filter((e) => e.activityTaskScheduledEventAttributes?.activityType?.name === "admitPrCheckRun").map((e) => {
    const a = decode(e.activityTaskScheduledEventAttributes.input)[0] ?? decode(e.activityTaskScheduledEventAttributes.input);
    return { verificationId: a.check.verificationId, chargeable: a.chargeable ?? null, previewUrl: a.target.previewUrl };
  });
  const markers = events.filter((e) => e.markerRecordedEventAttributes).map((e) => {
    const d = e.markerRecordedEventAttributes.details?.["patch-data"]?.payloads?.[0]?.data;
    return d ? Buffer.from(d, "base64").toString("utf8") : e.markerRecordedEventAttributes.markerName;
  });
  return { timeline, admissions, markers };
}

const receipts = {};
try {
  const handles = {
    A: await startCheck("validated", { headSha: sha.good, previewUrl: url("good"), baseSha: sha.broken, basePreviewUrl: url("broken"), tests: [{ testId: test.id, revision: test.updatedAt, coverage: "dynamic" }], dynamicSubjects: [subject] }),
    B: await startCheck("not-validated", { headSha: sha.good, previewUrl: url("good"), baseSha: "b".repeat(40), basePreviewUrl: url("good2"), tests: [{ testId: test.id, revision: test.updatedAt, coverage: "dynamic" }], dynamicSubjects: [subject] }),
    C: await startCheck("over-cap", {
      headSha: sha.good, previewUrl: url("good"), baseSha: sha.broken, basePreviewUrl: url("broken"),
      tests: Array.from({ length: 13 }, (_, i) => ({ testId: `test-dyn-${i + 1}`, revision: at, coverage: "dynamic" })),
      dynamicSubjects: Array.from({ length: 13 }, (_, i) => ({ testId: `test-dyn-${i + 1}`, revision: at, assertion: "x" })),
    }),
  };
  for (const [name, handle] of Object.entries(handles)) {
    const summary = await handle.result();
    const history = await handle.fetchHistory();
    await mkdir(join(out, name), { recursive: true });
    await writeFile(join(out, name, "parent-history.json"), JSON.stringify(history, null, 1));
    await writeFile(join(out, name, "summary.json"), JSON.stringify(summary, null, 2));
    for (const item of [...summary.items, ...(summary.baseItems ?? [])].filter((i) => i.runId)) {
      const side = summary.items.includes(item) ? "head" : "base";
      await writeFile(join(out, name, `${side}-child-history.json`), JSON.stringify(await client.getHandle(item.childWorkflowId).fetchHistory(), null, 1));
    }
    const runs = {};
    for (const item of [...summary.items, ...(summary.baseItems ?? [])].filter((i) => i.runId)) runs[item.runId] = (await store.getRun(teamId, item.runId))?.input?.prCheck ?? null;
    receipts[name] = { summary, facts: facts(JSON.parse(JSON.stringify(history))), runs };
  }
} finally {
  worker.kill("SIGINT");
  await connection.close();
  for (const s of Object.values(servers)) s.close();
  await writeFile(join(out, "worker.log"), workerLog.join(""));
}

for (const name of ["A", "B"]) {
  const { summary, facts: f, runs } = receipts[name];
  const head = summary.items[0], base = summary.baseItems?.[0];
  const headEnd = f.timeline.find((t) => t.what === "end" && t.child === head.childWorkflowId);
  const baseStart = f.timeline.find((t) => t.what === "start" && t.child === base?.childWorkflowId);
  check(f.markers.some((m) => m.includes("prcheck-dynamic-differential")), `${name}: the parent recorded the prcheck-dynamic-differential patch marker`);
  check(Boolean(base) && base.childWorkflowId === `${summary.verificationId}-base/${test.id}/1`, `${name}: one base child, ${base?.childWorkflowId}`);
  check(headEnd && baseStart && baseStart.id > headEnd.id, `${name}: the base child started (event ${baseStart?.id}) after the head child ended (event ${headEnd?.id})`);
  const headAdmit = f.admissions.find((a) => a.verificationId === summary.verificationId);
  const baseAdmit = f.admissions.find((a) => a.verificationId.endsWith("-base"));
  check(headAdmit && headAdmit.chargeable === null && baseAdmit?.chargeable === false, `${name}: head admitted chargeable (flag absent), base admitted with chargeable false`);
  check(runs[head.runId]?.chargeable === true && runs[base?.runId]?.chargeable === false, `${name}: the Run rows record it: head chargeable ${runs[head.runId]?.chargeable}, base chargeable ${runs[base?.runId]?.chargeable}`);
  check(summary.items.length === 1 && Object.values(summary.counts).reduce((a, b) => a + b, 0) === 1, `${name}: the base Run is outside items and counts (${JSON.stringify(summary.counts)})`);
  check(head.status === "PASSED", `${name}: head Run ${head.runId} PASSED on the good preview (${head.status})`);
}
const A = receipts.A.summary, B = receipts.B.summary;
check(A.baseItems[0].status === "FAILED" && A.dynamicValidation?.dynamicValidated === true && A.conclusion === "success", `A: base Run ${A.baseItems[0].runId} FAILED on the broken preview, dynamicValidated ${A.dynamicValidation?.dynamicValidated}, conclusion ${A.conclusion} (${A.dynamicValidation?.reason})`);
check(B.baseItems[0].status === "PASSED" && B.dynamicValidation?.dynamicValidated === false && B.aggregate === "PASSED" && B.conclusion === "action_required", `B: base Run ${B.baseItems[0].runId} PASSED too, dynamicValidated ${B.dynamicValidation?.dynamicValidated}, aggregate ${B.aggregate}, conclusion ${B.conclusion} (${B.dynamicValidation?.subjects?.[0]?.reason})`);
const C = receipts.C;
check(C.summary.items.length === 13 && C.summary.items.every((i) => /^TOO_MANY_TESTS: 13 Tests selected plus 13 base Runs/.test(i.reason ?? "")) && C.facts.admissions.length === 0 && C.facts.timeline.length === 0 && C.summary.conclusion !== "success",
  `C: 13 head + 13 base Runs refused up front (${C.summary.items[0]?.reason}), ${C.facts.admissions.length} admissions, ${C.facts.timeline.length} child events, conclusion ${C.summary.conclusion}`);

await writeFile(join(out, "journey.json"), JSON.stringify({ failures, state, test: { id: test.id, revision: test.updatedAt } }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) failed; artifacts in ${out}` : `\nPR check differential journey passed; artifacts in ${out}`);
process.exit(failures.length ? 1 : 0);
