// SPDX-License-Identifier: MIT
// E2E journey for differential acceptance of a PR check's Dynamic coverage (ruling 2026-12-04).
//
// Takes one ACCEPTED planPrCheck plan (verify-plan-pr-check.mjs output) and the PR's head and base
// previews, saves each authored Dynamic Test as the reference API saves one, and runs them with the PR
// check runner (src/pr-check-worker.ts, prCheckWorkflow, unchanged): one prCheckWorkflow on the head
// preview and one on the base preview, each starting the reference testRunWorkflow as its child per
// Test. validateDynamic then decides each item from the Runs' own judged assertions: PASSED on the head
// and FAILED on the base. Both are recorded with Run IDs, judged frames and MP4 replays.
//
//   PLAN_DIR                    an attempt directory holding plan.json and dynamic-test.json
//   HEAD_URL, BASE_URL          the previews built from plan.key.headSha and plan.key.baseSha
//   TEMPORAL_ADDRESS            a Temporal service for this journey
//   QA_ARMY_E2E_ARTIFACT_DIR    where receipts, frames and replays are written
//   QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE: the Bedrock model the runner's agent and judge use
// Needs ffprobe on PATH and the e2e/web project installed, as verify-pr-check.mjs does.
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient } from "@temporalio/client";
import { SqliteStore } from "./src/store/sqlite.ts";
import { LocalEvidenceStore } from "./src/runs/evidence.ts";
import { baseVerificationId, validateDynamic } from "./src/temporal/dynamic-validation.ts";

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
for (const k of ["PLAN_DIR", "HEAD_URL", "BASE_URL", "TEMPORAL_ADDRESS", "QA_ARMY_E2E_ARTIFACT_DIR"]) if (!env[k]) throw new Error(`Set ${k}`);
const plan = JSON.parse(await readFile(join(resolve(env.PLAN_DIR), "plan.json"), "utf8"));
const dynamic = JSON.parse(await readFile(join(resolve(env.PLAN_DIR), "dynamic-test.json"), "utf8"));
const out = resolve(env.QA_ARMY_E2E_ARTIFACT_DIR);
const state = await mkdtemp(join(tmpdir(), "qa-dynamic-diff-"));
await mkdir(out, { recursive: true });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

if (plan.state !== "ACCEPTED") throw new Error(`plan is ${plan.state}; only an ACCEPTED plan is validated`);
const authored = dynamic.filter((d) => d.mode === "author");
if (authored.length === 0) throw new Error("the plan has no authored Dynamic Test");
const targets = { head: { sha: plan.key.headSha, previewUrl: env.HEAD_URL }, base: { sha: plan.key.baseSha, previewUrl: env.BASE_URL } };

// The Project and each authored Dynamic Test, saved as the reference API saves them (routes/projects.ts newProject, routes/tests.ts newTest).
const db = join(state, "runs.db"), evidenceDir = join(state, "evidence");
const store = new SqliteStore(db), evidence = new LocalEvidenceStore(evidenceDir);
const teamId = "team-dynamic-diff";
const at = new Date().toISOString();
const project = {
  teamId, id: crypto.randomUUID(), shortId: "dyndf", name: `${plan.key.repo} #${plan.key.prNumber}`, url: targets.head.previewUrl, projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: targets.head.previewUrl },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
await store.createProject(project);
const subjects = [];
for (const d of authored) {
  const test = { teamId, id: crypto.randomUUID(), title: d.referenceTest.name, enabled: true, platform: "web", settings: {}, steps: d.referenceTest.steps,
    projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at };
  await store.createTest(test);
  subjects.push({ testId: test.id, revision: test.updatedAt, assertion: d.distinguishingAssertion, index: d.index, name: test.title, steps: test.steps });
}

const worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
  env: { ...env, TEMPORAL_ADDRESS: env.TEMPORAL_ADDRESS, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: evidenceDir, QA_ARMY_WORK_DIR: join(state, "work"), QA_ARMY_DEVICE_SLOTS: "2" },
  stdio: ["ignore", "pipe", "pipe"],
});
const workerLog = [];
worker.stdout.on("data", (d) => workerLog.push(String(d)));
worker.stderr.on("data", (d) => workerLog.push(String(d)));

const connection = await Connection.connect({ address: env.TEMPORAL_ADDRESS });
const client = new WorkflowClient({ connection });
const verificationId = `vrf-l2-dyn-pr${plan.key.prNumber}-${plan.key.headSha.slice(0, 12)}-${Date.now().toString(36)}`;
const handles = {};
for (const [sideName, t] of Object.entries(targets)) {
  const input = {
    actorId: "actor-hermes-l2", deliveryHash: createHash("sha256").update(`${verificationId}/${sideName}`).digest("hex"),
    teamId, projectId: project.id, repo: plan.key.repo, prNumber: plan.key.prNumber, headSha: t.sha, previewUrl: t.previewUrl,
    verificationId: sideName === "head" ? verificationId : baseVerificationId(verificationId), attempt: 1,
    tests: subjects.map((s) => ({ testId: s.testId, revision: s.revision, coverage: "dynamic" })),
  };
  const workflowId = `prcheck/${input.verificationId}/1`;
  handles[sideName] = { input, workflowId, handle: await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId, args: [input], workflowExecutionTimeout: "30 minutes" }) };
}

const sides = {};
try {
  for (const [sideName, h] of Object.entries(handles)) {
    const summary = await h.handle.result();
    const dir = join(out, sideName);
    await mkdir(dir, { recursive: true });
    const items = [];
    for (const item of summary.items) {
      const tdir = join(dir, item.testId);
      await mkdir(tdir, { recursive: true });
      const keep = async (name) => {
        if (!item.runId) return null;
        const got = await evidence.get(teamId, item.runId, name);
        if (!got) return null;
        await writeFile(join(tdir, name), got.bytes);
        return { name, sha256: got.sha256, bytes: got.bytes.length };
      };
      const kept = { report: await keep("report.json"), steps: await keep("steps.json"), video: await keep("video.mp4"), original: await keep("recording.webm"),
        judged: await Promise.all(item.assertions.map((a) => a.judgedFrame).filter(Boolean).map(keep)) };
      let probe = null;
      if (kept.video) { try { probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_name,width,height", "-of", "json", join(tdir, "video.mp4")], { encoding: "utf8" })); } catch (e) { probe = { error: String(e).slice(0, 200) }; } }
      const child = client.getHandle(item.childWorkflowId);
      const childDescription = await child.describe().catch(() => null);
      const run = item.runId ? await store.getRun(teamId, item.runId) : null;
      const receipt = { item, child: childDescription ? { workflowId: item.childWorkflowId, runId: childDescription.runId, status: childDescription.status.name, parentWorkflowId: childDescription.raw?.workflowExecutionInfo?.parentExecution?.workflowId ?? null } : null,
        run: run ? { id: run.id, status: run.status, evidenceFacts: run.evidenceFacts ?? null } : null, evidence: kept, replayProbe: probe };
      await writeFile(join(tdir, "receipt.json"), JSON.stringify(receipt, null, 2));
      items.push(receipt);
    }
    await writeFile(join(dir, "summary.json"), JSON.stringify(summary, null, 2));
    await writeFile(join(dir, "parent-history.json"), JSON.stringify(await h.handle.fetchHistory(), null, 1));
    sides[sideName] = { workflowId: h.workflowId, previewUrl: h.input.previewUrl, sha: h.input.headSha, summary, items };
  }
} finally {
  worker.kill("SIGINT");
  await connection.close();
  await writeFile(join(out, "worker.log"), workerLog.join(""));
}

const validation = validateDynamic({
  verificationId, attempt: 1, head: targets.head, base: targets.base,
  subjects: subjects.map(({ testId, revision, assertion }) => ({ testId, revision, assertion })),
  headItems: sides.head.summary.items, baseItems: sides.base.summary.items,
});
await writeFile(join(out, "dynamic-validation.json"), JSON.stringify(validation, null, 2));

for (const s of subjects) {
  const v = validation.subjects.find((x) => x.testId === s.testId);
  const hr = sides.head.items.find((r) => r.item.testId === s.testId), br = sides.base.items.find((r) => r.item.testId === s.testId);
  check(hr?.child?.parentWorkflowId === sides.head.workflowId && br?.child?.parentWorkflowId === sides.base.workflowId, `${s.name}: each Run's testRunWorkflow is a child of its side's prCheckWorkflow`);
  for (const [n, r] of [["head", hr], ["base", br]]) {
    check(r?.item.engine?.runner?.name === "e2e" && (r?.item.engine?.models ?? []).every((m) => m.startsWith("amazon-bedrock/")) && r?.item.engine?.modelCalls > 0, `${s.name}: ${n} Run ${r?.item.runId} ran on e2e with ${(r?.item.engine?.models ?? []).join(", ")} (${r?.item.engine?.modelCalls} model calls)`);
    check(r?.evidence.video && r.replayProbe?.streams?.[0]?.codec_name === "h264" && Number(r.replayProbe?.format?.duration) > 0, `${s.name}: ${n} replay MP4 decodes`);
  }
  check(v?.head.status === "PASSED" && v?.head.assertion === "PASSED", `${s.name}: head Run ${v?.head.runId} ${v?.head.status}, distinguishing assertion ${v?.head.assertion}`);
  check(v?.base?.assertion === "FAILED", `${s.name}: base Run ${v?.base?.runId} ${v?.base?.status}, distinguishing assertion ${v?.base?.assertion}`);
}
check(validation.dynamicValidated, `dynamicValidated ${validation.dynamicValidated}: ${validation.reason}`);
await writeFile(join(out, "journey.json"), JSON.stringify({ failures, out, state, verificationId, plan: { key: plan.key, planDigest: plan.planDigest }, targets, subjects, workflows: { head: sides.head.workflowId, base: sides.base.workflowId } }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) failed; artifacts in ${out}` : `\nDynamic differential journey passed; artifacts in ${out}`);
process.exit(failures.length ? 1 : 0);
