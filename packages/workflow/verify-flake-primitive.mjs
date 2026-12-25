// SPDX-License-Identifier: MIT
// E2E journey for the flake primitive (FLAKE_RERUN_PATCH): what a Run is called when its Test fails once.
// The real testRunWorkflow and activities run on a real Temporal service against a small shop served on
// loopback. The step driver reads the shop over HTTP instead of driving a browser, so no model is called.
//   FLAKY  - the shop is wrong once, then right on the one rerun with nothing changed.
//   FAILED - the shop is wrong both times, or the Test is not safe to repeat (it says so).
//   ERROR  - QA.army's own trouble, on the first execution or on the rerun, or a check its judge could not
//            decide. Never FLAKY, never FAILED.
//   PASSED - a clean pass, also when QA.army's fallback runner had to finish a step.
//
//   TEMPORAL_ADDRESS (required), QA_ARMY_E2E_ARTIFACT_DIR (optional, for receipt.json)
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient } from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";
import { EngineError } from "./src/runs/engine.ts";
import { classifyE2eStepFailure } from "./src/runs/e2e/step-runner.ts";
import { MemoryEvidenceStore } from "./src/runs/evidence.ts";
import { checkConclusion, passesReleaseGate, statusReason } from "./src/status/run-status.ts";
import { SqliteStore } from "./src/store/sqlite.ts";
import { createActivities } from "./src/temporal/activities.ts";
import { createPrCheckActivities } from "./src/temporal/pr-check-activities.ts";
import { DEVICE_QUEUE, FIRST_FAILURE_PREFIX, MIDSCENE_QUEUE, RUNS_QUEUE, WORKFLOW_TYPE } from "./src/temporal/shared.ts";

const address = process.env.TEMPORAL_ADDRESS;
if (!address) throw new Error("Set TEMPORAL_ADDRESS to a Temporal service for this journey");
const here = dirname(fileURLToPath(import.meta.url));
const workflowsPath = join(here, "src/temporal/workflows.ts");
const state = await mkdtemp(join(tmpdir(), "qa-flake-primitive-"));
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

// The shop. /flaky shows the wrong total on its first visit only; /broken always does.
const visits = {};
const shop = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  visits[path] = (visits[path] ?? 0) + 1;
  const wrong = path === "/broken" || path === "/delete" || (path !== "/healthy" && path !== "/fallback" && visits[path] === 1);
  res.writeHead(200, { "content-type": "text/html" }).end(`<h1>Cart</h1><p>Total ${wrong ? "$0.00" : "$42.00"}</p>`);
});
await new Promise((done) => shop.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${shop.address().port}`;

const teamId = "team-flake-primitive";
const store = new SqliteStore(join(state, "runs.db"));
const evidence = new MemoryEvidenceStore();
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const sessions = {};
const scenarioOf = (job) => new URL(job.targetUrl).pathname.slice(1);
const pages = new Map();
const stepSessions = {
  async acquire(input) {
    const name = scenarioOf(input.job);
    const n = (sessions[name] = (sessions[name] ?? 0) + 1);
    if (name === "no-browser" || (name === "rerun-error" && n === 2)) {
      throw new EngineError("BROWSER_UNAVAILABLE", "No browser could be started", { stage: "setup", retryable: false });
    }
    return {
      sessionId: `${name}-${n}`, leaseId: `lease-${name}-${n}`, runId: input.runId, teamId: input.teamId, lane: "real",
      stickyTaskQueue: null, endpointRef: `journey:${name}-${n}`, provider: "journey",
      device: { provider: "journey", name: "HTTP reader", os: "any", kind: "browser" },
      viewport: { width: 1280, height: 720 }, recordingStartEpochMs: Date.now(), targetOrigin: origin,
    };
  },
  async runStep(input) {
    const { session, job, step, stepOrdinal, attempt, runner } = input;
    const name = scenarioOf(job);
    const base = { stepId: input.stepId, stepOrdinal, attempt, runner, durationMs: 5, modelCalls: 0, observedUrl: job.targetUrl, replayStartOffsetMs: stepOrdinal * 10, replayEndOffsetMs: stepOrdinal * 10 + 5 };
    if (step.type === "act") {
      if (name === "fallback" && runner === "e2e") return { ...base, status: "BLOCKED", failureCode: "NOT_ACTIONABLE", reason: "The button is drawn on a canvas" };
      if (name === "rerun-blocked" && session.sessionId.endsWith("-2")) return { ...base, status: "BLOCKED", failureCode: "POLICY_DENIED", reason: "The step was not allowed" };
      pages.set(session.sessionId, await (await fetch(job.targetUrl)).text());
      return { ...base, status: "PASSED" };
    }
    const shot = `step-${stepOrdinal}-a${attempt}.png`;
    await evidence.put(session.teamId, session.runId, shot, png);
    // The judge answers "inconclusive": the error the e2e runner reports, through the worker's own classifier.
    if (name === "undecided" || (name === "rerun-undecided" && session.sessionId.endsWith("-2"))) {
      return { ...base, ...classifyE2eStepFailure({ stepType: "assert", error: { code: "ASSERTION_INCONCLUSIVE", message: "The link target cannot be read from the screenshot" } }), screenshotKey: shot };
    }
    const seen = /Total (\S+)</.exec(pages.get(session.sessionId))[1];
    return seen === "$42.00"
      ? { ...base, status: "PASSED", reason: `The total is ${seen}`, screenshotKey: shot }
      : { ...base, status: "FAILED", failureCode: "ASSERTION_FAILED", reason: `The total is ${seen}, not $42.00`, screenshotKey: shot };
  },
  async finalize(input) {
    const { session } = input;
    // "no-recording": the rerun's recorder dies, so the first execution's video would still be there.
    if (session.sessionId !== "no-recording-2") {
      await evidence.put(input.teamId, input.runId, "video.mp4", new TextEncoder().encode(`recording of ${session.sessionId}`));
    }
    return { sessionId: session.sessionId, leaseId: session.leaseId, videoKey: "video.mp4", recordingStartEpochMs: session.recordingStartEpochMs, durationMs: 100, closureVerified: true };
  },
};

const activities = createActivities({ store, evidence, engines: { real: { name: "unused", async run() { throw new Error("the step driver runs every step"); } } }, stepSessions });
const { readPrCheckRun } = createPrCheckActivities({ store, evidence });

const connection = await Connection.connect({ address });
const native = await NativeConnection.connect({ address });
const workers = await Promise.all([
  Worker.create({ connection: native, taskQueue: RUNS_QUEUE, workflowsPath, activities }),
  Worker.create({ connection: native, taskQueue: DEVICE_QUEUE, activities }),
  Worker.create({ connection: native, taskQueue: MIDSCENE_QUEUE, activities }),
]);
const running = workers.map((w) => w.run());
const client = new WorkflowClient({ connection });
const receipt = [];

async function runTest(name, act = "Open the cart") {
  const runId = crypto.randomUUID();
  const testId = crypto.randomUUID();
  const steps = [{ type: "act", title: act }, { type: "assert", title: "The cart total is $42.00" }];
  const at = new Date().toISOString();
  await store.createRun({
    teamId, id: runId, type: "test", status: "queued", source: "github_app", platform: "web", deviceModel: null, projectId: "project-shop", testId,
    userName: null, executionMode: "fast", autoRetryCount: null, input: { steps, testId, platform: "web", testTitle: name }, output: null, testPlan: null,
    error: null, stepResults: null, durationMs: null, webhookUrl: null, webhookStatus: null, externalRef: null, createdAt: at, startedAt: null, completedAt: null,
  });
  const job = { runId, teamId, projectId: "project-shop", testId, testTitle: name, steps, platform: "web", deviceModel: null, executionMode: "fast", targetUrl: `${origin}/${name}` };
  const handle = await client.start(WORKFLOW_TYPE, { taskQueue: RUNS_QUEUE, workflowId: `flake-${runId}`, args: [{ teamId, runId, job }] });
  await handle.result();
  await Worker.runReplayHistory({ workflowsPath }, await handle.fetchHistory());
  const run = await store.getRun(teamId, runId);
  const { status, facts, statusRules } = run.statusStamp;
  const item = await readPrCheckRun({ teamId, runId, testId, childEnded: "completed" });
  const names = (await evidence.list(teamId, runId)).map((e) => e.name);
  const read = async (file) => { const got = await evidence.get(teamId, runId, file); return got ? new TextDecoder().decode(got.bytes) : null; };
  const result = { name, status, statusRules, confirmation: facts.confirmation ?? null, retries: facts.retries, executions: sessions[name] ?? 0, visits: visits[`/${name}`] ?? 0, prItem: item.status, prReason: item.reason, error: run.error?.code ?? null, why: statusReason(status, facts, run.error?.message ?? run.output?.description) };
  receipt.push(result);
  return { ...result, run, names, read };
}

try {
  const flaky = await runTest("flaky");
  check(flaky.status === "FLAKY" && flaky.confirmation?.rerun === "PASS", `fails, then passes on the rerun: FLAKY (got ${flaky.status})`);
  check(flaky.executions === 2 && flaky.visits === 2, `the Test ran exactly twice (${flaky.executions})`);
  check(flaky.confirmation?.reason === "The total is $0.00, not $42.00", "the stamp keeps what failed first");
  check(flaky.prItem === "FLAKY" && flaky.prReason.includes("$0.00"), `the PR item is FLAKY and names the first failure (${flaky.prReason})`);
  check(!passesReleaseGate(flaky.status) && checkConclusion(flaky.status) === "success", "FLAKY never passes a release gate; the PR default is unchanged");
  const firstSteps = JSON.parse(await flaky.read(`${FIRST_FAILURE_PREFIX}steps.json`));
  check(firstSteps.steps.at(-1).status === "FAILED" && JSON.parse(await flaky.read("steps.json")).steps.at(-1).status === "PASSED", "both executions' step records are kept, apart");
  check((await flaky.read(`${FIRST_FAILURE_PREFIX}video.mp4`)) === "recording of flaky-1" && (await flaky.read("video.mp4")) === "recording of flaky-2", "both recordings are kept, apart");
  check(flaky.names.includes(`${FIRST_FAILURE_PREFIX}step-2-a1.png`), "the first failure's screenshot is kept");
  check(flaky.run.externalRef.attempts.length === 1 && flaky.run.externalRef.attempts[0].code === "TEST_FAILED", "the first execution is noted on the Run");

  const broken = await runTest("broken");
  check(broken.status === "FAILED" && broken.confirmation?.rerun === "FAILED" && broken.executions === 2, `fails twice: FAILED, with no third execution (got ${broken.status}, ${broken.executions})`);
  check(broken.why.endsWith("It failed again on the rerun."), broken.why);

  const healthy = await runTest("healthy");
  check(healthy.status === "PASSED" && healthy.confirmation === null && healthy.executions === 1, `a clean pass runs once: PASSED (got ${healthy.status})`);

  const fallback = await runTest("fallback");
  check(fallback.status === "PASSED" && fallback.retries === 1 && fallback.executions === 1, `QA.army's fallback runner is not a flake: PASSED (got ${fallback.status})`);

  const noBrowser = await runTest("no-browser");
  check(noBrowser.status === "ERROR" && noBrowser.confirmation === null && noBrowser.visits === 0, `no browser on the first execution: ERROR, no flake rerun (got ${noBrowser.status})`);

  const rerunError = await runTest("rerun-error");
  check(rerunError.status === "ERROR" && rerunError.error === "RERUN_UNVERIFIED" && rerunError.confirmation?.rerun === "NO_VERDICT", `the rerun has no browser: ERROR, neither FLAKY nor FAILED (got ${rerunError.status})`);
  check(rerunError.why.includes("$0.00") && rerunError.why.includes("BROWSER_UNAVAILABLE"), rerunError.why);

  const rerunBlocked = await runTest("rerun-blocked");
  check(rerunBlocked.status === "ERROR" && rerunBlocked.error === "RERUN_UNVERIFIED", `the rerun is blocked: ERROR (got ${rerunBlocked.status})`);

  const undecided = await runTest("undecided");
  check(undecided.status === "ERROR" && undecided.confirmation === null && undecided.executions === 1, `the judge cannot decide a check: ERROR, not FAILED, and no flake rerun (got ${undecided.status}, ${undecided.executions})`);
  check(undecided.why.includes("cannot be read from the screenshot") && undecided.prItem === "ERROR", `the Run and the PR item say why (${undecided.why})`);

  const rerunUndecided = await runTest("rerun-undecided");
  check(rerunUndecided.status === "ERROR" && rerunUndecided.error === "RERUN_UNVERIFIED", `the judge cannot decide the rerun: ERROR (got ${rerunUndecided.status})`);

  const noRecording = await runTest("no-recording");
  check(noRecording.status === "ERROR" && noRecording.error === "RERUN_UNVERIFIED", `the rerun passes but has no recording of its own: ERROR, not FLAKY (got ${noRecording.status})`);

  const mutating = await runTest("delete", "Delete the saved cart");
  check(mutating.status === "FAILED" && mutating.confirmation?.rerun === "NOT_RUN" && mutating.executions === 1, `a Test that deletes data is not repeated: FAILED (got ${mutating.status}, ${mutating.executions})`);
  check(mutating.why.includes('Not rerun: the step "Delete the saved cart" changes data.'), mutating.why);
} finally {
  for (const w of workers) w.shutdown();
  await Promise.allSettled(running);
  await native.close();
  await connection.close();
  shop.close();
  if (process.env.QA_ARMY_E2E_ARTIFACT_DIR) {
    await mkdir(process.env.QA_ARMY_E2E_ARTIFACT_DIR, { recursive: true });
    await writeFile(join(process.env.QA_ARMY_E2E_ARTIFACT_DIR, "receipt.json"), JSON.stringify({ journey: "flake-primitive", failures, runs: receipt }, null, 2));
  }
  await rm(state, { recursive: true, force: true });
}
console.log(failures.length ? `FAILED: ${failures.length} check(s)` : "PASSED: flake primitive");
process.exit(failures.length ? 1 : 0);
