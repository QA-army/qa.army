// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const uiRoot = join(here, "..");

test("RunDetail mobile layout: header alignment, iOS fullscreen fallback, fixed console height, metrics fallback, and no mobile scroll hijacking", async () => {
  const virtualId = "/@run-detail-mobile-test-entry.ts";
  const server = await createServer({
    root: uiRoot,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    plugins: [
      {
        name: "run-detail-mobile-test-harness",
        resolveId(id) {
          if (id === virtualId) return virtualId;
          return null;
        },
        load(id) {
          if (id === virtualId) {
            return `
              import { mount } from "svelte";
              import RunDetail from "/src/run-page/run/RunDetail.svelte";
              (window as any).__mountRunDetail = (target: Element, props: Record<string, unknown>) =>
                mount(RunDetail, { target, props });
            `;
          }
          return null;
        },
        configureServer(srv) {
          srv.middlewares.use((req, res, next) => {
            if (req.url === "/__run_detail_mobile_test__.html") {
              res.setHeader("Content-Type", "text/html");
              res.end(`<!doctype html>
<html>
  <head><meta name="viewport" content="width=device-width, initial-scale=1.0" /></head>
  <body style="margin:0;">
    <div id="app"></div>
    <script type="module" src="${virtualId}"></script>
  </body>
</html>`);
              return;
            }
            next();
          });
        },
      },
    ],
  });

  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();

    // Simulate iOS Safari / Chrome iOS where Element.requestFullscreen and webkitRequestFullscreen are unavailable.
    await page.addInitScript(() => {
      Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
        value: undefined,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(HTMLElement.prototype, "webkitRequestFullscreen", {
        value: undefined,
        configurable: true,
        writable: true,
      });
    });

    await page.goto(`${baseUrl}/__run_detail_mobile_test__.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => typeof (window as unknown as { __mountRunDetail?: unknown }).__mountRunDetail === "function");

    await page.evaluate(async () => {
      // Generate a short valid WebM clip in-browser so <video> loads metadata & plays cleanly.
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 200;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#16171b";
      ctx.fillRect(0, 0, 320, 200);
      const stream = canvas.captureStream(10);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
      recorder.start(50);
      for (let f = 0; f < 6; f += 1) {
        ctx.fillStyle = f % 2 === 0 ? "#16171b" : "#8a8dff";
        ctx.fillRect(0, 0, 320, 200);
        await new Promise((r) => setTimeout(r, 60));
      }
      recorder.stop();
      await stopped;
      const videoBytes = new Uint8Array(await new Blob(chunks, { type: "video/webm" }).arrayBuffer());
      if (videoBytes.length === 0) throw new Error("Generated videoBytes was empty");

      const consoleRecords = Array.from({ length: 120 }, (_, i) => ({
        sequence: i + 1,
        observedAt: "2026-12-16T02:46:00.000Z",
        monotonicMs: i * 100,
        kind: "console",
        pageId: "page_1",
        payload: { level: i % 10 === 0 ? "error" : "log", text: `Console message #${i + 1}`, source: "https://example.test/app.js" },
      }));
      const networkRecords = [
        {
          requestId: "req_" + "a".repeat(24),
          sequence: 1,
          observedAt: "2026-12-16T02:46:00.000Z",
          monotonicMs: 120,
          kind: "network.request",
          pageId: "page_1",
          payload: { url: "https://example.test/api/chat", method: "POST", resource_type: "fetch" },
        },
        {
          requestId: "req_" + "a".repeat(24),
          sequence: 2,
          observedAt: "2026-12-16T02:46:00.250Z",
          monotonicMs: 370,
          kind: "network.response",
          pageId: "page_1",
          payload: { url: "https://example.test/api/chat", method: "POST", status: 200, resource_type: "fetch", duration_ms: 250 },
        },
      ];

      const stepDefs = Array.from({ length: 9 }, (_, i) => ({
        id: `stp_${i + 1}`,
        position: i + 1,
        type: i === 8 ? "assert" : "act",
        instruction: `Step ${i + 1}: Perform an action or verify product behavior on the page`,
        enabled: true,
      }));
      const events = [
        {
          eventId: "evt_alloc",
          runId: "run_test_mobile",
          attempt: 1,
          sequence: 1,
          elapsedMs: 0,
          replayOffsetMs: 0,
          kind: "browser.state",
          type: "ALLOCATED",
          phase: null,
          state: null,
          outcome: null,
          correlation: { stepId: null, actionId: null, assertionId: null },
          safePayload: { viewport_width: 1440, viewport_height: 900 },
        },
        ...stepDefs.flatMap((s, i) => [
          {
            eventId: `evt_start_${i + 1}`,
            runId: "run_test_mobile",
            attempt: 1,
            sequence: 2 + i * 2,
            elapsedMs: i * 1000,
            replayOffsetMs: i * 50,
            kind: "step.state",
            type: "STARTED",
            phase: "STARTED",
            state: null,
            outcome: null,
            correlation: { stepId: s.id, actionId: null, assertionId: null },
            safePayload: { step: { ...s, title: s.instruction } },
          },
          {
            eventId: `evt_done_${i + 1}`,
            runId: "run_test_mobile",
            attempt: 1,
            sequence: 3 + i * 2,
            elapsedMs: i * 1000 + 800,
            replayOffsetMs: i * 50 + 40,
            kind: "step.state",
            type: i === 8 ? "FAILED" : "PASSED",
            phase: "COMPLETED",
            state: null,
            outcome: i === 8 ? "FAILED" : "PASSED",
            correlation: { stepId: s.id, actionId: null, assertionId: null },
            safePayload: { step: { ...s, title: s.instruction } },
          },
        ]),
        {
          eventId: "evt_final",
          runId: "run_test_mobile",
          attempt: 1,
          sequence: 100,
          elapsedMs: 584000,
          replayOffsetMs: 490,
          kind: "result.final",
          type: "RUN_COMPLETED",
          phase: "COMPLETED",
          state: "FAILED",
          outcome: "FAILED",
          correlation: { stepId: null, actionId: null, assertionId: null },
          safePayload: { effective_attempt: 1, recording_finalization: "SUCCEEDED", passed_steps: 8, failed_steps: 1, error_steps: 0, duration_ms: 584000 },
        },
      ];

      const mountFn = (window as unknown as { __mountRunDetail: (target: Element, props: Record<string, unknown>) => unknown }).__mountRunDetail;
      mountFn(document.getElementById("app")!, {
        productName: "QA.army",
        mediaKind: "browser",
        onClose: () => {},
        onRefresh: () => {},
        onRerun: async () => {},
        onCancel: async () => {},
        test: {
          name: "QliqSOFT: Website chatbot (Quincy) answers a product question",
          enabled: true,
          steps: stepDefs,
        },
        page: {
          kind: "ready",
          forbidden: false,
          message: "",
          connection: "connected",
          warning: null,
          capturedPlan: true,
          run: {
            id: "run_test_mobile",
            status: "FAILED",
            testId: "tst_1",
            resolvedAt: "2026-12-16T02:46:00.000Z",
            cancellationRequestedAt: null,
            outcomeSummary: "Failed",
          },
          events,
        },
        client: {
          loadScreenshots: async () => ({ screenshots: [], failures: [] }),
          loadReplayVideo: async () => ({ bytes: videoBytes, mediaType: "video/webm", sha256: "a".repeat(64) }),
          getLiveView: async () => { throw new Error("unavailable"); },
          loadDebugger: async (_id: string, type: "console" | "network") => (type === "console" ? consoleRecords : networkRecords),
          loadMetrics: async () => ({ creditsUsed: null, browserTimeCreditsUsed: null, proxyDataCreditsUsed: null }),
          getFeedback: async () => null,
          setFeedback: async () => {},
        },
      });
    });

    // Wait for console logs and video metadata to load
    await page.getByText("Console message #1", { exact: true }).waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const btn = document.querySelector<HTMLButtonElement>(".replay-control-panel__fullscreen");
      return Boolean(btn && !btn.disabled);
    }, undefined, { timeout: 5000 });

    // 1. Mobile compact Option 1 header: Row 1 utility bar ([FAILED] date  ↻ ⋮ ×) + Row 2 full-width title
    const layoutMetrics = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>(".run-header")!;
      const identity = document.querySelector<HTMLElement>(".run-header__identity")!;
      const title = document.querySelector<HTMLElement>("#run-title")!;
      const mobileDate = document.querySelector<HTMLElement>(".run-header__mobile-date")!;
      const menuTrigger = document.querySelector<HTMLElement>(".run-title-menu__trigger")!;
      const actions = document.querySelector<HTMLElement>(".run-header__actions")!;
      const closeBtn = document.querySelector<HTMLElement>(".run-overlay__close")!;
      const headerRect = header.getBoundingClientRect();
      const idRect = identity.getBoundingClientRect();
      const titleRect = title.getBoundingClientRect();
      const mobileDateRect = mobileDate.getBoundingClientRect();
      const menuRect = menuTrigger.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      const closeRect = closeBtn.getBoundingClientRect();
      const badge = document.querySelector<HTMLElement>(".run-badge")!;
      const badgeRect = badge.getBoundingClientRect();
      const rerun = document.querySelector<HTMLElement>(".run-rerun")!;
      const rerunRect = rerun.getBoundingClientRect();
      const speedSelect = document.querySelector<HTMLElement>(".replay-control-panel select")!;
      const radii = [badge, rerun, menuTrigger, closeBtn, speedSelect].map((el) => getComputedStyle(el).borderRadius);
      const centerY = (r: DOMRect) => r.top + r.height / 2;
      return {
        headerHeight: headerRect.height,
        idWidth: idRect.width,
        titleWidth: titleRect.width,
        titleTop: titleRect.top,
        actionsBottom: actionsRect.bottom,
        badgeRight: badgeRect.right,
        mobileDateLeft: mobileDateRect.left,
        mobileDateRight: mobileDateRect.right,
        rerunLeft: rerunRect.left,
        rerunRight: rerunRect.right,
        rerunWidth: rerunRect.width,
        rerunAccessibleName: rerun.getAttribute("aria-label") ?? rerun.textContent?.trim() ?? "",
        menuLeft: menuRect.left,
        menuRight: menuRect.right,
        closeLeft: closeRect.left,
        rowCenters: [
          centerY(badgeRect),
          centerY(mobileDateRect),
          centerY(rerunRect),
          centerY(menuRect),
          centerY(closeRect),
        ],
        radii,
      };
    });
    assert.ok(layoutMetrics.headerHeight <= 96, `Expected compact .run-header height <= 96px on 390px viewport, got ${layoutMetrics.headerHeight}`);
    assert.ok(layoutMetrics.actionsBottom <= layoutMetrics.titleTop + 2, `Row 1 actions (${layoutMetrics.actionsBottom}) should sit above #run-title (${layoutMetrics.titleTop})`);
    assert.ok(layoutMetrics.idWidth >= 350 && layoutMetrics.titleWidth >= 350, `Expected full-width title on 390px viewport, got id=${layoutMetrics.idWidth}, title=${layoutMetrics.titleWidth}`);
    assert.ok(layoutMetrics.rerunWidth <= 40, `Expected compact icon-only Rerun button (width <= 40px), got ${layoutMetrics.rerunWidth}`);
    assert.match(layoutMetrics.rerunAccessibleName, /Rerun/i);
    assert.ok(layoutMetrics.badgeRight <= layoutMetrics.mobileDateLeft, `Badge (${layoutMetrics.badgeRight}) should sit left of mobile date (${layoutMetrics.mobileDateLeft})`);
    assert.ok(layoutMetrics.mobileDateRight <= layoutMetrics.rerunLeft + 2, `Mobile date (${layoutMetrics.mobileDateRight}) should sit left of Rerun (${layoutMetrics.rerunLeft})`);
    assert.ok(layoutMetrics.rerunRight <= layoutMetrics.menuLeft + 2, `Rerun (${layoutMetrics.rerunRight}) should sit left of Run actions (${layoutMetrics.menuLeft})`);
    assert.ok(layoutMetrics.menuRight <= layoutMetrics.closeLeft + 2, `Run actions (${layoutMetrics.menuRight}) should clear close button (${layoutMetrics.closeLeft})`);
    const minRowY = Math.min(...layoutMetrics.rowCenters);
    const maxRowY = Math.max(...layoutMetrics.rowCenters);
    assert.ok(maxRowY - minRowY <= 4, `All Row 1 utility controls should align vertically within 4px, spread=${maxRowY - minRowY}`);
    assert.ok(layoutMetrics.radii.every((r) => r === "0px"), `Expected square corners (0px), got ${layoutMetrics.radii.join(", ")}`);

    // Verify ⋮ dropdown menu opens inside 390px mobile viewport
    await page.getByRole("button", { name: "Run actions" }).click();
    await page.locator(".run-title-menu__list").waitFor({ state: "visible" });
    const menuListRect = await page.evaluate(() => document.querySelector<HTMLElement>(".run-title-menu__list")!.getBoundingClientRect());
    assert.ok(menuListRect.left >= 0 && menuListRect.right <= 390, `Dropdown menu should fit inside 390px viewport (${menuListRect.left}..${menuListRect.right})`);
    await page.keyboard.press("Escape");
    await page.locator(".run-title-menu__list").waitFor({ state: "hidden" });

    // 2. Fullscreen / zoom button works via pseudo-fullscreen fallback when requestFullscreen is absent
    const fsBtn = page.getByRole("button", { name: /Toggle replay fullscreen/i });
    assert.equal(await fsBtn.isDisabled(), false);
    await fsBtn.click();
    await page.waitForFunction(() => document.querySelector(".replay-stage")?.classList.contains("is-pseudo-fullscreen"));
    const fsRect = await page.evaluate(() => document.querySelector(".replay-stage")!.getBoundingClientRect());
    assert.equal(Math.round(fsRect.width), 390);
    assert.equal(Math.round(fsRect.height), 844);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".replay-stage")?.classList.contains("is-pseudo-fullscreen"));

    // 3. Fixed height on Logs / Console evidence panel across tabs
    const consoleHeight = await page.evaluate(() => document.querySelector(".run-evidence")!.getBoundingClientRect().height);
    assert.equal(Math.round(consoleHeight), 364, `Expected fixed .run-evidence height 364px on mobile, got ${consoleHeight}`);

    // Verify internal scrolling works on ConsolePanel
    const consoleScrollInfo = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".console-panel__scroll")!;
      return { clientHeight: scroller.clientHeight, scrollHeight: scroller.scrollHeight };
    });
    assert.ok(consoleScrollInfo.scrollHeight > consoleScrollInfo.clientHeight, "Console panel scroll container should overflow internally");

    // 4. Metrics tab shows real fallback metrics instead of "Not reported", and height remains locked at 364px
    await page.getByRole("tab", { name: "Metrics" }).click();
    await page.locator("#browser-evidence-panel-metrics").getByText("1440 × 900").waitFor({ state: "visible" });
    const metricsText = await page.locator("#browser-evidence-panel-metrics").innerText();
    assert.equal(metricsText.includes("Not reported"), false, `Metrics tab must not show "Not reported": ${metricsText}`);
    assert.match(metricsText, /DURATION/i);
    assert.match(metricsText, /8 passed · 1 failed/i);
    assert.match(metricsText, /CONSOLE LOGS/i);
    assert.match(metricsText, /120/);
    const metricsHeight = await page.evaluate(() => document.querySelector(".run-evidence")!.getBoundingClientRect().height);
    assert.equal(Math.round(metricsHeight), 364, "Metrics tab must keep .run-evidence locked at 364px");

    await page.getByRole("tab", { name: /Network/i }).click();
    const networkHeight = await page.evaluate(() => document.querySelector(".run-evidence")!.getBoundingClientRect().height);
    assert.equal(Math.round(networkHeight), 364, "Network tab must keep .run-evidence locked at 364px");

    // 5. Playing replay on mobile must NOT scroll the dialog/page down when steps advance
    await page.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>(".run-overlay")!;
      overlay.scrollTop = 0;
    });
    await page.getByRole("button", { name: "Play recording" }).click();
    await page.waitForTimeout(450);
    const scrollAfterPlayback = await page.evaluate(() => ({
      overlayTop: document.querySelector<HTMLElement>(".run-overlay")?.scrollTop ?? 0,
      windowY: window.scrollY,
    }));
    assert.equal(scrollAfterPlayback.overlayTop, 0, "Mobile playback step changes must not scroll .run-overlay down");
    assert.equal(scrollAfterPlayback.windowY, 0, "Mobile playback step changes must not scroll window down");
  } finally {
    await browser.close();
    await server.close();
  }
});
