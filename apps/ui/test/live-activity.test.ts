// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import { createServer } from "vite";

const uiRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const entry = "/@live-activity-test-entry.ts";
const shots = process.env.LIVE_VIEW_SHOTS;

type Next = { state?: "waiting" | "unavailable" | null; lines?: number; restarted?: number; fail?: boolean };
type Harness = { reads: number; set(next: Next): void; finish(): void };
const live = <T>(page: Page, run: (harness: Harness) => T) => page.evaluate(`(${run.toString()})(window.live)`) as Promise<T>;

const harness = `
  import { flushSync } from "svelte";
  import { createClassComponent } from "svelte/legacy";
  import RunDetail from "/src/run-page/run/RunDetail.svelte";
  const at = (n) => new Date(Date.UTC(2026, 11, 26, 9, 0, n)).toISOString();
  const base = (n) => ({ sequence: n, observedAt: at(n), monotonicMs: n * 1000, pageId: "page_1" });
  const line = (n) => ({ ...base(n), kind: "console", payload: { level: n % 3 ? "log" : "error", text: "Console line " + n, source: "https://shop.example.test/app.js" } });
  const call = (n) => ({ ...base(n), kind: "network.request", requestId: "req_" + String(n).padStart(24, "0"), payload: { url: "https://shop.example.test/api/cart/" + n, method: "GET", resource_type: "fetch" } });
  const range = (from, to, make) => Array.from({ length: to - from + 1 }, (_, i) => make(from + i));
  // A browser restarted inside the Run numbers its records from 1 again.
  const after = (n) => ({ ...line(n), observedAt: at(600 + n), payload: { level: "log", text: "After restart " + n, source: "page" } });
  const metrics = { creditsUsed: null, browserTimeCreditsUsed: null, proxyDataCreditsUsed: null };
  const step = { id: "stp_1", position: 1, type: "act", instruction: "Add the jacket to the cart", enabled: true };
  const event = (sequence, kind, type, stepId, safePayload) => ({ eventId: "evt_" + sequence, runId: "run_live", attempt: 1, sequence, elapsedMs: sequence * 100, replayOffsetMs: 0,
    kind, type, phase: null, state: null, outcome: null, correlation: { stepId, actionId: null, assertionId: null }, safePayload });
  const events = [event(1, "browser.state", "ALLOCATED", null, { viewport_width: 1440, viewport_height: 900 }), event(2, "step.state", "STARTED", "stp_1", { step: { ...step, title: step.instruction } })];
  const page = (status, list) => ({ kind: "ready", forbidden: false, message: "", connection: "connected", warning: null, capturedPlan: true, events: list,
    run: { id: "run_live", status, testId: "tst_1", resolvedAt: at(0), cancellationRequestedAt: null, outcomeSummary: null } });
  let current = { state: "waiting", lines: 0, restarted: 0, fail: false }, revision = 0;
  const client = {
    async readActivity(runId) {
      window.live.reads += 1;
      if (current.fail) throw Object.assign(new Error("Service unavailable"), { code: "unavailable" });
      const from = Math.max(1, current.lines - 199);
      return { runId, revision, console: current.restarted ? range(1, current.restarted, after) : range(from, current.lines, line), network: range(from, current.lines, call), metrics, ...(current.state ? { state: current.state } : {}) };
    },
    loadDebugger: async (_id, type) => range(1, 151, type === "console" ? line : call),
    loadScreenshots: async () => ({ screenshots: [], failures: [] }),
    loadReplayVideo: async () => { throw new Error("unavailable"); }, getLiveView: async () => { throw new Error("unavailable"); },
    loadMetrics: async () => metrics, getFeedback: async () => null, setFeedback: async () => {},
  };
  window.live = { reads: 0 };
  if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.dataset.theme = 'dark';
  const detail = createClassComponent({ component: RunDetail, target: document.getElementById("app"), props: {
    productName: "QA.army", mediaKind: "browser", onClose() {}, onRefresh() {}, onRerun: async () => {}, onCancel: async () => {},
    test: { name: "A shopper can add a jacket to the cart", enabled: true, steps: [step] }, page: page("RUNNING", events), client } });
  Object.assign(window.live, {
    set(next) { current = { ...current, ...next }; revision += 1; },
    finish() { detail.$set({ page: page("PASSED", [...events, event(9, "result.final", "RUN_COMPLETED", null, { effective_attempt: 1, passed_steps: 1, failed_steps: 0, error_steps: 0, duration_ms: 9000 })]) }); flushSync(); },
  });
`;

test("Console and Network follow a running Run and keep their records when it finishes", async () => {
  const server = await createServer({
    root: uiRoot,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    plugins: [{
      name: "live-activity-test-harness",
      resolveId: (id) => (id === entry ? entry : null),
      load: (id) => (id === entry ? harness : null),
      configureServer(srv) {
        srv.middlewares.use((req, res, next) => {
          if (req.url !== "/__live_activity_test__.html") return next();
          res.setHeader("Content-Type", "text/html");
          res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body style="margin:0"><div id="app"></div><script type="module" src="${entry}"></script></body></html>`);
        });
      },
    }],
  });
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/__live_activity_test__.html`;
  const browser = await chromium.launch({ headless: true });
  const open = async (width: number, height: number, colorScheme: "light" | "dark") => {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme });
    await page.goto(url);
    await page.waitForFunction(() => "finish" in ((window as unknown as { live?: object }).live ?? {}));
    return page;
  };
  try {
    await (await open(1280, 720, "light")).close();
    await Promise.all([[375, 637, "light"], [375, 637, "dark"], [1440, 900, "light"], [1440, 900, "dark"], [1280, 720, "light"], [1920, 1080, "light"]].map(async ([width, height, scheme]) => {
      const page = await open(width as number, height as number, scheme as "light" | "dark");
      const consolePanel = page.getByRole("tabpanel", { name: "Console" });
      const shot = async (name: string) => {
        if (!shots) return;
        await page.locator(".run-evidence, [aria-label='Run diagnostic evidence']").first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shots, `${name}-${width}-${scheme}.png`) });
      };
      await consolePanel.getByText("Waiting for browser activity…").waitFor();
      assert.equal(await page.getByText("Updates interrupted").count(), 0);
      await shot("waiting");

      await live(page, (h) => h.set({ state: null, lines: 4 }));
      await consolePanel.getByText("Console line 4", { exact: true }).waitFor();
      await live(page, (h) => h.set({ lines: 5 }));
      await consolePanel.getByText("Console line 5", { exact: true }).waitFor();
      await shot("console");

      // New lines stay in view until the viewer scrolls back, past the first page too.
      const position = () => page.locator(".console-panel__scroll").evaluate((list) => ({ top: list.scrollTop, left: list.scrollHeight - list.scrollTop - list.clientHeight }));
      await live(page, (h) => h.set({ lines: 130 }));
      await consolePanel.getByText("Console line 130", { exact: true }).waitFor();
      assert.ok((await position()).left < 2, "the newest line is in view");
      await shot("following");
      await page.locator(".console-panel__scroll").evaluate((list) => { list.scrollTop = 40; });
      await page.waitForTimeout(100);
      await live(page, (h) => h.set({ lines: 140 }));
      await page.getByRole("tab", { name: "Console" }).getByText("140").waitFor();
      assert.equal((await position()).top, 40, "a viewer reading older lines is not moved");
      await live(page, (h) => h.set({ lines: 150 }));
      await consolePanel.getByRole("button", { name: "Previous" }).click();
      await consolePanel.getByText("Console line 1", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

      await page.getByRole("tab", { name: "Network" }).click();
      await page.getByRole("tabpanel", { name: "Network" }).getByText("https://shop.example.test/api/cart/150").first().waitFor();
      await shot("network");
      await page.getByRole("tab", { name: "Console" }).click();
      await consolePanel.getByText("Console line 150", { exact: true }).waitFor();

      await live(page, (h) => h.set({ restarted: 2 }));
      await consolePanel.getByText("After restart 2", { exact: true }).waitFor();
      assert.equal(await page.locator(".console-panel__scroll li").last().getByText("After restart 2", { exact: true }).count(), 1, "records after a restart come last");

      // A failed read keeps what is on screen.
      await live(page, (h) => h.set({ fail: true }));
      await page.waitForTimeout(1_800);
      assert.equal(await consolePanel.getByText("Console line 150", { exact: true }).count(), 1);

      // The stored log joins the live records without repeating them.
      await live(page, (h) => { h.set({ fail: false, state: "waiting", lines: 0, restarted: 0 }); h.finish(); });
      await page.getByRole("tab", { name: "Console" }).getByText("153").waitFor();
      await consolePanel.getByText("Console line 151", { exact: true }).waitFor();
      await page.close();
    }));

    // A protected Run says so and stops asking.
    const page = await open(1440, 900, "light");
    await live(page, (h) => h.set({ state: "unavailable" }));
    await page.getByRole("tabpanel", { name: "Console" }).getByText("Live activity unavailable").waitFor();
    const reads = await live(page, (h) => h.reads);
    await page.waitForTimeout(2_000);
    assert.equal(await live(page, (h) => h.reads), reads);
  } finally {
    await browser.close();
    await server.close();
  }
});
