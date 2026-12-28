// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { chromium } from "playwright";
import { build } from "vite";
import type { RunScreengraph } from "../src/run-page/run/model.ts";

const uiRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const SAMPLE_GRAPH: RunScreengraph = {
  runId: "run_sg_test",
  scope: { app: "storefront.example.test" },
  coverage: { captures: 2, tracked: 2, missing: [], stopped: null },
  start: { to: "scr_home", positions: [1], label: "Open storefront" },
  end: { from: "scr_checkout", failed: false, position: 2, title: "Open checkout", shot: "shot_2" },
  screens: [
    {
      id: "scr_home",
      name: "Home",
      basis: "testids",
      setupOnly: false,
      stays: 0,
      anchors: ["Shop now", "Cart"],
      example: { shot: "shot_1", position: 1 },
      visits: [{ index: 0, position: 1, planStep: 1, title: "Open storefront", shot: "shot_1" }],
    },
    {
      id: "scr_checkout",
      name: "Checkout",
      basis: "testids",
      setupOnly: false,
      stays: 0,
      anchors: ["Place order", "Total"],
      example: { shot: "shot_2", position: 2 },
      visits: [{ index: 1, position: 2, planStep: 2, title: "Open checkout", shot: "shot_2" }],
    },
  ],
  moves: [
    {
      key: "scr_home->scr_checkout:tap",
      from: "scr_home",
      to: "scr_checkout",
      label: "Checkout",
      move: "tap",
      firstVisit: true,
      taken: [{ index: 0, position: 2, planStep: 2, shot: "shot_2", untracked: 0 }],
    },
  ],
};

async function buildRunDetailFixture(): Promise<{
  dir: string;
  url: string;
  close: () => Promise<void>;
  assets: string[];
}> {
  const dir = mkdtempSync(join(tmpdir(), "qa-army-lazy-sg-"));
  const virtualEntry = join(uiRoot, "__lazy_screengraph_test_entry.ts");
  await build({
    root: uiRoot,
    configFile: false,
    logLevel: "silent",
    base: "/",
    plugins: [
      {
        name: "lazy-screengraph-test-entry",
        resolveId: (id) => (id === virtualEntry ? id : null),
        load(id) {
          if (id !== virtualEntry) return null;
          return `
            import { mount } from "svelte";
            import RunDetail from "./src/run-page/run/RunDetail.svelte";
            (window as unknown as { __mountRunDetail: unknown }).__mountRunDetail = (
              target: Element,
              props: Record<string, unknown>,
            ) => mount(RunDetail, { target, props });
          `;
        },
      },
      svelte(),
    ],
    build: {
      target: "es2022",
      outDir: dir,
      emptyOutDir: true,
      rollupOptions: { input: { "run-page": virtualEntry } },
    },
  });

  const assetsDir = join(dir, "assets");
  const assets = readdirSync(assetsDir);
  const entryJs = assets.find((f) => f.startsWith("run-page-") && f.endsWith(".js"));
  const entryCss = assets.find((f) => f.startsWith("run-page-") && f.endsWith(".css"));
  assert.ok(entryJs, "Expected built run-page entry JS");
  assert.ok(entryCss, "Expected built run-page entry CSS");

  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/${entryCss}"></head><body style="margin:0"><div id="app"></div><script type="module" src="/assets/${entryJs}"></script></body></html>`;

  const server = createHttpServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, { "content-type": MIME[".html"] });
      res.end(html);
      return;
    }
    if (pathname.startsWith("/assets/")) {
      const name = pathname.slice("/assets/".length);
      if (assets.includes(name)) {
        res.writeHead(200, { "content-type": MIME[extname(name)] ?? "application/octet-stream" });
        res.end(readFileSync(join(assetsDir, name)));
        return;
      }
    }
    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  return {
    dir,
    url: `http://127.0.0.1:${address.port}`,
    assets,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function mountProps(withScreengraph: boolean) {
  const stepDefs = [
    { id: "stp_1", position: 1, type: "act", instruction: "Open storefront", enabled: true },
    { id: "stp_2", position: 2, type: "assert", instruction: "Open checkout", enabled: true },
  ];
  const events = [
    {
      eventId: "evt_alloc",
      runId: "run_sg_test",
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
    {
      eventId: "evt_s1_start",
      runId: "run_sg_test",
      attempt: 1,
      sequence: 2,
      elapsedMs: 100,
      replayOffsetMs: 100,
      kind: "step.state",
      type: "STARTED",
      phase: "STARTED",
      state: null,
      outcome: null,
      correlation: { stepId: "stp_1", actionId: null, assertionId: null },
      safePayload: { step: { ...stepDefs[0], title: stepDefs[0].instruction } },
    },
    {
      eventId: "evt_s1_done",
      runId: "run_sg_test",
      attempt: 1,
      sequence: 3,
      elapsedMs: 500,
      replayOffsetMs: 500,
      kind: "step.state",
      type: "PASSED",
      phase: "COMPLETED",
      state: null,
      outcome: "PASSED",
      correlation: { stepId: "stp_1", actionId: null, assertionId: null },
      safePayload: { step: { ...stepDefs[0], title: stepDefs[0].instruction } },
    },
    {
      eventId: "evt_s2_start",
      runId: "run_sg_test",
      attempt: 1,
      sequence: 4,
      elapsedMs: 600,
      replayOffsetMs: 600,
      kind: "step.state",
      type: "STARTED",
      phase: "STARTED",
      state: null,
      outcome: null,
      correlation: { stepId: "stp_2", actionId: null, assertionId: null },
      safePayload: { step: { ...stepDefs[1], title: stepDefs[1].instruction } },
    },
    {
      eventId: "evt_s2_done",
      runId: "run_sg_test",
      attempt: 1,
      sequence: 5,
      elapsedMs: 1000,
      replayOffsetMs: 1000,
      kind: "step.state",
      type: "PASSED",
      phase: "COMPLETED",
      state: null,
      outcome: "PASSED",
      correlation: { stepId: "stp_2", actionId: null, assertionId: null },
      safePayload: { step: { ...stepDefs[1], title: stepDefs[1].instruction } },
    },
    {
      eventId: "evt_final",
      runId: "run_sg_test",
      attempt: 1,
      sequence: 6,
      elapsedMs: 1200,
      replayOffsetMs: 1200,
      kind: "result.final",
      type: "RUN_COMPLETED",
      phase: "COMPLETED",
      state: "PASSED",
      outcome: "PASSED",
      correlation: { stepId: null, actionId: null, assertionId: null },
      safePayload: {
        effective_attempt: 1,
        recording_finalization: "OMITTED",
        passed_steps: 2,
        failed_steps: 0,
        error_steps: 0,
        duration_ms: 1200,
      },
    },
  ];
  return { withScreengraph, stepDefs, events, sampleGraph: SAMPLE_GRAPH };
}

test("RunScreengraph chunk is split out, stays unloaded by default, loads on demand, and recovers from chunk failure", async () => {
  const fixture = await buildRunDetailFixture();
  const sgJs = fixture.assets.find((f) => f.startsWith("RunScreengraph-") && f.endsWith(".js"));
  const sgCss = fixture.assets.find((f) => f.startsWith("RunScreengraph-") && f.endsWith(".css"));
  assert.ok(sgJs, `Expected async RunScreengraph JS chunk in [${fixture.assets.join(", ")}]`);
  assert.ok(sgCss, `Expected async RunScreengraph CSS chunk in [${fixture.assets.join(", ")}]`);

  const browser = await chromium.launch({ headless: true });
  try {
    const mountRun = async (page: Awaited<ReturnType<typeof browser.newPage>>, withScreengraph: boolean) => {
      const data = mountProps(withScreengraph);
      await page.waitForFunction(() => typeof (window as unknown as { __mountRunDetail?: unknown }).__mountRunDetail === "function");
      await page.evaluate(({ withScreengraph: hasSg, stepDefs, events, sampleGraph }) => {
        const client: Record<string, unknown> = {
          loadScreenshots: async () => [],
          loadReplayVideo: async () => { throw new Error("unavailable"); },
          getLiveView: async () => { throw new Error("unavailable"); },
          loadDebugger: async (_id: string, type: "console" | "network") => (
            type === "console"
              ? [{ sequence: 1, observedAt: "2026-12-27T00:00:00.000Z", monotonicMs: 100, kind: "console", pageId: "p1", payload: { level: "log", text: "Storefront ready", source: "app.js" } }]
              : []
          ),
          loadMetrics: async () => ({ creditsUsed: null, browserTimeCreditsUsed: null, proxyDataCreditsUsed: null }),
          getFeedback: async () => null,
          setFeedback: async () => ({ runId: "run_sg_test", useful: true, createdAt: "", updatedAt: "" }),
        };
        if (hasSg) {
          client.loadScreengraph = async () => sampleGraph;
        }
        const mountFn = (window as unknown as { __mountRunDetail: (t: Element, p: Record<string, unknown>) => void }).__mountRunDetail;
        mountFn(document.getElementById("app")!, {
          productName: "QA.army",
          mediaKind: "browser",
          hasRecording: false,
          onClose: () => {},
          onRefresh: () => {},
          test: { name: "Checkout flow", enabled: true, steps: stepDefs },
          page: {
            kind: "ready",
            forbidden: false,
            message: "",
            connection: "connected",
            warning: null,
            capturedPlan: true,
            run: { id: "run_sg_test", status: "PASSED", testId: "tst_1", resolvedAt: "2026-12-27T00:00:00.000Z", cancellationRequestedAt: null, outcomeSummary: "Passed" },
            events,
          },
          client,
        });
      }, data);
      await page.getByText("Storefront ready", { exact: true }).waitFor({ state: "visible" });
    };

    // 1. Without loadScreengraph: 0 RunScreengraph requests even after clicking Screengraph tab.
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const requested: string[] = [];
      page.on("request", (req) => requested.push(new URL(req.url()).pathname));
      await page.goto(fixture.url, { waitUntil: "networkidle" });
      await mountRun(page, false);
      assert.equal(requested.some((p) => p.includes("RunScreengraph")), false, "Default load must not fetch RunScreengraph");
      await page.getByRole("tab", { name: "Screengraph" }).click();
      await page.waitForTimeout(150);
      assert.equal(requested.some((p) => p.includes("RunScreengraph")), false, "Tab without loadScreengraph must not fetch RunScreengraph");
      await page.close();
    }

    // 2. With loadScreengraph: 0 requests until clicked; recovers cleanly from dropped chunk connection.
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const sgRequests: string[] = [];
      page.on("request", (req) => {
        const pathname = new URL(req.url()).pathname;
        if (pathname.includes("RunScreengraph")) sgRequests.push(pathname);
      });
      await page.goto(fixture.url, { waitUntil: "networkidle" });
      await mountRun(page, true);
      // Tab count still populates without downloading RunScreengraph chunk.
      await page.getByRole("tab", { name: "Screengraph" }).getByText("2").waitFor({ state: "visible" });
      assert.equal(sgRequests.length, 0, "Unopened Screengraph tab must not fetch RunScreengraph chunk");

      // Simulate dropped connection on the lazy JS chunk.
      let failChunk = true;
      await page.route(`**/assets/${sgJs}`, (route) => {
        if (failChunk) return route.abort("failed");
        return route.continue();
      });

      await page.getByRole("tab", { name: "Screengraph" }).click();
      await page.getByText("Could not load Screengraph", { exact: true }).waitFor({ state: "visible" });
      assert.equal(
        await page.locator(".run-evidence").getAttribute("data-qa-evidence-state"),
        "error",
      );

      // Switching away to Console still works cleanly after a chunk failure.
      await page.getByRole("tab", { name: "Console" }).click();
      await page.getByText("Storefront ready", { exact: true }).waitFor({ state: "visible" });

      // Restore connection and retry via tab click -> chunk loads and renders stage + compact view.
      failChunk = false;
      await page.getByRole("tab", { name: "Screengraph" }).click();
      await page.locator("dialog.sg-stage[open]").waitFor({ state: "visible" });
      assert.ok(sgRequests.some((p) => p.endsWith(sgJs)), "Expected RunScreengraph JS chunk to be requested");
      assert.ok(sgRequests.some((p) => p.endsWith(sgCss)), "Expected RunScreengraph CSS chunk to be requested");
      assert.equal(
        await page.locator(".run-evidence").getAttribute("data-qa-evidence-state"),
        "ready",
      );

      // Collapse modal and verify compact view + Retry button recovery path on a second page.
      await page.getByRole("button", { name: "Collapse" }).click();
      await page.locator("dialog.sg-stage[open]").waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Open full view" }).waitFor({ state: "visible" });
      await page.close();
    }

    // 3. Explicit Retry button recovery (without switching tabs) + tab-switch cancellation during slow load.
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(fixture.url, { waitUntil: "networkidle" });
      await mountRun(page, true);
      await page.getByRole("tab", { name: "Screengraph" }).getByText("2").waitFor({ state: "visible" });

      let mode: "fail" | "delay" | "ok" = "fail";
      await page.route(`**/assets/${sgJs}`, async (route) => {
        if (mode === "fail") return route.abort("failed");
        if (mode === "delay") await new Promise((r) => setTimeout(r, 250));
        return route.continue();
      });

      await page.getByRole("tab", { name: "Screengraph" }).click();
      await page.getByText("Could not load Screengraph", { exact: true }).waitFor({ state: "visible" });

      // Click Retry directly in the diagnostic notice.
      mode = "ok";
      await page.getByRole("button", { name: "Retry" }).click();
      await page.getByRole("button", { name: "Open full view" }).waitFor({ state: "visible" });
      assert.equal(
        await page.locator(".run-evidence").getAttribute("data-qa-evidence-state"),
        "ready",
      );
      await page.close();
    }

    // 4. Switching away to Console while slow chunk is in flight must not open the Screengraph modal.
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(fixture.url, { waitUntil: "networkidle" });
      await mountRun(page, true);
      await page.route(`**/assets/${sgJs}`, async (route) => {
        await new Promise((r) => setTimeout(r, 300));
        await route.continue();
      });
      await page.getByRole("tab", { name: "Screengraph" }).click();
      await page.getByRole("tab", { name: "Console" }).click();
      await page.waitForTimeout(450);
      assert.equal(await page.locator("dialog.sg-stage[open]").count(), 0, "Stale Screengraph click must not open modal after tab switch");
      assert.equal(await page.locator(".run-evidence").getAttribute("data-qa-evidence-panel"), "console");
      await page.close();
    }

    // 5. ?open=screengraph deep-link auto-loads the chunk and renders the Screengraph view.
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.goto(`${fixture.url}/?open=screengraph`, { waitUntil: "networkidle" });
      const data = mountProps(true);
      await page.waitForFunction(() => typeof (window as unknown as { __mountRunDetail?: unknown }).__mountRunDetail === "function");
      await page.evaluate(({ stepDefs, events, sampleGraph }) => {
        const mountFn = (window as unknown as { __mountRunDetail: (t: Element, p: Record<string, unknown>) => void }).__mountRunDetail;
        mountFn(document.getElementById("app")!, {
          productName: "QA.army",
          mediaKind: "browser",
          hasRecording: false,
          onClose: () => {},
          onRefresh: () => {},
          test: { name: "Checkout flow", enabled: true, steps: stepDefs },
          page: {
            kind: "ready",
            forbidden: false,
            message: "",
            connection: "connected",
            warning: null,
            capturedPlan: true,
            run: { id: "run_sg_test", status: "PASSED", testId: "tst_1", resolvedAt: "2026-12-27T00:00:00.000Z", cancellationRequestedAt: null, outcomeSummary: "Passed" },
            events,
          },
          client: {
            loadScreenshots: async () => [],
            loadReplayVideo: async () => { throw new Error("unavailable"); },
            getLiveView: async () => { throw new Error("unavailable"); },
            loadDebugger: async () => [],
            loadMetrics: async () => ({ creditsUsed: null, browserTimeCreditsUsed: null, proxyDataCreditsUsed: null }),
            loadScreengraph: async () => sampleGraph,
            getFeedback: async () => null,
            setFeedback: async () => ({ runId: "run_sg_test", useful: true, createdAt: "", updatedAt: "" }),
          },
        });
      }, data);
      await page.getByRole("button", { name: "Open full view" }).waitFor({ state: "visible" });
      assert.equal(await page.locator(".run-evidence").getAttribute("data-qa-evidence-panel"), "screengraph");
      assert.equal(await page.locator(".run-evidence").getAttribute("data-qa-evidence-state"), "ready");
      await page.close();
    }
  } finally {
    await browser.close();
    await fixture.close();
  }
});
