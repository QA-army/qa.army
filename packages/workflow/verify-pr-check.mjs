// SPDX-License-Identifier: MIT
// E2E journey for the PR check (L0): one saved Web Test, two PR previews of the same app (a good build
// and a deliberately broken one), one prCheckWorkflow per preview, each starting the reference
// testRunWorkflow as its child. The child runs the Test with e2e in Chromium against the preview and
// the reference agent on Bedrock. The journey passes only when the good preview's Run is PASSED and the
// broken preview's Run is FAILED on the same assertion, each with a judged frame, an MP4 replay that
// decodes, and an engine receipt read from the Run's own e2e report.
//
//   TEMPORAL_ADDRESS            a Temporal service for this journey (e.g. temporal server start-dev)
//   QA_ARMY_E2E_ARTIFACT_DIR    where receipts, frames and replays are written (default: a temp dir)
//   QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE: the Bedrock model the agent and judge use
// Needs ffmpeg and ffprobe on PATH and the e2e/web project installed (npm ci in e2e/web).
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { SqliteStore } from "./src/store/sqlite.ts";
import { LocalEvidenceStore } from "./src/runs/evidence.ts";

const here = dirname(fileURLToPath(import.meta.url));
const address = process.env.TEMPORAL_ADDRESS;
if (!address) throw new Error("Set TEMPORAL_ADDRESS to a Temporal service for this journey");
const out = process.env.QA_ARMY_E2E_ARTIFACT_DIR ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-")));
const state = await mkdtemp(join(tmpdir(), "qa-pr-check-state-"));
await mkdir(out, { recursive: true });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

// Two previews: the same app, one build deliberately broken.
const builds = { good: join(here, "fixtures/pr-target/good"), broken: join(here, "fixtures/pr-target/broken") };
async function buildDigest(dir) {
  const hash = createHash("sha1");
  for (const name of (await readdir(dir)).sort()) hash.update(name).update(await readFile(join(dir, name)));
  return hash.digest("hex");
}
function serve(dir) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html");
    const file = join(dir, path.replace(/^\/+/, ""));
    if (!file.startsWith(dir) || req.method !== "GET") { res.writeHead(404).end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": extname(file) === ".html" ? "text/html; charset=utf-8" : "application/octet-stream" }).end(body);
    } catch { res.writeHead(404).end("not found"); }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}
const servers = { good: await serve(builds.good), broken: await serve(builds.broken) };
const previewUrl = (v) => `http://127.0.0.1:${servers[v].address().port}/`;

// The saved Web Test, created as the reference API creates one (routes/projects.ts newProject, routes/tests.ts newTest).
const db = join(state, "runs.db");
const evidenceDir = join(state, "evidence");
const store = new SqliteStore(db);
const evidence = new LocalEvidenceStore(evidenceDir);
const teamId = "team-pr-check-l0";
const at = new Date().toISOString();
const project = {
  teamId, id: crypto.randomUUID(), shortId: "prcl0", name: "PR Check L0 Project", url: previewUrl("good"), projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: previewUrl("good") },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
const ASSERTION = "The GitHub integration is shown as Connected";
const test = {
  teamId, id: crypto.randomUUID(), title: "Open Project Integrations", enabled: true, platform: "web", settings: {},
  steps: [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: ASSERTION }],
  projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at,
};
await store.createProject(project);
await store.createTest(test);

// The worker: the reference runs and device workers with the Web lane, plus the PR check activities.
const worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
  env: { ...process.env, TEMPORAL_ADDRESS: address, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: evidenceDir, QA_ARMY_WORK_DIR: join(state, "work"), QA_ARMY_DEVICE_SLOTS: "2" },
  stdio: ["ignore", "pipe", "pipe"],
});
const workerLog = [];
worker.stdout.on("data", (d) => workerLog.push(String(d)));
worker.stderr.on("data", (d) => workerLog.push(String(d)));

const connection = await Connection.connect({ address });
const client = new WorkflowClient({ connection });
const verifications = {};
for (const variant of ["good", "broken"]) {
  const headSha = await buildDigest(builds[variant]);
  const verificationId = `vrf-l0-${variant}-${headSha.slice(0, 12)}`;
  const input = {
    actorId: "actor-pr-check-l0", deliveryHash: createHash("sha256").update(`delivery/${variant}/${headSha}`).digest("hex"),
    teamId, projectId: project.id, repo: "QA-army/pr-check-fixture", prNumber: variant === "good" ? 1 : 2, headSha, previewUrl: previewUrl(variant),
    verificationId, attempt: 1, tests: [{ testId: test.id, revision: test.updatedAt, coverage: "regression" }],
  };
  const workflowId = `prcheck/${verificationId}/1`;
  const handle = await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId, args: [input], workflowExecutionTimeout: "30 minutes" });
  // A duplicate start of the same verification attempt starts nothing new.
  let duplicate = "started-twice";
  try { await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId, args: [input] }); } catch (e) { duplicate = e instanceof WorkflowExecutionAlreadyStartedError ? "rejected" : String(e); }
  // The same delivery again, as the release owner sends it (Signal-With-Start): it signals the open parent.
  const resent = await client.signalWithStart("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId, args: [input], signal: "prEvent", signalArgs: [{ deliveryHash: input.deliveryHash, headSha }] });
  verifications[variant] = { input, workflowId, handle, duplicate, resentRunId: resent.signaledRunId };
}

// More than PR_CHECK_MAX_TESTS selected: refused up front, every Test named, none run.
const overCap = {
  actorId: "actor-pr-check-l0", deliveryHash: "0".repeat(64), teamId, projectId: project.id, repo: "QA-army/pr-check-fixture", prNumber: 9,
  headSha: await buildDigest(builds.good), previewUrl: previewUrl("good"), verificationId: `vrf-l1-overcap-${Date.now().toString(36)}`, attempt: 1,
  tests: Array.from({ length: 11 }, (_, i) => ({ testId: `test-over-cap-${i + 1}`, revision: at, coverage: i % 2 ? "dynamic" : "regression" })),
};
const overCapHandle = await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${overCap.verificationId}/1`, args: [overCap], workflowExecutionTimeout: "5 minutes" });

const receipts = {};
try {
  for (const [variant, v] of Object.entries(verifications)) {
    const summary = await v.handle.result();
    const description = await v.handle.describe();
    const item = summary.items[0];
    const childId = item.childWorkflowId;
    const child = client.getHandle(childId);
    const childDescription = await child.describe();
    const run = await store.getRun(teamId, item.runId);
    const dir = join(out, variant);
    await mkdir(dir, { recursive: true });
    const keep = async (name) => {
      const got = await evidence.get(teamId, item.runId, name);
      if (!got) return null;
      await writeFile(join(dir, name), got.bytes);
      return { name, sha256: got.sha256, bytes: got.bytes.length };
    };
    const judged = item.assertions.map((a) => a.judgedFrame).filter(Boolean);
    const kept = { report: await keep("report.json"), steps: await keep("steps.json"), video: await keep("video.mp4"), original: await keep("recording.webm"), judged: await Promise.all(judged.map(keep)), aiTrace: await keep("ai-trace.json") };
    let probe = null;
    try { probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_name,width,height,nb_read_frames", "-count_frames", "-of", "json", join(dir, "video.mp4")], { encoding: "utf8" })); } catch (e) { probe = { error: String(e).slice(0, 200) }; }
    const history = { parent: (await v.handle.fetchHistory()).events?.length ?? null, child: (await child.fetchHistory()).events?.length ?? null };
    await writeFile(join(dir, "parent-history.json"), JSON.stringify(await v.handle.fetchHistory(), null, 1));
    await writeFile(join(dir, "child-history.json"), JSON.stringify(await child.fetchHistory(), null, 1));
    const { evidenceFacts, statusStamp, ...runRest } = run ?? {};
    receipts[variant] = {
      parent: { workflowId: v.workflowId, runId: description.runId, status: description.status.name, duplicateStart: v.duplicate, resentRunId: v.resentRunId, historyEvents: history.parent },
      child: { workflowId: childId, runId: childDescription.runId, status: childDescription.status.name, parentWorkflowId: childDescription.raw?.workflowExecutionInfo?.parentExecution?.workflowId ?? null, historyEvents: history.child },
      summary, run: { ...runRest, statusStamp, evidenceFacts }, evidence: kept, replayProbe: probe,
    };
    await writeFile(join(dir, "receipt.json"), JSON.stringify(receipts[variant], null, 2));
  }
  const overCapSummary = await overCapHandle.result();
  const overCapHistory = await overCapHandle.fetchHistory();
  receipts.overCap = { summary: overCapSummary, childStarts: overCapHistory.events.filter((e) => e.startChildWorkflowExecutionInitiatedEventAttributes).length, admissions: overCapHistory.events.filter((e) => e.activityTaskScheduledEventAttributes?.activityType?.name === "admitPrCheckRun").length };
  await mkdir(join(out, "over-cap"), { recursive: true });
  await writeFile(join(out, "over-cap", "receipt.json"), JSON.stringify(receipts.overCap, null, 2));
  await writeFile(join(out, "over-cap", "parent-history.json"), JSON.stringify(overCapHistory, null, 1));
} finally {
  worker.kill("SIGINT");
  await connection.close();
  for (const s of Object.values(servers)) s.close();
  await writeFile(join(out, "worker.log"), workerLog.join(""));
}

const g = receipts.good, b = receipts.broken;
const gi = g.summary.items[0], bi = b.summary.items[0];
check(g.child.parentWorkflowId === g.parent.workflowId && b.child.parentWorkflowId === b.parent.workflowId, "each Run's testRunWorkflow is a child of its prCheckWorkflow");
check(gi.childWorkflowId === `${g.summary.verificationId}/${test.id}/1`, "child workflow ID is verificationId/testId/attempt");
check(g.parent.duplicateStart === "rejected" && b.parent.duplicateStart === "rejected", "a duplicate start of the same verification attempt is rejected");
check(g.parent.resentRunId === g.parent.runId && b.parent.resentRunId === b.parent.runId, "a repeated delivery (Signal-With-Start) signals the same open parent execution");
const publishes = async (variant) => {
  const h = JSON.parse(await readFile(join(out, variant, "parent-history.json"), "utf8"));
  const signals = h.events.filter((e) => e.workflowExecutionSignaledEventAttributes).length;
  const phases = h.events.filter((e) => e.activityTaskScheduledEventAttributes?.activityType?.name === "publishPrCheck").map((e) => JSON.parse(Buffer.from(e.activityTaskScheduledEventAttributes.input.payloads[0].data, "base64").toString()).phase);
  return { signals, phases };
};
for (const variant of ["good", "broken"]) {
  const p = await publishes(variant);
  check(p.phases.join(",") === "STARTED,TERMINAL" && p.signals === 1, `${variant}: published STARTED then TERMINAL (${p.phases.join(",")}); the repeated delivery was one handled signal (${p.signals})`);
}
const oc = receipts.overCap;
check(oc.summary.aggregate === "ERROR" && oc.summary.phase === "TERMINAL" && oc.summary.items.length === 11 && oc.summary.items.every((i) => i.reason?.startsWith("TOO_MANY_TESTS")) && oc.childStarts === 0 && oc.admissions === 0, `11 Tests are refused up front: ERROR, 11 items named, ${oc.admissions} admissions, ${oc.childStarts} children (conclusion ${oc.summary.conclusion})`);
check(g.summary.actorId === "actor-pr-check-l0" && g.summary.phase === "TERMINAL", "the summary carries actorId and phase TERMINAL");
check(gi.status === "PASSED" && g.summary.conclusion === "success", `good preview: Run ${gi.runId} PASSED, conclusion success (got ${gi.status}, ${g.summary.conclusion})`);
check(bi.status === "FAILED" && b.summary.conclusion === "failure", `broken preview: Run ${bi.runId} FAILED, conclusion failure (got ${bi.status}, ${b.summary.conclusion})`);
check(gi.runId !== bi.runId, "two distinct canonical Run IDs");
const ga = gi.assertions.find((a) => a.title === ASSERTION), ba = bi.assertions.find((a) => a.title === ASSERTION);
check(ga?.status === "PASSED" && ga.evaluated && ga.judgedFrame, "good: the saved assertion was judged PASSED on a judged frame");
check(ba?.status === "FAILED" && ba.evaluated && ba.judgedFrame, "broken: the same assertion was judged FAILED on a judged frame");
for (const [name, r, it] of [["good", g, gi], ["broken", b, bi]]) {
  check(it.engine?.runner?.name === "e2e" && it.engine?.engine?.name === "web", `${name}: the Run's e2e report names runner e2e and engine web (${JSON.stringify(it.engine?.runner)} ${JSON.stringify(it.engine?.engine)})`);
  check(typeof it.engine?.modelCalls === "number" && it.engine.modelCalls > 0 && it.engine.modelCalls === it.engine.reportModelCalls, `${name}: model calls from the Run's facts ${it.engine?.modelCalls} match its e2e report ${it.engine?.reportModelCalls}`);
  check((it.engine?.models ?? []).length > 0 && it.engine.models.every((m) => m.startsWith("amazon-bedrock/")), `${name}: provider/model from the Run's e2e report: ${(it.engine?.models ?? []).join(", ")}`);
  check(r.evidence.video && r.replayProbe?.streams?.[0]?.codec_name === "h264" && Number(r.replayProbe?.format?.duration) > 0, `${name}: replay MP4 decodes (${JSON.stringify(r.replayProbe?.streams?.[0])})`);
}
await writeFile(join(out, "journey.json"), JSON.stringify({ failures, out, state, test: { id: test.id, revision: test.updatedAt, steps: test.steps }, project: { id: project.id } }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) failed; artifacts in ${out}` : `\nPR check L0 journey passed; artifacts in ${out}`);
process.exit(failures.length ? 1 : 0);
