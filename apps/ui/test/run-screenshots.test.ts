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

test("RunScreenshots fetches live captures incrementally without cancelling in-flight requests, wipes on auth failure, and cleans up on run switch/unmount", async () => {
  const virtualWrapperId = "/@run-screenshots-test-wrapper.svelte";
  const virtualEntryId = "/@run-screenshots-test-entry.ts";

  const server = await createServer({
    root: uiRoot,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    plugins: [
      {
        name: "run-screenshots-test-harness",
        resolveId(id) {
          if (id === virtualWrapperId || id === virtualEntryId) return id;
          return null;
        },
        load(id) {
          if (id === virtualWrapperId) {
            return `<script lang="ts">
  import RunScreenshots from "/src/run-page/run/RunScreenshots.svelte";
  import type { RunClient, RunEvent } from "/src/run-page/run/model.ts";

  let { runs, initialRunId = "run_1" }: { runs: RunClient; initialRunId?: string } = $props();
  let runId = $state(initialRunId);
  let events = $state<RunEvent[]>([]);
  let terminal = $state(false);

  export function pushCapture(evidenceId: string, stepIndex: number) {
    events = [
      ...events,
      {
        eventId: \`evt_\${stepIndex}_\${evidenceId}\`,
        runId,
        attempt: 1,
        sequence: stepIndex,
        elapsedMs: stepIndex * 1000,
        replayOffsetMs: stepIndex * 1000,
        kind: "evidence.ready",
        type: "CAPTURED",
        phase: null,
        state: null,
        outcome: null,
        correlation: { stepId: \`step_\${stepIndex}\`, actionId: null, assertionId: null },
        safePayload: { evidence_kind: "SCREENSHOT", evidence_id: evidenceId },
      },
    ];
  }

  export function setTerminal(next: boolean) {
    terminal = next;
  }

  export function switchRun(nextRunId: string, nextEvents: RunEvent[] = [], nextTerminal = false) {
    runId = nextRunId;
    events = nextEvents;
    terminal = nextTerminal;
  }
</script>
<RunScreenshots {runs} {runId} {events} {terminal} viewport={{ width: 640, height: 360 }} />`;
          }
          if (id === virtualEntryId) {
            return `
              import { mount, unmount } from "svelte";
              import Wrapper from "${virtualWrapperId}";
              (window as any).__mountRunScreenshots = (target: Element, props: Record<string, unknown>) =>
                mount(Wrapper, { target, props });
              (window as any).__unmountRunScreenshots = (comp: Record<string, unknown>) =>
                unmount(comp);
            `;
          }
          return null;
        },
        configureServer(srv) {
          srv.middlewares.use((req, res, next) => {
            if (req.url === "/__run_screenshots_test__.html") {
              res.setHeader("Content-Type", "text/html");
              res.end(`<!doctype html>
<html>
  <body>
    <div id="app"></div>
    <script type="module" src="${virtualEntryId}"></script>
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
    const page = await browser.newPage();
    await page.goto(`${baseUrl}/__run_screenshots_test__.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => typeof (window as unknown as { __mountRunScreenshots?: unknown }).__mountRunScreenshots === "function");

    const result = await page.evaluate(async () => {
      // Minimal valid 1x1 PNG bytes
      const pngBytes = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
        0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
        0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
        0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
        0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
        0x44, 0xae, 0x42, 0x60, 0x82,
      ]);

      const createdUrls: string[] = [];
      const revokedUrls: string[] = [];
      const origCreate = URL.createObjectURL.bind(URL);
      const origRevoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        const u = origCreate(obj);
        createdUrls.push(u);
        return u;
      };
      URL.revokeObjectURL = (u: string) => {
        revokedUrls.push(u);
        origRevoke(u);
      };

      const makeShot = (runId: string, evidenceId: string) => ({
        evidence: {
          evidenceId,
          runId,
          attempt: 1,
          replayPart: null,
          type: "screenshot" as const,
          mediaType: "image/png",
          sha256: "0".repeat(64),
          byteSize: pngBytes.byteLength,
          capturedAt: "2026-12-28T00:00:00.000Z",
        },
        bytes: pngBytes,
      });

      const flush = () => new Promise<void>((r) => setTimeout(r, 20));

      type PendingReq = {
        runId: string;
        ids: string[];
        resolve: (value: unknown) => void;
        reject: (err: unknown) => void;
      };
      const calls: Array<{ runId: string; ids: string[] }> = [];
      const pending: PendingReq[] = [];

      const runs = {
        loadScreenshots(runId: string, ids: readonly string[]) {
          const copy = [...ids];
          calls.push({ runId, ids: copy });
          return new Promise((resolve, reject) => {
            pending.push({ runId, ids: copy, resolve, reject });
          });
        },
      };

      const mountFn = (window as unknown as { __mountRunScreenshots: (t: Element, p: Record<string, unknown>) => any }).__mountRunScreenshots;
      const unmountFn = (window as unknown as { __unmountRunScreenshots: (c: any) => void }).__unmountRunScreenshots;
      const comp = mountFn(document.getElementById("app")!, { runs, initialRunId: "run_live" });

      // 1. Live incremental arrivals while earlier requests remain in flight
      comp.pushCapture("evd_1", 1);
      await flush();
      comp.pushCapture("evd_2", 2);
      await flush();
      comp.pushCapture("evd_3", 3);
      await flush();

      // Resolve evd_1 while evd_2 and evd_3 are still pending
      pending.shift()!.resolve({ screenshots: [makeShot("run_live", "evd_1")], failures: [] });
      await flush();
      const imgsWhileLive = document.querySelectorAll(".run-evidence-gallery img").length;

      // Push evd_4 and mark terminal while evd_2, evd_3, evd_4 are still in flight
      comp.pushCapture("evd_4", 4);
      await flush();
      comp.setTerminal(true);
      await flush();

      const liveCallsSnapshot = calls.map((c) => `${c.runId}:${c.ids.join(",")}`);

      // Resolve out of order (evd_3, then evd_2, then evd_4)
      const req2 = pending.shift()!;
      const req3 = pending.shift()!;
      const req4 = pending.shift()!;
      req3.resolve({ screenshots: [makeShot("run_live", "evd_3")], failures: [] });
      await flush();
      req2.resolve({ screenshots: [makeShot("run_live", "evd_2")], failures: [] });
      await flush();
      req4.resolve({ screenshots: [makeShot("run_live", "evd_4")], failures: [] });
      await flush();

      const imgsAfterAll = document.querySelectorAll(".run-evidence-gallery img").length;
      const loadingAfterAll = document.body.textContent?.includes("Loading verified Run screenshots") ?? false;

      // 2. Partial failure is preserved across new arrivals and retried selectively
      comp.pushCapture("evd_5", 5);
      await flush();
      pending.shift()!.resolve({
        screenshots: [],
        failures: [{ evidenceId: "evd_5", message: "Hash mismatch" }],
      });
      await flush();

      comp.pushCapture("evd_6", 6);
      await flush();
      const callsBeforeRetry = calls.map((c) => c.ids.join(","));
      pending.shift()!.resolve({ screenshots: [makeShot("run_live", "evd_6")], failures: [] });
      await flush();
      const partialNoticeVisible = document.body.textContent?.includes("Some screenshots failed to load") ?? false;

      const retryBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Try screenshots again"));
      retryBtn?.click();
      await flush();
      const retryReq = pending.shift()!;
      const retryIds = [...retryReq.ids];
      retryReq.resolve({ screenshots: [makeShot("run_live", "evd_5")], failures: [] });
      await flush();
      const imgsAfterPartialRetry = document.querySelectorAll(".run-evidence-gallery img").length;

      // 3. Auth failure wipes cached images and suppresses stale concurrent responses; Retry recovers
      comp.pushCapture("evd_7", 7);
      await flush();
      comp.pushCapture("evd_8", 8);
      await flush();
      const authReq7 = pending.shift()!;
      const staleReq8 = pending.shift()!;
      authReq7.reject(Object.assign(new Error("Session expired"), { code: "unauthorized" }));
      await flush();
      const imgsAfterAuthFail = document.querySelectorAll(".run-evidence-gallery img").length;
      const authNoticeVisible = document.body.textContent?.includes("Could not load screenshots") ?? false;

      // Stale concurrent request settles after auth failure — must NOT repopulate gallery
      staleReq8.resolve({ screenshots: [makeShot("run_live", "evd_8")], failures: [] });
      await flush();
      const imgsAfterStaleAuth = document.querySelectorAll(".run-evidence-gallery img").length;

      // Retry after auth failure re-fetches all 8 cleanly
      const authRetryBtn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Try screenshots again"));
      authRetryBtn?.click();
      await flush();
      const authRetryReq = pending.shift()!;
      const authRetryCount = authRetryReq.ids.length;
      authRetryReq.resolve({
        screenshots: authRetryReq.ids.map((eid) => makeShot("run_live", eid)),
        failures: [],
      });
      await flush();
      const imgsAfterAuthRetry = document.querySelectorAll(".run-evidence-gallery img").length;

      // 4. Switching runId invalidates pending fetches from the previous run
      comp.pushCapture("evd_9", 9);
      await flush();
      const oldRunReq = pending.shift()!;
      comp.switchRun("run_next", [], false);
      await flush();
      const createdBeforeOldSettle = createdUrls.length;
      oldRunReq.resolve({ screenshots: [makeShot("run_live", "evd_9")], failures: [] });
      await flush();
      const imgsOnNewEmptyRun = document.querySelectorAll(".run-evidence-gallery img").length;
      const createdAfterOldSettle = createdUrls.length;

      // 5. Unmount cancels in-flight writes and revokes all cached blob URLs
      comp.pushCapture("evd_next_1", 1);
      await flush();
      const unmountReq = pending.shift()!;
      unmountFn(comp);
      const createdBeforeUnmountSettle = createdUrls.length;
      unmountReq.resolve({ screenshots: [makeShot("run_next", "evd_next_1")], failures: [] });
      await flush();
      const createdAfterUnmountSettle = createdUrls.length;

      return {
        liveCallsSnapshot,
        imgsWhileLive,
        imgsAfterAll,
        loadingAfterAll,
        callsBeforeRetry,
        partialNoticeVisible,
        retryIds,
        imgsAfterPartialRetry,
        imgsAfterAuthFail,
        authNoticeVisible,
        imgsAfterStaleAuth,
        authRetryCount,
        imgsAfterAuthRetry,
        imgsOnNewEmptyRun,
        leakedOnRunSwitch: createdAfterOldSettle - createdBeforeOldSettle,
        leakedOnUnmount: createdAfterUnmountSettle - createdBeforeUnmountSettle,
        unrevokedBlobUrls: createdUrls.length - revokedUrls.length,
      };
    });

    // Incremental fetch: each live screenshot fetched once, zero duplicates, terminal flip did not restart
    assert.deepEqual(result.liveCallsSnapshot, [
      "run_live:evd_1",
      "run_live:evd_2",
      "run_live:evd_3",
      "run_live:evd_4",
    ]);
    assert.equal(result.imgsWhileLive, 1);
    assert.equal(result.imgsAfterAll, 4);
    assert.equal(result.loadingAfterAll, false);

    // Partial failure preserved across new live arrival and retried selectively
    assert.equal(result.callsBeforeRetry.at(-1), "evd_6");
    assert.equal(result.partialNoticeVisible, true);
    assert.deepEqual(result.retryIds, ["evd_5"]);
    assert.equal(result.imgsAfterPartialRetry, 6);

    // Auth failure wipe + stale suppression + retry recovery
    assert.equal(result.imgsAfterAuthFail, 0);
    assert.equal(result.authNoticeVisible, true);
    assert.equal(result.imgsAfterStaleAuth, 0);
    assert.equal(result.authRetryCount, 8);
    assert.equal(result.imgsAfterAuthRetry, 8);

    // Run switch and unmount cleanup
    assert.equal(result.imgsOnNewEmptyRun, 0);
    assert.equal(result.leakedOnRunSwitch, 0);
    assert.equal(result.leakedOnUnmount, 0);
    assert.equal(result.unrevokedBlobUrls, 0);
  } finally {
    await browser.close();
    await server.close();
  }
});
