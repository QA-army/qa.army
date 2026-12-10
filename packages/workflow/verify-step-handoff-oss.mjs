// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveStepHandoff, validateStepHandoffMapping } from "./dist/temporal/plan-step-handoff.js";
import { FileStepHandoffLedgerStore, StepHandoffLedgerStore } from "./dist/temporal/step-handoff-ledger.js";

const WORKFLOW_DIR = dirname(fileURLToPath(import.meta.url));
const E2E_WEB_DIR = join(WORKFLOW_DIR, "e2e", "web");
const REPO_ROOT = resolve(WORKFLOW_DIR, "../..");
const E2E_BIN = join(REPO_ROOT, "node_modules", ".bin", "e2e");

assert.ok(existsSync(E2E_BIN), `Missing e2e CLI at ${E2E_BIN}`);
assert.ok(existsSync(join(E2E_WEB_DIR, "node_modules")), `Run npm --prefix packages/workflow/e2e/web ci first`);

async function listen(server) {
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen).listen(0, "127.0.0.1", resolveListen);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function runPlainLanguageWeb({ planFile, outRelDir, targetUrl }) {
  return new Promise((resolveRun, rejectRun) => {
    const outAbsDir = join(E2E_WEB_DIR, outRelDir);
    const child = spawn(
      E2E_BIN,
      ["run", "--config", join(E2E_WEB_DIR, "e2e.config.ts"), "--output", outRelDir, "--reporter", "json", "tests/workspace/plain-language.e2e.ts"],
      {
        cwd: E2E_WEB_DIR,
        env: {
          ...process.env,
          CI: "1",
          NO_COLOR: "1",
          QAARMY_NO_AGENT: "1",
          QAARMY_TARGET_URL: targetUrl,
          QAARMY_PLAN_FILE: planFile,
          E2E_OUTPUT: outAbsDir,
          QAARMY_VIDEO: "off",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", rejectRun);
    child.on("exit", (code) => resolveRun({ code, stdout, stderr }));
  });
}

let projectSeq = 0;
let integrationsBroken = false;
let wrongWorkspaceMode = false;
let failDeleteOnce = false;
let integrationsHits = 0;
let suffixHits = 0;
let existingSeedProject = null;
const projects = new Map();
const createdIds = [];
const deletedIds = [];

const appServer = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const authed = req.headers["x-qa-auth"] === "tok_oss_1";

  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><title>QA.army Fixture</title><body>
      <h1>Workspace Ready</h1>
      <button id="create-project-btn" type="button">Create a Project</button>
      <div id="result"></div>
      <script>
        document.getElementById("create-project-btn").addEventListener("click", async () => {
          const r = await fetch("/api/projects", { method: "POST" });
          const d = await r.json();
          document.getElementById("result").innerHTML =
            '<div id="project-badge" data-project-id="' + d.id + '" data-workspace-id="' + d.workspaceId + '">Visible ' + d.id + '</div>';
        });
      </script>
    </body></html>`);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/projects") {
    const id = `prj_oss_${++projectSeq}`;
    const workspaceId = wrongWorkspaceMode ? "wsp_wrong_tenant" : "wsp_app_1";
    projects.set(id, { id, workspaceId, owner: "run" });
    createdIds.push(id);
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ id, workspaceId }));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/existing-project") {
    if (!authed) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    if (!existingSeedProject) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "none" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(existingSeedProject));
    return;
  }

  const prjMatch = /^\/api\/projects\/([^/]+)$/.exec(url.pathname);
  if (prjMatch) {
    const id = decodeURIComponent(prjMatch[1]);
    if (!authed) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "missing explicit auth header" }));
      return;
    }
    if (req.method === "GET") {
      const rec = projects.get(id);
      if (!rec) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(rec));
      return;
    }
    if (req.method === "DELETE") {
      if (failDeleteOnce) {
        failDeleteOnce = false;
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "transient delete outage" }));
        return;
      }
      if (!projects.delete(id)) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      deletedIds.push(id);
      res.writeHead(204);
      res.end();
      return;
    }
  }

  if (req.method === "POST" && url.pathname.endsWith("/generate-first-test")) {
    suffixHits++;
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  const intMatch = /^\/projects\/([^/]+)\/integrations$/.exec(url.pathname);
  if (req.method === "GET" && intMatch) {
    integrationsHits++;
    const id = decodeURIComponent(intMatch[1]);
    if (!projects.has(id)) {
      res.writeHead(404, { "content-type": "text/html" });
      res.end("<h1>Project not found</h1>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (integrationsBroken) {
      res.end(`<!doctype html><html><body><h1>Integrations Error</h1><div id="broken-state">500</div></body></html>`);
      return;
    }
    res.end(`<!doctype html><html><body><h1 id="integrations-heading">Integrations</h1><span id="integrations-prj" data-active-project="${id}">Project ${id}</span></body></html>`);
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

const origin = await listen(appServer);
const tempRoot = await mkdtemp(join(tmpdir(), "qa-step-handoff-oss-"));
const e2eVerifyOutRoot = `.e2e/step-handoff-oss-${process.pid}`;

const consumerTest = {
  workspaceId: "wsp_qa_1",
  projectId: "prj_qa_1",
  testId: "tst_open_integrations",
  name: "Open Project Integrations",
  version: 1,
  enabled: true,
  requiredAccountRole: "owner",
  steps: [
    { id: "c1", position: 1, type: "act", title: "Navigate to /projects/{{handoff.projectId}}/integrations on the current origin.", enabled: true },
    { id: "c2", position: 2, type: "assert", title: "Integrations heading visible", enabled: true },
  ],
};

const onboardSourceV1 = {
  workspaceId: "wsp_qa_1",
  projectId: "prj_qa_1",
  testId: "tst_onboard_new_project",
  name: "Onboard a new Project",
  version: 1,
  enabled: true,
  requiredAccountRole: "owner",
  steps: [
    { id: "s1", position: 1, type: "act", title: "Navigate to / on the current origin.", enabled: true },
    { id: "s2", position: 2, type: "assert", title: "Workspace Ready visible", enabled: true },
    { id: "s3", position: 3, type: "act", title: "Create a Project", enabled: true },
    { id: "s4", position: 4, type: "assert", title: "Verify the new Project is visible in Workspace", enabled: true },
    { id: "s5", position: 5, type: "act", title: "Generate the first Test", enabled: true },
  ],
};

function buildWebPlan({ runId, attemptNo, mapping, ledgerFile, allowExistingStateReuse }) {
  return {
    key: `run-${runId}`,
    context: null,
    steps: [
      { type: "act", title: "Navigate to /projects/{{handoff.projectId}}/integrations on the current origin." },
      { type: "assert", title: "Integrations heading visible", selector: "#integrations-heading" },
    ],
    stepHandoff: {
      runId,
      attemptNo,
      mappingId: mapping.mappingId,
      sourceTestId: mapping.sourceTestId,
      sourceTestName: mapping.sourceTestName,
      sourceTestVersion: mapping.sourceTestVersion,
      includedStepOrdinalEnd: mapping.includedStepOrdinalEnd,
      omittedStepCount: mapping.omittedStepIds.length,
      allowExistingStateReuse,
      expectedWorkspaceId: "wsp_app_1",
      sourceSteps: [
        { type: "act", title: "Navigate to / on the current origin." },
        { type: "assert", title: "Workspace Ready visible", selector: "h1" },
        { type: "act", title: "Create a Project", selector: "#create-project-btn" },
        { type: "assert", title: "Verify the new Project is visible", selector: "#project-badge" },
      ],
      existingStateProbe: { url: "/api/existing-project", headers: { "x-qa-auth": "tok_oss_1" } },
      verifyReadback: { urlTemplate: "/api/projects/{{handoff.projectId}}", headers: { "x-qa-auth": "tok_oss_1" } },
      cleanupDelete: { urlTemplate: "/api/projects/{{handoff.projectId}}", headers: { "x-qa-auth": "tok_oss_1" } },
      ledgerFile,
    },
  };
}

try {
  // 1. Cold Run (1 simulated Hermes planning call) -> omits Step 5 -> creates, verifies, passes, cleans up.
  let hermesCalls = 0;
  const coldResolution = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, onboardSourceV1],
    invokeHermesPlanner: async () => {
      hermesCalls++;
      return {
        status: "RESOLVED",
        summary: "Selected Onboard a new Project Steps 1-4.",
        sourceTestId: onboardSourceV1.testId,
        sourceTestVersion: onboardSourceV1.version,
        includedStepIds: ["s1", "s2", "s3", "s4"],
        omittedStepIds: ["s5"],
        terminalAssertStepId: "s4",
        outputs: [
          { name: "projectId", type: "id", redactionClass: "PUBLIC_IDENTIFIER", extractHint: "Project ID" },
          { name: "workspaceId", type: "id", redactionClass: "PUBLIC_IDENTIFIER", extractHint: "Workspace ID" },
        ],
        cleanupStrategy: { kind: "API_DELETE", endpointTemplate: "/api/projects/{{handoff.projectId}}", reverseOrder: true },
      };
    },
  });
  assert.equal(hermesCalls, 1);
  assert.equal(coldResolution.status, "RESOLVED");
  const pinnedMapping = coldResolution.mapping;
  assert.ok(pinnedMapping);

  const run1LedgerFile = join(tempRoot, "run1-ledger.json");
  const run1PlanFile = join(tempRoot, "run1-plan.json");
  await writeFile(run1PlanFile, JSON.stringify(buildWebPlan({ runId: "run_1", attemptNo: 1, mapping: pinnedMapping, ledgerFile: run1LedgerFile, allowExistingStateReuse: false })));
  const run1 = await runPlainLanguageWeb({ planFile: run1PlanFile, outRelDir: `${e2eVerifyOutRoot}/out-run1`, targetUrl: origin });
  assert.equal(run1.code, 0, `Run 1 failed: ${run1.stdout}\n${run1.stderr}`);
  const run1Ledger = await FileStepHandoffLedgerStore.open(run1LedgerFile);
  assert.equal(run1Ledger.getRecord("run_1", 1)?.cleanupStatus, "CLEANED_UP");
  assert.equal(run1Ledger.getRecord("run_1", 1)?.verifiedOutputs?.projectId, "prj_oss_1");
  assert.equal(suffixHits, 0);
  assert.equal(projects.size, 0);

  // 2. Warm Run: pinned mapping revalidates with 0 Hermes calls, creates distinct prj_oss_2, passes, cleans up.
  const warmResolution = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, onboardSourceV1],
    pinnedMapping,
    invokeHermesPlanner: async () => {
      throw new Error("Warm Run must not invoke Hermes");
    },
  });
  assert.equal(warmResolution.hermesCalls, 0);
  const run2PlanFile = join(tempRoot, "run2-plan.json");
  const run2LedgerFile = join(tempRoot, "run2-ledger.json");
  await writeFile(run2PlanFile, JSON.stringify(buildWebPlan({ runId: "run_2", attemptNo: 1, mapping: warmResolution.mapping, ledgerFile: run2LedgerFile, allowExistingStateReuse: false })));
  const run2 = await runPlainLanguageWeb({ planFile: run2PlanFile, outRelDir: `${e2eVerifyOutRoot}/out-run2`, targetUrl: origin });
  assert.equal(run2.code, 0, `Run 2 failed: ${run2.stdout}\n${run2.stderr}`);
  const run2Ledger = await FileStepHandoffLedgerStore.open(run2LedgerFile);
  assert.equal(run2Ledger.getRecord("run_2", 1)?.verifiedOutputs?.projectId, "prj_oss_2");
  assert.equal(run2Ledger.getRecord("run_2", 1)?.cleanupStatus, "CLEANED_UP");
  assert.equal(projects.size, 0);

  // 3. Pre-existing Project: REUSED_EXISTING_STATE -> 0 creates, 0 deletions, pre-seeded Project intact.
  existingSeedProject = { id: "prj_seed_existing", projectId: "prj_seed_existing", workspaceId: "wsp_app_1", owner: "preexisting" };
  projects.set("prj_seed_existing", existingSeedProject);
  const createdBeforeReuse = createdIds.length;
  const deletedBeforeReuse = deletedIds.length;
  const run3PlanFile = join(tempRoot, "run3-plan.json");
  const run3LedgerFile = join(tempRoot, "run3-ledger.json");
  await writeFile(run3PlanFile, JSON.stringify(buildWebPlan({ runId: "run_3", attemptNo: 1, mapping: pinnedMapping, ledgerFile: run3LedgerFile, allowExistingStateReuse: true })));
  const run3 = await runPlainLanguageWeb({ planFile: run3PlanFile, outRelDir: `${e2eVerifyOutRoot}/out-run3`, targetUrl: origin });
  assert.equal(run3.code, 0, `Run 3 reuse failed: ${run3.stdout}\n${run3.stderr}`);
  const run3Ledger = await FileStepHandoffLedgerStore.open(run3LedgerFile);
  assert.equal(run3Ledger.getRecord("run_3", 1)?.mode, "REUSED_EXISTING_STATE");
  assert.equal(run3Ledger.getRecord("run_3", 1)?.cleanupStatus, "NOT_NEEDED");
  assert.equal(createdIds.length, createdBeforeReuse);
  assert.equal(deletedIds.length, deletedBeforeReuse);
  assert.equal(projects.has("prj_seed_existing"), true);
  existingSeedProject = null;

  // 4. Source assertion edit -> invalidates mapping -> 1 replan.
  const editedSource = { ...onboardSourceV1, version: 2 };
  let replanCalls = 0;
  const replanned = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, editedSource],
    pinnedMapping,
    invokeHermesPlanner: async () => {
      replanCalls++;
      return {
        status: "RESOLVED",
        summary: "Replanned against v2.",
        sourceTestId: editedSource.testId,
        sourceTestVersion: 2,
        includedStepIds: ["s1", "s2", "s3", "s4"],
        omittedStepIds: ["s5"],
        terminalAssertStepId: "s4",
        outputs: pinnedMapping.outputs,
        cleanupStrategy: pinnedMapping.cleanupStrategy,
      };
    },
  });
  assert.equal(replanCalls, 1);
  assert.equal(replanned.mapping?.provenance.invalidatedMappingId, pinnedMapping.mappingId);

  // 5. Broken Integrations after successful setup -> consumer fails truthfully & setup Project STILL deleted.
  integrationsBroken = true;
  const run5PlanFile = join(tempRoot, "run5-plan.json");
  const run5LedgerFile = join(tempRoot, "run5-ledger.json");
  await writeFile(run5PlanFile, JSON.stringify(buildWebPlan({ runId: "run_5", attemptNo: 1, mapping: pinnedMapping, ledgerFile: run5LedgerFile, allowExistingStateReuse: false })));
  const run5 = await runPlainLanguageWeb({ planFile: run5PlanFile, outRelDir: `${e2eVerifyOutRoot}/out-run5`, targetUrl: origin });
  assert.notEqual(run5.code, 0, "Expected broken Integrations consumer to fail");
  const run5Ledger = await FileStepHandoffLedgerStore.open(run5LedgerFile);
  assert.equal(run5Ledger.getRecord("run_5", 1)?.cleanupStatus, "CLEANED_UP");
  assert.equal(projects.has(run5Ledger.getRecord("run_5", 1)?.verifiedOutputs?.projectId), false);
  integrationsBroken = false;

  // 6. Broken setup Step 4 (wrong Workspace) -> stops before consumer (integrationsHits unchanged).
  wrongWorkspaceMode = true;
  const hitsBeforeWrongWs = integrationsHits;
  const run6PlanFile = join(tempRoot, "run6-plan.json");
  const run6LedgerFile = join(tempRoot, "run6-ledger.json");
  await writeFile(run6PlanFile, JSON.stringify(buildWebPlan({ runId: "run_6", attemptNo: 1, mapping: pinnedMapping, ledgerFile: run6LedgerFile, allowExistingStateReuse: false })));
  const run6 = await runPlainLanguageWeb({ planFile: run6PlanFile, outRelDir: `${e2eVerifyOutRoot}/out-run6`, targetUrl: origin });
  assert.notEqual(run6.code, 0, "Expected wrong Workspace verification to fail");
  assert.equal(integrationsHits, hitsBeforeWrongWs, "Consumer Integrations must remain UNTESTED when setup fails");
  const run6Ledger = await FileStepHandoffLedgerStore.open(run6LedgerFile);
  assert.equal(run6Ledger.getRecord("run_6", 1)?.ownershipConfirmedAt, null);
  wrongWorkspaceMode = false;
  // Clean up provisional non-owned wrong-workspace test item in fixture store.
  for (const [k, v] of projects.entries()) {
    if (v.workspaceId === "wsp_wrong_tenant") projects.delete(k);
  }

  // 7. Ambiguous two-source setup & self-cycle -> fail closed with 0 mutations.
  const competingA = { ...onboardSourceV1, testId: "tst_a", steps: onboardSourceV1.steps.map((s) => ({ ...s, effectSignature: "eff_a" })) };
  const competingB = { ...onboardSourceV1, testId: "tst_b", steps: onboardSourceV1.steps.map((s) => ({ ...s, effectSignature: "eff_b" })) };
  const ambig = await resolveStepHandoff({ consumerTest, authorizedTests: [consumerTest, competingA, competingB] });
  assert.equal(ambig.status, "PREREQUISITE_AMBIGUOUS");
  const selfCycle = validateStepHandoffMapping({ mapping: { ...pinnedMapping, sourceTestId: consumerTest.testId }, consumerTest, authorizedTests: [consumerTest, onboardSourceV1] });
  assert.equal(selfCycle.ok, false);
  assert.equal(selfCycle.code, "CYCLE_REJECTED");

  // 8. Worker crash recovery, at-most-once continuation, and transient cleanup failure retry.
  const recoveryLedger = new StepHandoffLedgerStore();
  projects.set("prj_crash_owned", { id: "prj_crash_owned", workspaceId: "wsp_app_1", owner: "run_crash" });
  const intent = await recoveryLedger.recordCreationIntent({
    runId: "run_crash",
    attemptNo: 1,
    workspaceId: "wsp_qa_1",
    projectId: "prj_qa_1",
    mappingId: pinnedMapping.mappingId,
  });
  const firstConfirm = await recoveryLedger.confirmOwnershipAndContinuation({
    creationIntentId: intent.creationIntentId,
    entityId: "prj_crash_owned",
    verifiedOutputs: { projectId: "prj_crash_owned", workspaceId: "wsp_app_1" },
  });
  const dupConfirm = await recoveryLedger.confirmOwnershipAndContinuation({
    creationIntentId: intent.creationIntentId,
    entityId: "prj_crash_owned",
    verifiedOutputs: { projectId: "prj_crash_owned", workspaceId: "wsp_app_1" },
  });
  assert.equal(dupConfirm.alreadyConfirmed, true);
  assert.equal(firstConfirm.record.continuationToken, dupConfirm.record.continuationToken);
  assert.equal((await recoveryLedger.authorizeParentContinuation(firstConfirm.record.continuationToken)).authorized, true);
  assert.equal((await recoveryLedger.authorizeParentContinuation(firstConfirm.record.continuationToken)).authorized, false);

  failDeleteOnce = true;
  const failedCleanup = await recoveryLedger.reconcileRunCleanup({
    runId: "run_crash",
    deleteEntity: async (rec) => {
      const resp = await fetch(`${origin}/api/projects/${encodeURIComponent(rec.provisionalEntityId)}`, {
        method: "DELETE",
        headers: { "x-qa-auth": "tok_oss_1" },
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    },
  });
  assert.equal(failedCleanup.failed, 1);
  assert.equal(recoveryLedger.getRecord("run_crash", 1)?.cleanupStatus, "CLEANUP_FAILED");

  const retriedCleanup = await recoveryLedger.reconcileRunCleanup({
    runId: "run_crash",
    deleteEntity: async (rec) => {
      const resp = await fetch(`${origin}/api/projects/${encodeURIComponent(rec.provisionalEntityId)}`, {
        method: "DELETE",
        headers: { "x-qa-auth": "tok_oss_1" },
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    },
  });
  assert.equal(retriedCleanup.cleaned, 1);
  assert.equal(recoveryLedger.getRecord("run_crash", 1)?.cleanupStatus, "CLEANED_UP");
  assert.equal(projects.has("prj_crash_owned"), false);
  assert.equal(projects.has("prj_seed_existing"), true);

  // 9. Two concurrent Runs sharing the same source Test keep isolated intents, Projects, and cleanup.
  const c1PlanFile = join(tempRoot, "conc1-plan.json");
  const c2PlanFile = join(tempRoot, "conc2-plan.json");
  const c1LedgerFile = join(tempRoot, "conc1-ledger.json");
  const c2LedgerFile = join(tempRoot, "conc2-ledger.json");
  await writeFile(c1PlanFile, JSON.stringify(buildWebPlan({ runId: "run_conc_1", attemptNo: 1, mapping: pinnedMapping, ledgerFile: c1LedgerFile, allowExistingStateReuse: false })));
  await writeFile(c2PlanFile, JSON.stringify(buildWebPlan({ runId: "run_conc_2", attemptNo: 1, mapping: pinnedMapping, ledgerFile: c2LedgerFile, allowExistingStateReuse: false })));
  const [conc1, conc2] = await Promise.all([
    runPlainLanguageWeb({ planFile: c1PlanFile, outRelDir: `${e2eVerifyOutRoot}/out-conc1`, targetUrl: origin }),
    runPlainLanguageWeb({ planFile: c2PlanFile, outRelDir: `${e2eVerifyOutRoot}/out-conc2`, targetUrl: origin }),
  ]);
  assert.equal(conc1.code, 0, `Concurrent run 1 failed: ${conc1.stderr}`);
  assert.equal(conc2.code, 0, `Concurrent run 2 failed: ${conc2.stderr}`);
  const l1 = (await FileStepHandoffLedgerStore.open(c1LedgerFile)).getRecord("run_conc_1", 1);
  const l2 = (await FileStepHandoffLedgerStore.open(c2LedgerFile)).getRecord("run_conc_2", 1);
  assert.notEqual(l1?.creationIntentId, l2?.creationIntentId);
  assert.notEqual(l1?.verifiedOutputs?.projectId, l2?.verifiedOutputs?.projectId);
  assert.equal(l1?.cleanupStatus, "CLEANED_UP");
  assert.equal(l2?.cleanupStatus, "CLEANED_UP");

  projects.delete("prj_seed_existing");
  assert.equal(projects.size, 0, "Expected zero leftover Projects after all scenarios");
  assert.equal(suffixHits, 0, "Expected Step 5 never to execute in any Run");

  console.log("Verified all 9 Milestone 1 & 2 OSS step-handoff scenarios (cold, warm, reuse, invalidation, failures, crash recovery, concurrent Runs).");
} finally {
  appServer.closeAllConnections();
  await new Promise((done) => appServer.close(done));
  await rm(join(E2E_WEB_DIR, e2eVerifyOutRoot), { recursive: true, force: true });
  await rm(tempRoot, { recursive: true, force: true });
}
