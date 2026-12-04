// SPDX-License-Identifier: MIT
// E2E journey for Web sign-in in the PR check: Tests that start with a login step, run by the reference
// testRunWorkflow as children of prCheckWorkflow. The child leases one Test Account from the reference
// TestUserPool (provisionUser) and releases it in its finally (releaseUser), on success, failure and
// cancel. The worker resolves the account inside activities; the e2e child gets it as QAARMY_USER_* and
// fills the password as an e2e secret (https://e2e.com/docs/authentication).
//
// The journey passes only when:
//   - the Test whose claim holds after sign-in is PASSED, and the control whose claim is false is FAILED
//   - both Tests run in one PR check with one Test Account, so the second Run's lease waits for the first's
//     release (one exclusive lease per Run)
//   - a third Run, cancelled while its runner is signed in, is cancelled and still releases its lease
//   - no Workflow history holds the Test Account's email or password, and no Run evidence holds the password
//
//   TEMPORAL_ADDRESS               a Temporal service for this journey (e.g. temporal server start-dev)
//   QA_ARMY_SIGNIN_URL             the app's URL; a signed-out visit must land on its sign-in screen
//   QA_ARMY_SIGNIN_CLAIM           what is on screen once signed in (the PASSED Test's assertion)
//   QA_ARMY_SIGNIN_FALSE_CLAIM     what is not (the FAILED control's assertion)
//   QA_ARMY_TEST_USERS             exactly one Test Account, {"users":[{"email","password","label"}]} (the worker's pool)
//   QA_ARMY_E2E_ARTIFACT_DIR       where receipts are written (default: a temp dir)
//   QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE: the Bedrock model the agent and judge use
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient } from "@temporalio/client";
import { SqliteStore } from "./src/store/sqlite.ts";

const here = dirname(fileURLToPath(import.meta.url));
const need = (name) => { const v = process.env[name]; if (!v) throw new Error(`Set ${name} for this journey`); return v; };
const address = need("TEMPORAL_ADDRESS");
const appUrl = need("QA_ARMY_SIGNIN_URL");
const CLAIM = need("QA_ARMY_SIGNIN_CLAIM");
const FALSE_CLAIM = need("QA_ARMY_SIGNIN_FALSE_CLAIM");
// Read here only to prove they never reach a history or the evidence; never printed.
const accounts = JSON.parse(need("QA_ARMY_TEST_USERS")).users ?? [];
if (accounts.length !== 1) throw new Error("QA_ARMY_TEST_USERS must hold exactly one Test Account: the journey proves the lease is exclusive");
const secretValues = { email: accounts[0].email, password: accounts[0].password };
const out = process.env.QA_ARMY_E2E_ARTIFACT_DIR ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-signin-")));
const state = await mkdtemp(join(tmpdir(), "qa-pr-check-signin-state-"));
await mkdir(out, { recursive: true });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

const db = join(state, "runs.db");
const evidenceDir = join(state, "evidence");
const workDir = join(state, "work");
const store = new SqliteStore(db);
const teamId = "team-pr-check-signin";
const at = new Date().toISOString();
const project = {
  teamId, id: crypto.randomUUID(), shortId: "prcsi", name: "PR Check Sign-in Project", url: appUrl, projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: appUrl },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
const newTest = (title, claim) => ({
  teamId, id: crypto.randomUUID(), title, enabled: true, platform: "web", settings: {},
  steps: [{ type: "login", title: "Sign in with the Test Account" }, { type: "assert", title: claim }],
  projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at,
});
const signedIn = newTest("Sign in and see the Workspace", CLAIM);
const control = newTest("Sign in and see another Workspace (control)", FALSE_CLAIM);
await store.createProject(project);
for (const t of [signedIn, control]) await store.createTest(t);

// Two device slots and one Test Account: the two Runs could run at once, so only the lease serializes them.
const worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
  env: { ...process.env, TEMPORAL_ADDRESS: address, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: evidenceDir, QA_ARMY_WORK_DIR: workDir, QA_ARMY_DEVICE_SLOTS: "2" },
  stdio: ["ignore", "pipe", "pipe"],
});
const workerLog = [];
worker.stdout.on("data", (d) => workerLog.push(String(d)));
worker.stderr.on("data", (d) => workerLog.push(String(d)));

const connection = await Connection.connect({ address });
const client = new WorkflowClient({ connection });
const stamp = Date.now().toString(36);
const headSha = createHash("sha1").update(appUrl).digest("hex");
const inputFor = (verificationId, tests) => ({
  actorId: "actor-pr-check-signin", deliveryHash: createHash("sha256").update(verificationId).digest("hex"),
  teamId, projectId: project.id, repo: "QA-army/pr-check-fixture", prNumber: 3, headSha, previewUrl: appUrl,
  verificationId, attempt: 1, tests: tests.map((t) => ({ testId: t.id, revision: t.updatedAt, coverage: "dynamic" })),
});

/** Activity schedules and completions in a history, by type, with their decoded results and times. */
function activities(history) {
  const scheduled = new Map();
  const found = [];
  for (const e of history.events ?? []) {
    const s = e.activityTaskScheduledEventAttributes;
    if (s) scheduled.set(String(e.eventId), s.activityType?.name);
    const c = e.activityTaskCompletedEventAttributes;
    if (c) {
      const data = c.result?.payloads?.[0]?.data;
      const value = data ? JSON.parse(Buffer.from(data, "base64").toString("utf8") || "null") : undefined;
      found.push({ type: scheduled.get(String(c.scheduledEventId)), result: value, at: e.eventTime });
    }
  }
  return found;
}
/** Every byte a history carries, raw and with its payloads decoded. */
function historyText(history) {
  const raw = JSON.stringify(history);
  const decoded = [];
  JSON.stringify(history, (key, value) => { if (key === "data" && typeof value === "string") decoded.push(Buffer.from(value, "base64").toString("utf8")); return value; });
  return `${raw}\n${decoded.join("\n")}`;
}
const timeOf = (t) => (typeof t === "string" ? Date.parse(t) : Number(t?.seconds ?? 0) * 1000 + Math.floor(Number(t?.nanos ?? 0) / 1e6));
async function filesUnder(dir) {
  const files = [];
  for (const name of await readdir(dir).catch(() => [])) {
    const path = join(dir, name);
    if ((await stat(path)).isDirectory()) files.push(...(await filesUnder(path)));
    else files.push(path);
  }
  return files;
}

const receipt = { project: { id: project.id, url: appUrl }, tests: { signedIn: signedIn.id, control: control.id }, runs: {} };
const histories = [];
try {
  // 1. One PR check, two sign-in Tests, one Test Account.
  const both = inputFor(`vrf-l1-signin-${stamp}`, [signedIn, control]);
  const handle = await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${both.verificationId}/1`, args: [both], workflowExecutionTimeout: "40 minutes" });
  const summary = await handle.result();
  const parentHistory = await handle.fetchHistory();
  await writeFile(join(out, "parent-history.json"), JSON.stringify(parentHistory, null, 1));
  histories.push({ name: "parent", history: parentHistory });
  const leases = {};
  for (const [key, t] of [["signedIn", signedIn], ["control", control]]) {
    const item = summary.items.find((i) => i.testId === t.id);
    const child = client.getHandle(item.childWorkflowId);
    const history = await child.fetchHistory();
    await writeFile(join(out, `${key}-child-history.json`), JSON.stringify(history, null, 1));
    histories.push({ name: key, history });
    const acts = activities(history);
    const provision = acts.find((a) => a.type === "provisionUser");
    const release = acts.find((a) => a.type === "releaseUser");
    const run = await store.getRun(teamId, item.runId);
    leases[key] = { provisionedAt: timeOf(provision?.at), releasedAt: timeOf(release?.at) };
    receipt.runs[key] = {
      runId: item.runId, childWorkflowId: item.childWorkflowId, status: item.status, reason: item.reason ?? null,
      lease: provision?.result ?? null, released: Boolean(release), testAccount: run?.input?.testAccount ?? null,
      provisionedAt: provision?.at ?? null, releasedAt: release?.at ?? null,
    };
  }
  check(receipt.runs.signedIn.status === "PASSED", `signed-in claim after login is PASSED (Run ${receipt.runs.signedIn.runId}: ${receipt.runs.signedIn.status})`);
  check(receipt.runs.control.status === "FAILED", `false claim after login is FAILED, not ERROR (Run ${receipt.runs.control.runId}: ${receipt.runs.control.status})`);
  for (const key of ["signedIn", "control"]) {
    const r = receipt.runs[key];
    check(typeof r.lease === "string" && r.lease.length > 0, `${key}: provisionUser leased a Test Account by reference (${r.lease})`);
    check(r.released, `${key}: releaseUser ran in the child's finally`);
    check(r.testAccount?.label && !JSON.stringify(r.testAccount).includes("@"), `${key}: the Run records the account by label (${r.testAccount?.label} #${r.testAccount?.number}), no email`);
  }
  const [first, second] = [leases.signedIn, leases.control].sort((a, b) => a.provisionedAt - b.provisionedAt);
  check(second.provisionedAt >= first.releasedAt, `one exclusive lease: the second Run got the account ${Math.round((second.provisionedAt - first.releasedAt) / 1000)} s after the first released it`);
  check(summary.conclusion === "failure", `the PR check concludes failure (the control failed): ${summary.conclusion}`);

  // 2. A Run cancelled while signed in still releases its lease.
  const one = inputFor(`vrf-l1-signin-cancel-${stamp}`, [signedIn]);
  const cancelHandle = await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${one.verificationId}/1`, args: [one], workflowExecutionTimeout: "20 minutes" });
  const childId = `${one.verificationId}/${signedIn.id}/1`;
  const deadline = Date.now() + 5 * 60_000;
  for (;;) {
    const d = await client.getHandle(childId).describe().catch(() => null);
    const running = (d?.raw?.pendingActivities ?? []).some((a) => a.activityType?.name === "runFlow" && (a.state === 2 || a.state === "PENDING_ACTIVITY_STATE_STARTED"));
    if (running) break;
    if (Date.now() > deadline) throw new Error("the cancel Run's runFlow never started");
    await new Promise((done) => setTimeout(done, 500));
  }
  await new Promise((done) => setTimeout(done, Number(process.env.QA_ARMY_SIGNIN_CANCEL_AFTER_MS ?? 8000)));
  await cancelHandle.cancel();
  const cancelled = await cancelHandle.result().then(() => "completed", (e) => e?.cause?.name ?? e?.name ?? String(e));
  const cancelChild = client.getHandle(childId);
  for (let i = 0; i < 120 && (await cancelChild.describe()).status.name === "RUNNING"; i++) await new Promise((done) => setTimeout(done, 500));
  const cancelHistory = await cancelChild.fetchHistory();
  const cancelParentHistory = await cancelHandle.fetchHistory();
  await writeFile(join(out, "cancel-child-history.json"), JSON.stringify(cancelHistory, null, 1));
  await writeFile(join(out, "cancel-parent-history.json"), JSON.stringify(cancelParentHistory, null, 1));
  histories.push({ name: "cancel", history: cancelHistory }, { name: "cancel-parent", history: cancelParentHistory });
  const cancelActs = activities(cancelHistory);
  // The child's own input names its Run.
  const startedWith = cancelHistory.events?.[0]?.workflowExecutionStartedEventAttributes?.input?.payloads?.[0]?.data;
  const cancelRunId = startedWith ? JSON.parse(Buffer.from(startedWith, "base64").toString("utf8")).runId ?? null : null;
  const cancelRun = cancelRunId ? await store.getRun(teamId, cancelRunId) : null;
  receipt.runs.cancel = {
    childWorkflowId: childId, parentResult: cancelled, childStatus: (await cancelChild.describe()).status.name, runId: cancelRunId ?? null, runStatus: cancelRun?.status ?? null,
    lease: cancelActs.find((a) => a.type === "provisionUser")?.result ?? null, released: cancelActs.some((a) => a.type === "releaseUser"),
    markedCancelled: cancelActs.some((a) => a.type === "markCancelled"),
  };
  check(/Cancel/i.test(cancelled), `the cancelled PR check ends cancelled (${cancelled})`);
  check(/^CANCEL/.test(receipt.runs.cancel.childStatus), `its child is cancelled (${receipt.runs.cancel.childStatus})`);
  check(receipt.runs.cancel.runStatus === "cancelled", `its Run row is cancelled (${receipt.runs.cancel.runStatus})`);
  check(receipt.runs.cancel.markedCancelled, "the child marked its Run cancelled (markCancelled)");
  check(typeof receipt.runs.cancel.lease === "string" && receipt.runs.cancel.released, `the cancelled Run leased (${receipt.runs.cancel.lease}) and released its Test Account`);
} finally {
  worker.kill("SIGINT");
  await connection.close();
  await writeFile(join(out, "worker.log"), workerLog.join(""));
}

// 3. No credential in any history; no password in any Run's evidence or runner output.
for (const { name, history } of histories) {
  const text = historyText(history);
  check(!text.includes(secretValues.email) && !text.includes(secretValues.password), `${name} history holds neither the Test Account's email nor its password`);
}
const leaks = [];
for (const file of [...(await filesUnder(evidenceDir)), ...(await filesUnder(workDir))]) {
  if (/\.(png|jpe?g|webp|mp4|webm|zip|db)$/i.test(file)) continue;
  const text = await readFile(file, "utf8").catch(() => "");
  if (text.includes(secretValues.password)) leaks.push(file.slice(state.length + 1));
}
receipt.passwordInEvidence = leaks;
check(leaks.length === 0, `no Run evidence or runner output holds the password (${leaks.length} files do)`);
check(!workerLog.join("").includes(secretValues.password) && !workerLog.join("").includes(secretValues.email), "the worker log holds neither");

receipt.state = state;
receipt.failures = failures;
await writeFile(join(out, "signin.json"), JSON.stringify(receipt, null, 2));
console.log(failures.length === 0 ? "\nsign-in journey: all checks passed" : `\nsign-in journey: ${failures.length} checks failed`);
process.exit(failures.length === 0 ? 0 : 1);
