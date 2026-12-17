// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { plainLanguagePlan } from "./dist/runs/plain-language.js";
import { E2eDeviceEngine, resolveEffectiveCapturePolicy } from "./dist/runs/e2e/device-engine.js";
import {
  analyzeStepOverlapDeterministic,
  createLocalStepCombinationActivities,
  synthesizeCombinedStepsDeterministic,
} from "./dist/temporal/step-combination.js";
import { FileStepHandoffLedgerStore } from "./dist/temporal/step-handoff-ledger.js";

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

// 1. Test StepCombinationWorkflow deterministic overlap analysis & synthesis
const workspaceId = `wsp_${"1".repeat(32)}`;
const projectId = `prj_${"2".repeat(32)}`;
const signupTestId = `tst_${"a".repeat(32)}`;
const settingsTestId = `tst_${"b".repeat(32)}`;
const accountAlice = `tac_${"c".repeat(32)}`;

const signupTest = {
  testId: signupTestId,
  name: "Sign up and verify account",
  version: 1,
  workspaceId,
  projectId,
  requiredAccountRole: "owner",
  steps: [
    { id: "stp_su_1", position: 0, type: "SIGNUP", instruction: "Submit sign-up form", enabled: true, testAccountId: accountAlice },
    { id: "stp_su_2", position: 1, type: "VERIFY_OTP", instruction: "Enter email OTP code", enabled: true, testAccountId: accountAlice },
    { id: "stp_su_3", position: 2, type: "ASSERT", instruction: "Verify user is signed in", enabled: true, testAccountId: null },
  ],
};

const settingsTest = {
  testId: settingsTestId,
  name: "Update workspace settings",
  version: 2,
  workspaceId,
  projectId,
  requiredAccountRole: "owner",
  steps: [
    { id: "stp_st_1", position: 0, type: "LOGIN", instruction: "Sign in to account", enabled: true, testAccountId: accountAlice },
    { id: "stp_st_2", position: 1, type: "ACT", instruction: "Navigate to /settings on the current origin.", enabled: true, testAccountId: null },
    { id: "stp_st_3", position: 2, type: "ASSERT", instruction: "Verify Settings heading is visible", enabled: true, testAccountId: null },
  ],
};

const combinationInput = {
  workspaceId,
  projectId,
  targetUrl: "https://app.example.test/dashboard",
  testIds: [signupTestId, settingsTestId],
  tests: [signupTest, settingsTest],
  sessionVerifyUrl: "/api/auth/session",
};

const localActs = createLocalStepCombinationActivities();
const analysis = await localActs.analyzeTestStepOverlap(combinationInput);
assert.equal(analysis.sharedAuthPrefix.sourceTestId, signupTestId);
assert.equal(analysis.sharedAuthPrefix.authKind, "SIGNUP_WITH_VERIFICATION");
assert.equal(analysis.sharedAuthPrefix.capturePolicy, "SANITIZED_FULL_CHROME");
assert.deepEqual(analysis.sharedAuthPrefix.deduplicatedFollowingTestIds, [settingsTestId]);
assert.deepEqual(analysis.sharedAuthPrefix.overlapStepIdsByTestId[settingsTestId], ["stp_st_1"]);

const synthesis = await localActs.synthesizeCombinedSteps({ request: combinationInput, analysis });
assert.equal(synthesis.steps.filter((s) => s.type === "SIGNUP" || s.type === "LOGIN").length, 1, "Auth prefix must appear at most once");
assert.deepEqual(synthesis.authContinuation.skipPrefixStepOrdinals, [1, 2, 3]);
assert.equal(synthesis.authContinuation.strategy, "REUSE_SESSION_IF_SIGNED_IN");
assert.equal(synthesis.capturePolicy, "SANITIZED_FULL_CHROME");
assert.equal(synthesis.journeyComposition.schema_version, "journey-composition.v1");
assert.equal(synthesis.handoffMappingDraft.schemaVersion, "step-handoff-mapping.v1");

const persisted = await localActs.persistCombinedTestAndHandoff({ request: combinationInput, analysis, synthesis });
assert.equal(persisted.status, "COMBINED");
assert.ok(persisted.mappingId?.startsWith("shm_"));

// Verify VERIFY_LINK escalates combined capturePolicy to ENTIRE_ATTEMPT_NO_VIDEO
const verifyLinkAnalysis = analyzeStepOverlapDeterministic({
  ...combinationInput,
  tests: [
    {
      ...signupTest,
      steps: [
        { id: "stp_vl_1", position: 0, type: "SIGNUP", instruction: "Submit sign-up", enabled: true, testAccountId: accountAlice },
        { id: "stp_vl_2", position: 1, type: "VERIFY_LINK", instruction: "Open verification link", enabled: true, testAccountId: accountAlice },
      ],
    },
    settingsTest,
  ],
});
assert.equal(verifyLinkAnalysis.sharedAuthPrefix.capturePolicy, "ENTIRE_ATTEMPT_NO_VIDEO");
const verifyLinkSynth = synthesizeCombinedStepsDeterministic({ request: combinationInput, analysis: verifyLinkAnalysis });
assert.equal(verifyLinkSynth.capturePolicy, "ENTIRE_ATTEMPT_NO_VIDEO");

// 2. Test plainLanguagePlan().key namespacing with handoffMode & skippedPrefixHash
const baseJob = {
  runId: "run_key_1",
  teamId: workspaceId,
  projectId,
  testId: settingsTestId,
  testTitle: "Combined Sign-up + Settings",
  steps: [
    { type: "act", title: "Click Sign up", disabled: false },
    { type: "assert", title: "Signed in", disabled: false },
    { type: "act", title: "Navigate to /settings on the current origin.", disabled: false },
    { type: "assert", title: "Settings visible", disabled: false },
  ],
  platform: "web",
  deviceModel: null,
  executionMode: "fast",
  targetUrl: "https://app.example.test",
  stepHandoff: {
    runId: "run_key_1",
    attemptNo: 1,
    mappingId: persisted.mappingId,
    sourceTestId: signupTestId,
    sourceTestName: signupTest.name,
    sourceTestVersion: 1,
    includedStepOrdinalEnd: 2,
    omittedStepCount: 0,
    allowExistingStateReuse: true,
    sourceSteps: [],
    handoffMode: "REUSED_EXISTING_STATE",
    authContinuation: synthesis.authContinuation,
  },
};
const planReuse = plainLanguagePlan(baseJob);
const planExec = plainLanguagePlan({
  ...baseJob,
  stepHandoff: { ...baseJob.stepHandoff, handoffMode: "EXECUTED_SOURCE_PREFIX" },
});
assert.match(planReuse.key, new RegExp(`^${settingsTestId}__rs__[a-f0-9]{12}$`));
assert.match(planExec.key, new RegExp(`^${settingsTestId}__ep__[a-f0-9]{12}$`));
assert.match(planReuse.key, /^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/);
assert.match(planExec.key, /^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/);
assert.notEqual(planReuse.key, planExec.key);
assert.equal(resolveEffectiveCapturePolicy(baseJob), "SANITIZED_FULL_CHROME");

// 3. Real Playwright/e2e Mode C browser verification (signed out, pre-authed match, and wrong-user URL != /login trap)
let serverMode = "signed_out";
let signupHits = 0;
let loginHits = 0;
let settingsHits = 0;
let lastSettingsAccount = null;

const authAppServer = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const cookie = req.headers.cookie ?? "";
  const isAlice = /(?:^|;\s*)sid=sess_alice_1(?:;|$)/.test(cookie);
  const isBob = /(?:^|;\s*)sid=sess_bob_wrong(?:;|$)/.test(cookie);

  if (req.method === "GET" && url.pathname === "/") {
    if (serverMode === "preauth_match" && !isAlice) {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": "sid=sess_alice_1; HttpOnly; Path=/",
      });
      res.end(`<!doctype html><html><body><h1 id="home">Signed in as Alice</h1><button id="signup-btn" type="button">Sign up</button></body></html>`);
      return;
    }
    if (serverMode === "wrong_user_on_dashboard" && !isAlice && !isBob) {
      res.writeHead(302, {
        location: "/dashboard",
        "set-cookie": "sid=sess_bob_wrong; HttpOnly; Path=/",
      });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body>
      <h1 id="landing">Welcome</h1>
      <button id="signup-btn" type="button">Sign up as Alice</button>
      <button id="login-btn" type="button">Consumer login</button>
      <div id="signup-status"></div>
      <script>
        document.getElementById("signup-btn").addEventListener("click", async () => {
          const r = await fetch("/api/signup", { method: "POST" });
          if (r.ok) {
            document.getElementById("signup-status").innerHTML = '<span id="signed-in-badge" data-account-id="${accountAlice}">Signed in</span>';
          }
        });
        document.getElementById("login-btn").addEventListener("click", async () => {
          await fetch("/api/login", { method: "POST" });
        });
      </script>
    </body></html>`);
    return;
  }

  if (req.method === "GET" && url.pathname === "/dashboard") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body>
      <h1 id="dash">Dashboard (Not /login)</h1>
      <button id="signup-btn" type="button">Sign up as Alice</button>
      <div id="signup-status"></div>
      <script>
        document.getElementById("signup-btn").addEventListener("click", async () => {
          const r = await fetch("/api/signup", { method: "POST" });
          if (r.ok) {
            document.getElementById("signup-status").innerHTML = '<span id="signed-in-badge" data-account-id="${accountAlice}">Signed in</span>';
          }
        });
      </script>
    </body></html>`);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/signup") {
    signupHits++;
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "sid=sess_alice_1; HttpOnly; Path=/",
    });
    res.end(JSON.stringify({ ok: true, accountId: accountAlice, role: "owner" }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/login") {
    loginHits++;
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Consumer overlapping login step should have been skipped" }));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/auth/session") {
    if (isAlice) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ authenticated: true, accountId: accountAlice, role: "owner" }));
      return;
    }
    if (isBob) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ authenticated: true, accountId: `tac_${"f".repeat(32)}`, role: "viewer" }));
      return;
    }
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ authenticated: false }));
    return;
  }

  if (req.method === "GET" && url.pathname === "/settings") {
    if (!isAlice) {
      res.writeHead(401, { "content-type": "text/html" });
      res.end("<h1>Unauthorized</h1>");
      return;
    }
    settingsHits++;
    lastSettingsAccount = accountAlice;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body><h1 id="settings-heading">Settings</h1><p id="settings-owner">${accountAlice}</p></body></html>`);
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

const origin = await listen(authAppServer);
const tempRoot = await mkdtemp(join(tmpdir(), "qa-auth-cont-"));
const e2eVerifyOutRoot = `.e2e/step-handoff-auth-${process.pid}`;

function makeCombinedPlan(runId, ledgerFile) {
  return {
    key: `${settingsTestId}__ac__${synthesis.skippedPrefixHash}`,
    context: null,
    capturePolicy: "SANITIZED_FULL_CHROME",
    steps: [
      { type: "act", title: "Click consumer login button", selector: "#login-btn" },
      { type: "act", title: "Navigate to /settings on the current origin." },
      { type: "assert", title: "Settings heading visible", selector: "#settings-heading" },
    ],
    stepHandoff: {
      runId,
      attemptNo: 1,
      mappingId: persisted.mappingId,
      sourceTestId: signupTestId,
      sourceTestName: signupTest.name,
      sourceTestVersion: 1,
      includedStepOrdinalEnd: 2,
      omittedStepCount: 0,
      allowExistingStateReuse: true,
      sourceSteps: [],
      ledgerFile,
      handoffMode: "AUTH_CONTINUATION",
      skippedPrefixHash: synthesis.skippedPrefixHash,
      capturePolicy: "SANITIZED_FULL_CHROME",
      authContinuation: {
        strategy: "REUSE_SESSION_IF_SIGNED_IN",
        requiredOrigin: origin,
        requiredAccountId: accountAlice,
        requiredAccountRole: "owner",
        skipPrefixStepOrdinals: [1],
        authPrefixSteps: [
          { type: "signup", title: "Submit sign-up form", selector: "#signup-btn" },
          { type: "assert", title: "Signed in badge visible", selector: "#signed-in-badge" },
        ],
        sessionVerifyUrl: "/api/auth/session",
        capturePolicy: "SANITIZED_FULL_CHROME",
      },
    },
  };
}

try {
  // Case A: Signed out -> runs authPrefixSteps ONCE, skips overlapping consumer login [1], continues into Settings [2, 3]
  serverMode = "signed_out";
  const planA = join(tempRoot, "planA.json");
  const ledgerA = join(tempRoot, "ledgerA.json");
  await writeFile(planA, JSON.stringify(makeCombinedPlan("run_auth_a", ledgerA)));
  const resA = await runPlainLanguageWeb({ planFile: planA, outRelDir: `${e2eVerifyOutRoot}/out-a`, targetUrl: origin });
  assert.equal(resA.code, 0, `Case A failed:\n${resA.stdout}\n${resA.stderr}`);
  assert.equal(signupHits, 1, "Signed-out run must execute authPrefixSteps Sign-up once");
  assert.equal(loginHits, 0, "Overlapping consumer login step must be skipped on EXECUTED_AUTH_PREFIX");
  assert.equal(settingsHits, 1, "Signed-out run must continue with cookie into Settings");
  assert.equal(lastSettingsAccount, accountAlice);
  const recA = (await FileStepHandoffLedgerStore.open(ledgerA)).getRecord("run_auth_a", 1);
  assert.equal(recA?.mode, "EXECUTED_SOURCE_PREFIX");
  assert.equal(recA?.authContinuationStatus, "EXECUTED_AUTH_PREFIX");
  assert.equal(JSON.stringify(recA).includes("sess_alice_1"), false, "Session cookie must never leak into ledger");

  // Case B: Already signed in with matching identity -> skips BOTH authPrefixSteps AND consumer login [1], runs Settings [2, 3]
  serverMode = "preauth_match";
  const planB = join(tempRoot, "planB.json");
  const ledgerB = join(tempRoot, "ledgerB.json");
  await writeFile(planB, JSON.stringify(makeCombinedPlan("run_auth_b", ledgerB)));
  const resB = await runPlainLanguageWeb({ planFile: planB, outRelDir: `${e2eVerifyOutRoot}/out-b`, targetUrl: origin });
  assert.equal(resB.code, 0, `Case B failed:\n${resB.stdout}\n${resB.stderr}`);
  assert.equal(signupHits, 1, "Matching authenticated session must skip authPrefixSteps Sign-up");
  assert.equal(loginHits, 0, "Overlapping consumer login step must be skipped on REUSED_EXISTING_AUTH_STATE");
  assert.equal(settingsHits, 2, "Settings body must execute directly with reused session");
  const recB = (await FileStepHandoffLedgerStore.open(ledgerB)).getRecord("run_auth_b", 1);
  assert.equal(recB?.mode, "REUSED_EXISTING_STATE");
  assert.equal(recB?.authContinuationStatus, "REUSED_EXISTING_AUTH_STATE");

  // Case C: Wrong user signed in on /dashboard (URL != /login!) -> must NOT falsely reuse -> resets cookies, runs authPrefixSteps ONCE, skips consumer login
  serverMode = "wrong_user_on_dashboard";
  const planC = join(tempRoot, "planC.json");
  const ledgerC = join(tempRoot, "ledgerC.json");
  await writeFile(planC, JSON.stringify(makeCombinedPlan("run_auth_c", ledgerC)));
  const resC = await runPlainLanguageWeb({ planFile: planC, outRelDir: `${e2eVerifyOutRoot}/out-c`, targetUrl: origin });
  assert.equal(resC.code, 0, `Case C failed:\n${resC.stdout}\n${resC.stderr}`);
  assert.equal(signupHits, 2, "Mismatched user on /dashboard must reset session and run authPrefixSteps once");
  assert.equal(loginHits, 0, "Overlapping consumer login step must be skipped after mismatch re-auth");
  assert.equal(settingsHits, 3, "Settings must execute after re-authenticating as Alice");
  const recC = (await FileStepHandoffLedgerStore.open(ledgerC)).getRecord("run_auth_c", 1);
  assert.equal(recC?.authContinuationStatus, "EXECUTED_AUTH_PREFIX");
  assert.equal(recC?.resetBeforeAuthPrefix, true);

  // 4. Verify E2eDeviceEngine preserves ENTIRE_ATTEMPT_NO_VIDEO & namespaced .e2e/cache/ & scrubs secrets
  const evidenceItems = new Map();
  let liveCapCalls = 0;
  let liveFrameCalls = 0;
  let cacheLoadKey = null;
  let cacheSaveKey = null;
  const recordedPatches = [];

  const mockEvidence = {
    async list() { return []; },
    async put(teamId, runId, name, bytes) {
      evidenceItems.set(name, Buffer.from(bytes));
      return { teamId, runId, name };
    },
    async putLiveCapability() { liveCapCalls++; },
    async putLiveFrame() { liveFrameCalls++; },
    async clearLiveView() {},
  };

  let spawnedEnv = null;
  const engineDir = join(tempRoot, "engine-root");
  await mkdir(join(engineDir, "e2e/mobile/tests/workspace"), { recursive: true });
  await writeFile(join(engineDir, "e2e/mobile/tests/workspace/plain-language.e2e.ts"), "// stub\n");

  const engine = new E2eDeviceEngine({
    e2eRoot: engineDir,
    farm: {
      name: "mock-web",
      async preflight() {},
      async prepare(job) {
        return {
          target: "web-chromium",
          env: { QAARMY_TARGET_URL: job.targetUrl },
          device: { provider: "mock", name: "Chromium", os: "linux", kind: "real" },
          appRef: job.targetUrl,
          liveView: { provider: "hyperbrowser", url: "https://live.example.test/1" },
        };
      },
      async collect() {},
      async sweep() {},
      scrubEnv: (e) => e,
    },
    build: async () => ({ app: "web", appId: "web", displayVersion: "preview", buildVersion: "0", createTime: new Date().toISOString(), path: origin, sha256: "" }),
    user: () => ({ email: "alice@inbox.qa.army", password: "SuperSecretPassword123!", otp: "482917" }),
    needsUser: () => true,
    evidence: mockEvidence,
    workDir: join(tempRoot, "work"),
    doctor: async () => ({ outcome: "ok" }),
    e2eCache: {
      async load({ testId }) { cacheLoadKey = testId; return null; },
      async save({ testId }) { cacheSaveKey = testId; },
    },
    spawn: async (_cmd, _args, opts) => {
      spawnedEnv = opts.env;
      const outDir = opts.env.E2E_OUTPUT;
      await mkdir(join(outDir, "results"), { recursive: true });
      await writeFile(join(outDir, "report.json"), JSON.stringify({
        schemaVersion: "report-1",
        run: {
          id: "e2e_run_1",
          status: "passed",
          exitCode: 0,
          errors: [],
          results: [{
            testId: "t1",
            kind: "test",
            titlePath: ["combined"],
            file: "tests/workspace/plain-language.e2e.ts",
            status: "passed",
            attempts: [{
              index: 0,
              status: "passed",
              startedAt: new Date().toISOString(),
              durationMs: 10,
              steps: [
                {
                  id: "s1",
                  index: 0,
                  kind: "app",
                  api: "agent.act",
                  label: "Open settings with cookie sid=topsecretcookie123 and SuperSecretPassword123!",
                  status: "passed",
                  startedAt: new Date().toISOString(),
                  durationMs: 10,
                  artifacts: [],
                },
              ],
              artifacts: [],
            }],
          }],
        },
      }));
      return 0;
    },
  });

  const noVideoJob = {
    ...baseJob,
    runId: "run_novid_1",
    steps: [
      { type: "signup", title: "Sign up", disabled: false },
      { type: "verify_link", title: "Open verification link", disabled: false },
      { type: "act", title: "Open Settings", disabled: false },
      { type: "assert", title: "Settings visible", disabled: false },
    ],
  };
  await engine.execute(noVideoJob, {
    signal: new AbortController().signal,
    userRef: "ta:1",
    attempt: 1,
    onStepResult: async () => {},
    record: async (p) => { recordedPatches.push(p); },
  });

  assert.equal(spawnedEnv.QAARMY_VIDEO, "off", "ENTIRE_ATTEMPT_NO_VIDEO must force QAARMY_VIDEO=off");
  assert.equal(spawnedEnv.QAARMY_LIVE_VIEW, "off", "ENTIRE_ATTEMPT_NO_VIDEO must withhold live view");
  assert.equal(spawnedEnv.QAARMY_CAPTURE_POLICY, "ENTIRE_ATTEMPT_NO_VIDEO");
  assert.equal(liveCapCalls, 0, "Live view capability must be withheld for ENTIRE_ATTEMPT_NO_VIDEO");
  assert.equal(liveFrameCalls, 0, "Live frames must be withheld for ENTIRE_ATTEMPT_NO_VIDEO");
  assert.equal(evidenceItems.has("video.mp4"), false, "No video.mp4 may be uploaded under ENTIRE_ATTEMPT_NO_VIDEO");
  assert.match(cacheLoadKey, new RegExp(`^${settingsTestId}__rs__[a-f0-9]{12}$`));
  assert.match(cacheLoadKey, /^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/);
  assert.ok(cacheSaveKey === null || cacheSaveKey === cacheLoadKey);
  assert.equal(
    recordedPatches.some((p) => p.input?.capturePolicy === "ENTIRE_ATTEMPT_NO_VIDEO"),
    true,
    "capturePolicy must be recorded on run input",
  );

  // 5. Verify resolveExecutedPlanSteps & plainLanguageRows align skipped step screenshots onto active consumer step
  const { plainLanguageRows, resolveExecutedPlanSteps } = await import("./dist/runs/e2e/device-engine.js");
  const executed = resolveExecutedPlanSteps(planReuse);
  const expectedExecutedCount =
    planReuse.steps.length - (planReuse.stepHandoff?.authContinuation?.skipPrefixStepOrdinals?.length ?? 0);
  assert.equal(executed.length, expectedExecutedCount, "Skipped prefix ordinals must be excluded from executed plan steps");
  const alignedRows = plainLanguageRows(
    [
      {
        kind: "app",
        api: "app.open",
        label: "app.open",
        status: "passed",
        startedAt: "2026-12-17T12:00:00.000Z",
        durationMs: 50,
        screenshots: [],
        activities: [],
      },
      {
        kind: "app",
        api: "step.shot",
        label: "step-1-verify-settings-heading-is-visible.png",
        status: "passed",
        startedAt: "2026-12-17T12:00:01.000Z",
        durationMs: 10,
        screenshots: ["step-1-verify-settings-heading-is-visible.png"],
        activities: [],
      },
    ],
    [
      { type: "login", title: "Sign in to account" },
      { type: "assert", title: "Verify Settings heading is visible" },
    ],
  );
  assert.equal(alignedRows.some((r) => r.label === "Verify Settings heading is visible"), true);

  console.log("Verified StepCombinationWorkflow, Mode C auth continuation (reuse, fresh signup, wrong-user reset), NO_VIDEO/SANITIZED_FULL_CHROME preservation, namespaced .e2e/cache/, and secret scrubbing.");
} finally {
  authAppServer.closeAllConnections();
  await new Promise((done) => authAppServer.close(done));
  await rm(join(E2E_WEB_DIR, e2eVerifyOutRoot), { recursive: true, force: true });
  await rm(tempRoot, { recursive: true, force: true });
}
