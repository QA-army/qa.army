// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import { createServer } from "vite";

const uiRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const entry = "/@live-view-test-entry.ts";
const shots = process.env.LIVE_VIEW_SHOTS;

type Reply = { frame: { sequence: number; color: string } } | { fail: string };
type Harness = { reply: Reply; reads: number; mount(): void };

const image = "img[alt='Chrome browser screen, read-only Live View']";
const reply = (page: Page, next: Reply) =>
  page.evaluate((value) => { (window as unknown as { live: Harness }).live.reply = value; }, next);

test("Live View keeps the last picture through failures and follows a restarted browser", async () => {
  const server = await createServer({
    root: uiRoot,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    plugins: [{
      name: "live-view-test-harness",
      resolveId: (id) => (id === entry ? entry : null),
      load(id) {
        if (id !== entry) return null;
        return `
          import { mount } from "svelte";
          import RunMedia from "/src/run-page/run/RunMedia.svelte";
          const paint = async ({ sequence, color }) => {
            const canvas = new OffscreenCanvas(1440, 900);
            const context = canvas.getContext("2d");
            context.fillStyle = color; context.fillRect(0, 0, 1440, 900);
            context.fillStyle = "#fff"; context.font = "64px sans-serif"; context.fillText("Frame " + sequence, 80, 140);
            const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
            return { attempt: 1, sequence, offsetMs: sequence * 1000, sha256: color, viewport: { width: 1440, height: 900, device_pixel_ratio: 1 }, bytes };
          };
          const fail = (code) => { throw Object.assign(new Error("Live View request failed"), { code }); };
          const live = window.live = {
            reply: { fail: "not_found" }, reads: 0,
            mount() {
              mount(RunMedia, { target: document.getElementById("app"), props: {
                runs: {
                  getLiveView: async () => fail("not_found"),
                  loadScreenshots: async () => ({ items: [] }),
                  nativeFrames: { getFrame: async () => { live.reads += 1; return live.reply.fail ? fail(live.reply.fail) : paint(live.reply.frame); } },
                },
                runId: "run_live", mediaKind: "browser", attempt: 1, terminal: false, liveViewReady: true,
                selectedOffsetMs: null, selectedStepId: null, seekVersion: 0, timeline: [], totalSteps: 1, elapsedMs: null,
                onSelect() {}, onPlayback() {},
              } });
            },
          };
        `;
      },
      configureServer(srv) {
        srv.middlewares.use((req, res, next) => {
          if (req.url !== "/__live_view_test__.html") return next();
          res.setHeader("Content-Type", "text/html");
          res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body style="margin:0"><div id="app" style="height:100vh;display:grid"></div><script type="module" src="${entry}"></script></body></html>`);
        });
      },
    }],
  });
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address === "object");
  const browser = await chromium.launch({ headless: true });
  try {
    await Promise.all([{ width: 375, height: 637 }, { width: 1440, height: 900 }].map(async (size) => {
      const page = await browser.newPage({ viewport: size });
      await page.goto(`http://127.0.0.1:${address.port}/__live_view_test__.html`);
      await page.waitForFunction(() => "live" in window);
      await page.evaluate(() => (window as unknown as { live: Harness }).live.mount());

      await page.getByText("Waiting for live browser frames").waitFor();
      await reply(page, { frame: { sequence: 40, color: "#234" } });
      await page.locator(image).waitFor();
      const first = await page.locator(image).getAttribute("src");

      await reply(page, { fail: "unavailable" });
      await page.getByText("Reconnecting to Live View").waitFor({ timeout: 10_000 });
      assert.equal(await page.locator(image).getAttribute("src"), first, "a failed read must not blank the picture");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      if (shots) await page.screenshot({ path: join(shots, `reconnecting-${size.width}.png`) });

      // The runner restarted the browser, so its frames count from 1 again.
      await reply(page, { frame: { sequence: 1, color: "#262" } });
      await page.waitForFunction(([selector, old]) => document.querySelector(selector!)?.getAttribute("src") !== old, [image, first], { timeout: 10_000 });
      await page.getByText("Reconnecting").waitFor({ state: "detached" });
      if (shots) await page.screenshot({ path: join(shots, `live-${size.width}.png`) });

      // The server has no picture for this viewer any more (Run gone, or access lost): the old one must not linger.
      await reply(page, { fail: "not_found" });
      await page.locator(image).waitFor({ state: "detached", timeout: 20_000 });
      await reply(page, { frame: { sequence: 2, color: "#622" } });
      await page.locator(image).waitFor({ timeout: 10_000 });

      await reply(page, { fail: "forbidden" });
      await page.getByText("You no longer have access to this Live View").waitFor({ timeout: 10_000 });
      assert.equal(await page.locator(image).count(), 0, "a denied viewer must not keep the picture");
      const reads = await page.evaluate(() => (window as unknown as { live: Harness }).live.reads);
      await page.waitForTimeout(1_500);
      assert.equal(await page.evaluate(() => (window as unknown as { live: Harness }).live.reads), reads, "a denied viewer must stop asking");
      await page.close();
    }));
  } finally {
    await browser.close();
    await server.close();
  }
});
