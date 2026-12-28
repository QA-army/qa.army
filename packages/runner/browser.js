// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { web, surfaceOf } from "@e2e-dev/web";
import { expect } from "e2e";
import { openHost } from "e2e/runner";
import { approvedUrl, readLocalModel, RunnerError } from "./registry.js";
import { createAttemptScratch, reapAttemptScratch } from "./scratch.js";
import { captureApprovedObservation, mediaApproval } from "./approved-observation.js";
import { signInWithTestAccount } from "./test-account.js";
import { localBrowserProvider } from "./local-chromium.js";
import { createOdrCloudBrowserProvider } from "./odr-cloud-pool.js";
import { startReplay } from "./replay.js";
import { projectE2eSubsteps } from "./e2e-substeps.js";
import { redactTraceString } from "./unbox-trace.js";
import { attachPerfMemorySensor } from "./perf-memory-sensor.js";

function localModelConfig(model) {
  const local = readLocalModel({ QA_ARMY_LOCAL_MODEL_URL: model?.baseUrl, QA_ARMY_LOCAL_MODEL_NAME: model?.name,
    QA_ARMY_LOCAL_MODEL_FAMILY: model?.family });
  if (!local) throw new RunnerError("Local vision model is not configured.");
  return { MIDSCENE_MODEL_NAME: local.name, MIDSCENE_MODEL_FAMILY: local.family,
    MIDSCENE_MODEL_BASE_URL: local.baseUrl, MIDSCENE_MODEL_API_KEY: "local" };
}

// Fetch at most one hop. Chromium can otherwise carry a routed request through
// a redirect without a second interception. This read-only adapter refuses redirects.
async function restrictNetwork(context, origin, scope) {
  let blocked = false;
  await context.routeWebSocket("**/*", socket => socket.close());
  await context.route("**/*", async route => {
    const request = route.request();
    const document = request.isNavigationRequest();
    let upstream;
    try {
      approvedUrl(request.url(), origin);
      if (document && !scope.permitsDocument(request.url())) throw new Error();
      if (!["GET", "HEAD"].includes(request.method())) throw new Error();
      upstream = await route.fetch({ maxRedirects: 0, timeout: 15000 });
      if (upstream.status() >= 300 && upstream.status() < 400 && upstream.headers().location) throw new Error();
      if (document && !upstream.ok()) throw new Error();
      await route.fulfill({ response: upstream });
    } catch {
      if (document) blocked = true;
      await route.abort().catch(() => {});
    } finally {
      await upstream?.dispose();
    }
  });
  return () => {
    if (blocked) throw new RunnerError("Navigation failed or redirected outside the supported read-only flow.");
  };
}

export async function openBrowserAttempt({ adapter, origin, scope, signal, localModel, runId, attemptId, tenant, recordReplay, test, testAccount, resolveCredentials, onLeaseClosed, providerPools, spend, onLiveView, onReceipt, perfThresholds }, cleanup) {
  const modelConfig = adapter === "midscene" ? localModelConfig(localModel) : undefined;
  if (adapter === "midscene" && process.env.QA_ARMY_MIDSCENE_CHROME_BRIDGE === "1") {
    if (testAccount) throw new RunnerError("Midscene Chrome Bridge cannot be combined with Test Account credentials.");
    const { AgentOverChromeBridge } = await import("@midscene/web/bridge-mode");
    const port = Number(process.env.QA_ARMY_MIDSCENE_BRIDGE_PORT ?? 3766);
    const bridge = new AgentOverChromeBridge({ modelConfig, port, generateReport: false, autoPrintReportMsg: false, cache: false });
    cleanup.push(() => bridge.destroy(false));
    let connected = false;
    async function observe(step) {
      const target = scope.target(step.url);
      if (!connected) {
        await bridge.connectNewTabWithUrl(target);
        connected = true;
      } else if (bridge.interface?.url) {
        const currentUrl = await bridge.interface.url();
        if (currentUrl !== target) await bridge.connectNewTabWithUrl(target);
      }
      const matches = await bridge.aiBoolean("Is this literal text visibly present on the page? " + JSON.stringify(step.expectedText),
        { domIncluded: false, screenshotIncluded: true, abortSignal: signal });
      if (typeof matches !== "boolean") throw new RunnerError("Model returned no assertion verdict.");
      const base64 = await bridge.interface.screenshotBase64();
      const raw = base64.includes(",") ? base64.split(",")[1] : base64;
      return { matches, screenshot: Buffer.from(raw, "base64"), observedUrl: target, approvedDocumentSha256: undefined };
    }
    return { observe, replayOffsetMs: () => undefined, finishReplay: async () => undefined, debuggerLogs: () => ({ console: [], network: [] }) };
  }
  const ref = { runId, attemptId };
  let scratch;
  cleanup.push(async () => {
    if (scratch) return scratch.release();
    const result = await reapAttemptScratch(ref);
    if (!["absent", "removed"].includes(result.status)) throw new Error("Scratch ownership unverified.");
  });
  scratch = await createAttemptScratch(ref);
  signal?.throwIfAborted();
  const { provider, finish } = Array.isArray(providerPools) && providerPools.length > 0
    ? await createOdrCloudBrowserProvider({
        providerPools,
        scratchPath: scratch.path,
        tenant: tenant || test.workspaceId,
        runId,
        attemptId,
        spend,
        signal,
        onLiveView,
        onReceipt,
        onLeaseClosed,
      })
    : localBrowserProvider(scratch.path, ref, signal, onLeaseClosed);
  cleanup.push(finish);
  // Configured headers make the pinned web engine block service workers.
  const engine = web({ browser: provider, headers: { "x-qa-army-runner": "read-only" }, screencast: { size: { width: 800, height: 450 }, quality: 60 } });
  const host = await openHost({ cwd: scratch.path, signal, target: "web", config: {
    video: "off", targets: [{ engine, app: { url: origin } }]
  } });
  cleanup.push(() => host.close());
  const session = await host.openSession({ name: runId, signal, timeout: 120000 });
  cleanup.push(() => session.close());
  const surface = surfaceOf(engine);
  const secrets = new Set();
  const redactText = (value) => {
    let text = redactTraceString(String(value ?? ""));
    for (const secret of secrets) {
      if (secret) text = text.replaceAll(secret, "[REDACTED]");
    }
    return text.slice(0, 4000);
  };
  const safePathUrl = (raw) => {
    try {
      const parsed = new URL(raw);
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return "";
    }
  };
  const debuggerStartedAt = Date.now();
  const consoleLogs = [];
  const networkLogs = [];
  let debuggerSequence = 0;
  let requestCounter = 0;
  const requestIds = new WeakMap();
  const pushConsole = (level, text, source) => {
    if (consoleLogs.length >= 2000) return;
    const now = Date.now();
    consoleLogs.push({
      sequence: ++debuggerSequence,
      observedAt: new Date(now).toISOString(),
      monotonicMs: Math.max(0, now - debuggerStartedAt),
      kind: "console",
      pageId: "runtime-page-main",
      payload: { level, type: level, text: redactText(text), source: redactText(source) },
    });
  };
  const pushNetwork = (requestId, kind, payload) => {
    if (networkLogs.length >= 2000) return;
    const now = Date.now();
    networkLogs.push({
      requestId,
      sequence: ++debuggerSequence,
      observedAt: new Date(now).toISOString(),
      monotonicMs: Math.max(0, now - debuggerStartedAt),
      kind,
      pageId: "runtime-page-main",
      payload,
    });
  };
  const attachedPages = new WeakSet();
  const attachPage = (targetPage) => {
    if (!targetPage || attachedPages.has(targetPage)) return;
    attachedPages.add(targetPage);
    targetPage.on("console", (msg) => {
      const level = msg.type?.() ?? "log";
      const loc = msg.location?.();
      const source = loc?.url ? `${safePathUrl(loc.url)}${typeof loc.lineNumber === "number" ? `:${loc.lineNumber}` : ""}` : "page";
      pushConsole(level, msg.text?.() ?? "", source || "page");
    });
    targetPage.on("pageerror", (err) => {
      pushConsole("error", err?.message ?? String(err), "pageerror");
    });
    targetPage.on("request", (req) => {
      const id = `req_${++requestCounter}`;
      requestIds.set(req, id);
      pushNetwork(id, "network.request", { url: safePathUrl(req.url?.() ?? ""), method: req.method?.() ?? "GET", resource_type: req.resourceType?.() ?? "other" });
    });
    targetPage.on("response", (res) => {
      const req = res.request?.();
      const id = (req && requestIds.get(req)) || `req_${++requestCounter}`;
      pushNetwork(id, "network.response", { url: safePathUrl(res.url?.() ?? ""), method: req?.method?.() ?? "GET", status: res.status?.() ?? 0, mime_type: "", from_cache: false });
    });
    targetPage.on("requestfailed", (req) => {
      const id = requestIds.get(req) || `req_${++requestCounter}`;
      pushNetwork(id, "network.failed", { url: safePathUrl(req.url?.() ?? ""), outcome: "TRANSPORT_FAILED", reason: req.failure?.()?.errorText ?? "transport failure", byte_count: 0, duration_ms: 0 });
    });
  };
  for (const p of surface.context().pages?.() ?? []) attachPage(p);
  surface.context().on("page", attachPage);
  const perfSensor = await attachPerfMemorySensor({
    context: surface.context(),
    getPage: () => surface.page(),
    redactText,
    safePathUrl,
    startedAtMs: debuggerStartedAt,
    projectId: test?.projectId,
    thresholds: perfThresholds,
  });
  const assertNetwork = await restrictNetwork(surface.context(), origin, scope);
  const { browser, screen } = session.fixtures;
  const finishReplay = await startReplay(session, recordReplay && !testAccount);
  cleanup.push(() => finishReplay(false));
  let checkIdentityOnStep = false, approval, approvedReplay;
  if (testAccount) {
    await browser.goto(testAccount.loginUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    const page = surface.page();
    attachPage(page);
    const landing = await signInWithTestAccount({ page, origin, scope, account: testAccount, resolveCredentials: async () => {
      const values = await resolveCredentials();
      for (const value of Object.values(values ?? {})) {
        if (typeof value === "string" && value.length >= 3) secrets.add(value);
      }
      approval = mediaApproval(values, test);
      return values;
    }, signal, assertNetwork });
    if (landing) {
      await page.goto(landing, { waitUntil: "domcontentloaded", timeout: 15000 });
      assertNetwork();
      if (page.url() !== landing) throw new RunnerError("Signed-in page left the approved candidate.");
      await verifyIdentity(page);
    } else checkIdentityOnStep = true;
  }
  async function verifyIdentity(page) {
    try { await page.getByText(testAccount.identityText, { exact: true }).first().waitFor({ state: "visible", timeout: 5000 }); }
    catch { throw new RunnerError("The signed-in identity was not observed."); }
  }
  let model;
  async function observe(step) {
    const target = scope.target(step.url);
    const navigation = { waitUntil: "domcontentloaded", timeout: 15000 };
    const sensorBegin = await perfSensor.beginStep({
      consoleCount: consoleLogs.length,
      networkCount: networkLogs.length,
      consoleSeq: debuggerSequence,
      networkSeq: debuggerSequence,
    });
    let response;
    if (approval) response = await surface.page().goto(target, navigation);
    else await browser.goto(target, navigation);
    assertNetwork();
    const page = surface.page();
    attachPage(page);
    const assertTarget = () => {
      if (page.url() !== target) throw new RunnerError("Browser left the admitted candidate document.");
      assertNetwork();
    };
    assertTarget();
    if (checkIdentityOnStep) {
      await verifyIdentity(page);
      checkIdentityOnStep = false;
    }
    const actionWindow = await perfSensor.endActionWindow();
    const beforeSteps = session.steps().length;
    const stepStartedAt = Date.now();
    let matches;
    if (adapter === "midscene") {
      if (!model) {
        const { PlaywrightAgent } = await import("@midscene/web/playwright/agent");
        model = new PlaywrightAgent(page, { modelConfig, generateReport: false, autoPrintReportMsg: false, cache: false });
        cleanup.push(() => model.destroy());
      }
      // aiBoolean returns a judgment. A model infrastructure error rejects.
      matches = await model.aiBoolean("Is this literal text visibly present on the page? " + JSON.stringify(step.expectedText),
        { domIncluded: false, screenshotIncluded: true, abortSignal: signal });
      if (typeof matches !== "boolean") throw new RunnerError("Model returned no assertion verdict.");
    } else {
      const locator = screen.getByText(step.expectedText, { exact: true, visible: true }).first();
      try {
        await expect(locator).toBeVisible({ timeout: 3500 });
        matches = true;
      } catch (error) {
        if (error?.code !== "ASSERTION_FAILED") throw error;
        matches = false;
      }
    }
    const recordedSteps = session.steps().slice(beforeSteps);
    assertTarget();
    const approved = matches && approval ? await captureApprovedObservation({ page, response, url: target, approval,
      account: testAccount, step, scratchPath: scratch.path, recordReplay, signal }) : undefined;
    approvedReplay = approved?.replay;
    const screenshot = testAccount ? approved?.screenshot : await page.screenshot({ timeout: 5000 });
    assertTarget();
    const replayOffsetMs = finishReplay.offsetMs?.();
    const stepSensor = await perfSensor.endStep(sensorBegin, {
      stepId: step.id,
      stepSequence: step.sequence ?? 1,
      stepLabel: step.label,
      status: matches ? "passed" : "failed",
      observed: matches ? "Expected text was visible." : "Expected text was not visible.",
      observedUrl: page.url(),
      replayOffsetMs: Number.isSafeInteger(replayOffsetMs) ? replayOffsetMs : undefined,
      screenshotEvidenceId: `step-${step.sequence ?? 1}-screenshot`,
      consoleLogs,
      networkLogs,
      isProtectedAccount: Boolean(testAccount),
      actionWindow,
    });
    const substeps = projectE2eSubsteps(step.id, recordedSteps, {
      navigatedUrl: testAccount ? undefined : safePathUrl(page.url()),
      expectation: step.expectedText,
      observed: matches ? "Expected text was visible." : "Expected text was not visible.",
      passed: matches,
      startedAtMs: stepStartedAt,
      endedAtMs: Date.now(),
      judgedFrom: adapter === "midscene" ? { screenshot: true, dom: false, degraded: null, logs: null } : { screenshot: false, dom: true, degraded: null, logs: null },
    });
    return { matches, screenshot, observedUrl: page.url(), approvedDocumentSha256: approved ? approval.documentSha256 : undefined, substeps, perfTelemetry: stepSensor.snapshot, stepBugs: stepSensor.bugs };
  }
  // Main-session recording clock only: approved account observations record a separate replay.
  return {
    observe,
    replayOffsetMs: () => finishReplay.offsetMs?.(),
    finishReplay: retain => approvedReplay && retain ? approvedReplay : finishReplay(retain),
    debuggerLogs: () => ({ console: [...consoleLogs], network: [...networkLogs] }),
    perfMemorySummary: () => perfSensor.summary(),
  };
}
