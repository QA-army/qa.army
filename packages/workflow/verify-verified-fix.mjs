// SPDX-License-Identifier: MIT
// E2E journey for Verified Fix on the PR check's child path, local first (no GitHub write).
//
//   1. The PR's preview (its exact head, built locally) fails the saved Test: prCheckWorkflow's child
//      testRunWorkflow Run is FAILED on the exact assertion, judged on a frame.
//   2. The parent's trigger (verified-fix-trigger.ts, as the pr-check.ts snippet places it) requests one
//      fix job keyed fix:{verificationId}:{attempt}:{failedRunId} and starts verifiedFixWorkflow once.
//   3. The Hermes fix Soldier (platform #274 hermes-fix.py and SOUL.md, verbatim) proposes a patch; the
//      verbatim #273 validatePatch accepts it; it is committed to a local qa-army/fix/* branch.
//   4. The fix commit is built as its own local preview; the same saved Test revision runs there as a
//      testRunWorkflow child of the fix workflow, and the same assertion must be PASSED on a judged frame.
//   5. The draft PR request and body (#273 draftPrBody) are prepared, not sent. The check keeps FAILED.
//   6. Wallet: one 5-unit hold, the verification Run at 0 units; a retried checkpoint (injected faults
//      after the hold and after the bind), a repeated request and a duplicate workflow start add nothing.
//
//   DOGFOOD_CLONE     a local clone of the PR's repository holding PR_JSON's head and base
//   PR_JSON           the PR as read from GitHub (repository, repositoryId, number, headRef, headSha, baseSha, state, fork)
//   SAVED_TEST_JSON   the saved Test as `qa-army tests get --json` returns it
//   TEMPORAL_ADDRESS, QA_ARMY_E2E_ARTIFACT_DIR, QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE (as verify-pr-check.mjs)
//   HERMES_ROOT, HERMES_PYTHON, HERMES_MODEL; AWS_CONFIG_FILE (a credential_process profile, as verify-plan-pr-check.mjs)
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";
import { SqliteStore } from "./src/store/sqlite.ts";
import { LocalEvidenceStore } from "./src/runs/evidence.ts";
import { createLocalFixCloud, LocalFixWallet, LocalGitPublisher } from "./src/fix/local-fix-cloud.ts";
import { verifiedFixKey } from "./src/temporal/verified-fix-trigger.ts";
import { changedLineCount, verifiedFixPolicy } from "./src/fix/verified-fix.ts";

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
for (const k of ["DOGFOOD_CLONE", "PR_JSON", "SAVED_TEST_JSON", "TEMPORAL_ADDRESS", "QA_ARMY_E2E_ARTIFACT_DIR", "HERMES_ROOT", "HERMES_PYTHON"]) if (!env[k]) throw new Error(`Set ${k}`);
const clone = resolve(env.DOGFOOD_CLONE);
const pr = JSON.parse(await readFile(env.PR_JSON, "utf8"));
const saved = JSON.parse(await readFile(env.SAVED_TEST_JSON, "utf8")).test;
const out = resolve(env.QA_ARMY_E2E_ARTIFACT_DIR);
const state = await mkdtemp(join(tmpdir(), "qa-verified-fix-"));
await mkdir(out, { recursive: true });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

// A commit's preview: its tree, served as a static host serves it (a missing path is the host's 404 page).
const servers = [];
async function servePreview(sha) {
  const dir = join(state, `preview-${sha.slice(0, 12)}`);
  await mkdir(dir, { recursive: true });
  execFileSync("sh", ["-c", `git -C '${clone}' archive ${sha} | tar -x -C '${dir}'`]);
  const notFound = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>404</title></head><body><main><h1>This page doesn’t exist</h1><p>404: NOT_FOUND</p></main></body></html>';
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html");
    const file = join(dir, path.replace(/^\/+/, ""));
    try {
      if (!file.startsWith(dir) || req.method !== "GET") throw new Error("no");
      const body = await readFile(file);
      res.writeHead(200, { "content-type": extname(file) === ".html" ? "text/html; charset=utf-8" : "application/octet-stream" }).end(body);
    } catch { res.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end(notFound); }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}/`;
}
const fixPreviews = new Map();
const headPreview = await servePreview(pr.headSha);

// The registered Project and the saved Test at its version, as the reference API stores them.
const db = join(state, "runs.db"), evidenceDir = join(state, "evidence");
const store = new SqliteStore(db), evidence = new LocalEvidenceStore(evidenceDir);
// Local evidence store owner IDs are [A-Za-z0-9-]: the Workspace ID wsp_d683… is stored as wsp-d683….
const teamId = "wsp-d6835645f2e14a3ba834e94a219bdbf7";
const at = new Date().toISOString();
const project = {
  teamId, id: saved.project_id, shortId: "dogfd", name: "pr-testing-dogfood", url: headPreview, projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: headPreview },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
const steps = saved.steps.filter((s) => s.enabled).sort((a, b) => a.position - b.position).map((s) => ({ type: s.type, title: s.instruction }));
const ASSERTION = saved.steps.find((s) => s.type === "assert").instruction;
const test = { teamId, id: saved.id, title: saved.name, enabled: true, platform: "web", settings: {}, steps,
  projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: saved.created_at, updatedAt: saved.updated_at };
await store.createProject(project);
await store.createTest(test);

// The local Cloud: jobs, wallet (100 units open), the clone as publisher, fix previews, the Soldier.
const owner = "usr_local_owner";
const wallet = new LocalFixWallet(join(out, "wallet.json"), teamId, 100);
const publisher = new LocalGitPublisher(clone, pr, { name: "QA.army Engineering", email: "engineering@qa.army" });
const soulPath = join(here, "hermes/fix/SOUL.md");
const cloud = createLocalFixCloud({
  dir: join(out, "job"), store, publisher, wallet, pr, appOrigin: "local:", faults: { afterReserve: 1, afterBind: 1 },
  workspace: { id: teamId, slug: "pr-testing-dogfood", ownerActorId: owner, optedIn: true },
  async resolveFixTarget(sha) {
    if (!fixPreviews.has(sha)) fixPreviews.set(sha, await servePreview(sha));
    return { url: fixPreviews.get(sha) };
  },
  soldier: {
    python: env.HERMES_PYTHON, hermesRoot: env.HERMES_ROOT, harness: join(here, "hermes/fix/hermes-fix.py"), soulPath,
    soulSha256: createHash("sha256").update(await readFile(soulPath)).digest("hex"),
    model: env.HERMES_MODEL || "us.anthropic.claude-sonnet-4-6", provider: "bedrock", baseUrl: "https://bedrock-runtime.us-west-2.amazonaws.com",
    env: Object.fromEntries(["AWS_CONFIG_FILE", "AWS_PROFILE"].filter((k) => env[k]).map((k) => [k, env[k]])),
  },
});

// Seat 1's worker, unchanged: the runs and device queues (prCheckWorkflow activities, testRunWorkflow, the e2e Web lane).
const worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
  env: { ...env, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: evidenceDir, QA_ARMY_WORK_DIR: join(state, "work"), QA_ARMY_DEVICE_SLOTS: "2" },
  stdio: ["ignore", "pipe", "pipe"],
});
const workerLog = [];
worker.stdout.on("data", (d) => workerLog.push(String(d)));
worker.stderr.on("data", (d) => workerLog.push(String(d)));

// The Verified Fix workers: qa-fix-control (workflows + the Cloud's checkpoints) and qa-fix-hermes (one claim at a time).
const native = await NativeConnection.connect({ address: env.TEMPORAL_ADDRESS });
const control = await Worker.create({ connection: native, taskQueue: "qa-fix-control", workflowsPath: join(here, "src/temporal/verified-fix-workflows.ts"),
  activities: { requestVerifiedFix: cloud.requestVerifiedFix, checkpointVerifiedFix: cloud.checkpointVerifiedFix, observeFixVerification: cloud.observeFixVerification } });
const soldier = await Worker.create({ connection: native, taskQueue: "qa-fix-hermes", activities: { answerFixClaim: cloud.answerFixClaim }, maxConcurrentActivityTaskExecutions: 1 });
const running = Promise.all([control.run(), soldier.run()]);

const connection = await Connection.connect({ address: env.TEMPORAL_ADDRESS });
const client = new WorkflowClient({ connection });
const verificationId = `vrf-l2-fix-dogfood${pr.number}-${pr.headSha.slice(0, 12)}-${Date.now().toString(36)}`;
const input = {
  actorId: "actor-github-app", deliveryHash: createHash("sha256").update(`${verificationId}/delivery`).digest("hex"),
  teamId, projectId: project.id, repo: pr.repository, prNumber: pr.number, headSha: pr.headSha, previewUrl: headPreview, verificationId, attempt: 1,
  tests: [{ testId: test.id, revision: test.updatedAt, coverage: "regression" }],
  verifiedFix: { optedIn: true, ownerActorId: owner, maxJobs: 1 },
};
const parentId = `prcheck/${verificationId}/1`;
const receipts = {};
let fixResult = null, fixWorkflowId = null, duplicates = {};
try {
  const parent = await client.start("prCheckWorkflowWithFix", { taskQueue: "qa-fix-control", workflowId: parentId, args: [input], workflowExecutionTimeout: "30 minutes" });
  const summary = await parent.result();
  receipts.check = summary;
  const link = summary.fixes[0];
  fixWorkflowId = link?.workflowId ?? null;
  if (!link?.jobId) throw new Error(`no fix job: ${JSON.stringify(summary.fixes)}`);

  // Repeats while the job runs: the same request key, and a second start of the same workflow ID.
  duplicates.request = await cloud.requestVerifiedFix({ key: link.key, actorId: owner, check: { ...input, previewUrl: headPreview }, failed: { testId: test.id, revision: test.updatedAt, runId: link.failedRunId, assertion: link.failedAssertion, position: summary.items[0].assertions.find((a) => a.status === "FAILED")?.position } });
  try { await client.start("verifiedFixWorkflow", { taskQueue: "qa-fix-control", workflowId: link.workflowId, args: [{ jobId: link.jobId, actorId: owner }] }); duplicates.start = "started-twice"; }
  catch (e) { duplicates.start = e instanceof WorkflowExecutionAlreadyStartedError ? "rejected" : String(e); }

  const fixHandle = client.getHandle(link.workflowId);
  fixResult = await fixHandle.result();
  const ledgerBefore = wallet.snapshot().ledger.length;
  duplicates.checkpointAfterDone = await cloud.checkpointVerifiedFix({ jobId: link.jobId, actorId: owner });
  duplicates.ledgerUnchangedAfterDone = wallet.snapshot().ledger.length === ledgerBefore;

  // Evidence of both Runs and both workflows.
  const job = cloud.jobs()[link.jobId];
  receipts.job = job;
  const keep = async (runId, dir) => {
    await mkdir(dir, { recursive: true });
    const names = ["report.json", "steps.json", "video.mp4", "recording.webm"];
    const run = await store.getRun(teamId, runId);
    const judged = (await evidence.list(teamId, runId)).map((i) => i.name).filter((n) => /judged\.png$/.test(n));
    const kept = {};
    for (const name of [...names, ...judged]) { const got = await evidence.get(teamId, runId, name); if (got) { await writeFile(join(dir, name), got.bytes); kept[name] = got.sha256; } }
    let probe = null;
    try { probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_name,width,height", "-of", "json", join(dir, "video.mp4")], { encoding: "utf8" })); } catch (e) { probe = { error: String(e).slice(0, 200) }; }
    const { evidenceFacts, statusStamp, ...rest } = run ?? {};
    await writeFile(join(dir, "run.json"), JSON.stringify({ ...rest, statusStamp, evidenceFacts }, null, 2));
    return { runId, kept, probe };
  };
  const redItem = summary.items[0];
  receipts.red = { item: redItem, child: (await client.getHandle(redItem.childWorkflowId).describe()).raw?.workflowExecutionInfo?.parentExecution?.workflowId ?? null, ...(await keep(redItem.runId, join(out, "red-run"))) };
  const greenWorkflowId = `fix/${link.jobId}/${test.id}/verify`;
  const green = await client.getHandle(greenWorkflowId).describe();
  const greenRun = await store.getRun(teamId, job.verification_run_id);
  receipts.green = { workflowId: greenWorkflowId, status: green.status.name, parent: green.raw?.workflowExecutionInfo?.parentExecution?.workflowId ?? null, runStatus: greenRun?.status, previewUrl: job.fix_preview_url, ...(await keep(job.verification_run_id, join(out, "green-run"))) };
  receipts.verificationRead = cloud.events.find((e) => e.event === "verification-read")?.detail ?? null;
  receipts.patch = publisher.diff(pr.headSha, job.fix_head_sha);
  await writeFile(join(out, "patch.diff"), receipts.patch + "\n");
  await writeFile(join(out, "parent-history.json"), JSON.stringify(await parent.fetchHistory(), null, 1));
  await writeFile(join(out, "fix-history.json"), JSON.stringify(await fixHandle.fetchHistory(), null, 1));
} finally {
  control.shutdown(); soldier.shutdown();
  await running.catch(() => {});
  worker.kill("SIGINT");
  await connection.close();
  for (const s of servers) s.close();
  await writeFile(join(out, "worker.log"), workerLog.join(""));
}

const s = receipts.check, red = s.items[0], job = receipts.job, w = wallet.snapshot();
const redAssertion = red.assertions.find((a) => a.title === ASSERTION);
check(red.status === "FAILED" && s.conclusion === "failure", `red: Run ${red.runId} FAILED on the PR head preview, check conclusion ${s.conclusion}`);
check(redAssertion?.status === "FAILED" && redAssertion.evaluated && Boolean(redAssertion.judgedFrame), `red: the saved assertion was judged FAILED on ${redAssertion?.judgedFrame}`);
check(receipts.red.child === parentId, `red: its testRunWorkflow is a child of ${parentId}`);
check(s.fixes.length === 1 && s.fixes[0].key === verifiedFixKey(verificationId, 1, red.runId) && s.fixes[0].state === "REQUESTED", `parent requested one fix job ${s.fixes[0]?.jobId}, key ${s.fixes[0]?.key}`);
check(red.fix?.jobId === s.fixes[0].jobId && s.conclusion === "failure", "the item links the fix job, and the original head keeps conclusion failure");
check(duplicates.request && duplicates.request.jobId === s.fixes[0].jobId && duplicates.request.created === false, "a repeated request returns the same job");
check(duplicates.start === "rejected", `a second start of ${fixWorkflowId} is rejected`);
check(fixResult?.state === "DONE" && fixResult.outcome === "DRAFT_PREPARED", `fix job ended ${fixResult?.outcome}`);
const changed = job.patch_json?.files ?? [];
const lines = changed.reduce((n, f) => n + changedLineCount(execFileSync("git", ["-C", clone, "show", `${pr.headSha}:${f.path}`], { encoding: "utf8" }), f.content), 0);
check(changed.length >= 1 && lines <= verifiedFixPolicy.maxChangedLines && job.fix_branch?.startsWith("qa-army/fix/"), `patch: ${changed.map((f) => f.path).join(", ")}, ${lines} changed line(s), on local ${job.fix_branch} @ ${job.fix_head_sha?.slice(0, 12)}`);
check(receipts.green.parent === fixWorkflowId && receipts.green.status === "COMPLETED", `green: ${receipts.green.workflowId} is a testRunWorkflow child of ${fixWorkflowId}`);
const ga = receipts.verificationRead?.assertion;
check(receipts.verificationRead?.status === "PASSED" && ga?.title === ASSERTION && ga.position === job.assertion_position && ga.status === "PASSED" && ga.evaluated && Boolean(ga.judgedFrame), `green: Run ${job.verification_run_id} PASSED the same assertion on ${ga?.judgedFrame} (fix preview ${receipts.green.previewUrl})`);
for (const [n, r] of [["red", receipts.red], ["green", receipts.green]]) check(r.probe?.streams?.[0]?.codec_name === "h264" && Number(r.probe?.format?.duration) > 0, `${n}: replay MP4 decodes`);
const draft = JSON.parse(await readFile(join(out, "job", "draft-pr-request.json"), "utf8"));
check(draft.draft === true && draft.head === job.fix_branch && draft.base === pr.headRef && draft.body.includes(red.runId) && draft.body.includes(job.verification_run_id), `draft PR request prepared (not sent): ${draft.head} → ${draft.base}, body links failed ${red.runId} and passed ${job.verification_run_id}`);
const holds = Object.values(w.holds);
const ops = w.ledger.map((l) => l.op);
check(holds.length === 1 && holds[0].units === 5 && holds[0].state === "RESERVED" && w.available === w.opening - 5 && ops.filter((o) => o === "reserve").length === 1, `wallet: one 5-unit hold (${w.opening} → ${w.available} available), ledger ${ops.join(", ")}`);
check(ops.includes("reserve-replay") && ops.includes("bind-replay") && cloud.events.filter((e) => e.event === "fault-injected").length === 2, "the retried checkpoints (faults after the hold and after the bind) replayed without a second charge");
check(holds[0].verificationRunId === job.verification_run_id && w.ledger.filter((l) => l.op.startsWith("bind")).every((l) => l.units === 0), "the verification Run is bound to the hold at 0 units");
check(duplicates.ledgerUnchangedAfterDone && duplicates.checkpointAfterDone?.state === "DONE", "a checkpoint after DONE changes nothing");
await writeFile(join(out, "receipt.json"), JSON.stringify({ failures, verificationId, parentId, fixWorkflowId, fixResult, duplicates, receipts: { ...receipts, patch: undefined }, wallet: w, events: cloud.events, state }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) failed; artifacts in ${out}` : `\nVerified Fix journey passed; artifacts in ${out}`);
process.exit(failures.length ? 1 : 0);
