// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import {
  bugStateGroupToTab,
  bugTabToStateGroup,
  buildBugFixPipelineStages,
  buildOpenRunArgs,
  isEditableKeyboardTarget,
  normalizeCategoryFilter,
  resolveBugTriageShortcut,
  type ProjectBug,
} from "../src/bugs/bug-model.ts";

const here = dirname(fileURLToPath(import.meta.url));
const uiRoot = join(here, "..");

function makeBug(overrides: Partial<ProjectBug> = {}): ProjectBug {
  return {
    id: "bug_1",
    workspaceId: "ws_1",
    projectId: "prj_1",
    projectKey: "QAW-1",
    fingerprint: "fp_1",
    kind: "LATENCY_REGRESSION",
    category: "LATENCY_CPU",
    severity: "P1",
    title: "Slow checkout button click",
    summary: "INP exceeded 400ms",
    stateGroup: "TRIAGE",
    source: "PR_RUN",
    prNumber: 42,
    testId: "tst_checkout_1",
    lastSeenRunId: "run_abc",
    occurrencesCount: 2,
    regressedCount: 0,
    latestEvidence: {
      schemaVersion: "bug-evidence-packet.v1",
      kind: "LATENCY_REGRESSION",
      category: "LATENCY_CPU",
      severity: "P1",
      title: "Slow checkout button click",
      fingerprint: "fp_1",
      stepSequence: 3,
      stepLabel: "Click Checkout",
      observedUrlPath: "/checkout",
      replayOffsetMs: 4250,
      performance: { inpMs: 420 },
      consoleLines: [],
      networkLines: ["POST /api/checkout 200 410ms"],
    },
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    ...overrides,
  };
}

test("bug-model helpers map state groups, categories, openRun args, and keyboard triage shortcuts", () => {
  assert.equal(bugStateGroupToTab(undefined), "triage");
  assert.equal(bugStateGroupToTab("ALL"), "all");
  assert.equal(bugStateGroupToTab("TRIAGE"), "triage");
  assert.equal(bugStateGroupToTab("OPEN"), "open");
  assert.equal(bugStateGroupToTab("FIXING"), "open");
  assert.equal(bugStateGroupToTab("DRAFT_PR"), "draft_pr");
  assert.equal(bugStateGroupToTab("RESOLVED"), "resolved");
  assert.equal(bugStateGroupToTab("IGNORED"), "resolved");

  assert.equal(bugTabToStateGroup("all"), "ALL");
  assert.equal(bugTabToStateGroup("triage"), "TRIAGE");
  assert.equal(bugTabToStateGroup("open"), "OPEN");
  assert.equal(bugTabToStateGroup("draft_pr"), "DRAFT_PR");
  assert.equal(bugTabToStateGroup("resolved"), "RESOLVED");

  assert.equal(normalizeCategoryFilter(undefined), "");
  assert.equal(normalizeCategoryFilter("ALL"), "");
  assert.equal(normalizeCategoryFilter("LATENCY_CPU"), "LATENCY_CPU");

  const withTest = makeBug({ testId: "tst_99", lastSeenRunId: "run_99" });
  assert.deepEqual(buildOpenRunArgs(withTest), ["run_99", 4250, "tst_99"]);
  const withoutTest = makeBug({ testId: undefined, lastSeenRunId: "run_99" });
  assert.deepEqual(buildOpenRunArgs(withoutTest), ["run_99", 4250, null]);
  assert.equal(buildOpenRunArgs(makeBug({ lastSeenRunId: null })), null);

  assert.equal(isEditableKeyboardTarget({ tagName: "INPUT" }), true);
  assert.equal(isEditableKeyboardTarget({ tagName: "textarea" }), true);
  assert.equal(isEditableKeyboardTarget({ tagName: "SELECT" }), true);
  assert.equal(isEditableKeyboardTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isEditableKeyboardTarget({ tagName: "DIV", getAttribute: (k: string) => (k === "contenteditable" ? "true" : null) }), true);
  assert.equal(isEditableKeyboardTarget({ tagName: "BUTTON", isContentEditable: false }), false);

  assert.equal(resolveBugTriageShortcut("a", "TRIAGE"), "accept");
  assert.equal(resolveBugTriageShortcut("A", "OPEN"), null);
  assert.equal(resolveBugTriageShortcut("r", "OPEN"), "resolve");
  assert.equal(resolveBugTriageShortcut("r", "RESOLVED"), "reopen");
  assert.equal(resolveBugTriageShortcut("i", "TRIAGE"), "ignore");
  assert.equal(resolveBugTriageShortcut("i", "IGNORED"), null);
  assert.equal(resolveBugTriageShortcut("s", "OPEN"), "snooze");
  assert.equal(resolveBugTriageShortcut("s", "IGNORED"), null);
  assert.equal(resolveBugTriageShortcut("x", "TRIAGE"), null);

  assert.deepEqual(
    buildBugFixPipelineStages(makeBug({ stateGroup: "TRIAGE" })).map((s) => s.status),
    ["done", "pending", "pending", "pending"],
  );
  assert.deepEqual(
    buildBugFixPipelineStages(makeBug({ stateGroup: "FIXING" })).map((s) => s.status),
    ["done", "active", "active", "pending"],
  );
  assert.deepEqual(
    buildBugFixPipelineStages(makeBug({ stateGroup: "DRAFT_PR", draftPrNumber: 88, draftPrUrl: "https://github.com/org/repo/pull/88" })).map((s) => s.status),
    ["done", "done", "done", "done"],
  );
});

test("Bugs UI stylesheets strictly enforce square corners (border-radius: 0)", () => {
  for (const file of ["ProjectBugsWorkbench.svelte", "BugDetailDrawer.svelte", "VerifiedFixPipelineRail.svelte"]) {
    const src = readFileSync(join(uiRoot, "src/bugs", file), "utf8");
    const radii = [...src.matchAll(/border-radius\s*:\s*([^;}\n]+)/g)].map((m) => m[1]!.trim());
    assert.ok(radii.length > 0, `Expected border-radius declarations in ${file}`);
    assert.ok(
      radii.every((r) => r === "0" || r === "0px"),
      `Expected only border-radius: 0 in ${file}, found: ${radii.join(", ")}`,
    );
  }
});

test("ProjectBugsWorkbench + BugDetailDrawer support initial props, callbacks, testId forwarding, and keyboard triage shortcuts in Chromium", async () => {
  const virtualId = "/@bugs-test-entry.ts";
  const server = await createServer({
    root: uiRoot,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    plugins: [
      {
        name: "bugs-ui-test-harness",
        resolveId(id) {
          if (id === virtualId) return virtualId;
          return null;
        },
        load(id) {
          if (id === virtualId) {
            return `
              import { mount } from "svelte";
              import ProjectBugsWorkbench from "/src/bugs/ProjectBugsWorkbench.svelte";
              (window as any).__mountBugsWorkbench = (target: Element, props: Record<string, unknown>) =>
                mount(ProjectBugsWorkbench, { target, props });
            `;
          }
          return null;
        },
        configureServer(srv) {
          srv.middlewares.use((req, res, next) => {
            if (req.url === "/__bugs_test__.html") {
              res.setHeader("Content-Type", "text/html");
              res.end(`<!doctype html>
<html>
  <body>
    <div id="app"></div>
    <div id="ce" contenteditable="true" tabindex="0">editable</div>
    <textarea id="ta"></textarea>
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
    const page = await browser.newPage();
    const stateChanges: Array<{ stateGroup: string; category: string }> = [];
    const selectedBugs: Array<string | null> = [];
    const triageCalls: Array<{ bugId: string; action: string }> = [];
    const openRunCalls: Array<{ runId: string; replayOffsetMs: number | null; testId: string | null }> = [];
    const listFilters: Array<{ category?: string; severity?: string }> = [];

    const initialBugs = [
      makeBug({ id: "bug_triage", projectKey: "QAW-1", stateGroup: "TRIAGE", category: "LATENCY_CPU", testId: "tst_lat_1", lastSeenRunId: "run_lat_1" }),
      makeBug({ id: "bug_open", projectKey: "QAW-2", stateGroup: "OPEN", category: "FUNCTIONAL", testId: "tst_fn_2", lastSeenRunId: "run_fn_2" }),
    ];

    await page.exposeFunction("__hostRecord", (kind: string, payload: unknown) => {
      if (kind === "state") stateChanges.push(payload as { stateGroup: string; category: string });
      if (kind === "select") selectedBugs.push(payload as string | null);
      if (kind === "triage") triageCalls.push(payload as { bugId: string; action: string });
      if (kind === "openRun") openRunCalls.push(payload as { runId: string; replayOffsetMs: number | null; testId: string | null });
      if (kind === "list") listFilters.push(payload as { category?: string; severity?: string });
    });

    await page.goto(`${baseUrl}/__bugs_test__.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => typeof (window as unknown as { __mountBugsWorkbench?: unknown }).__mountBugsWorkbench === "function");

    await page.evaluate((bugsData) => {
      const store = new Map<string, ProjectBug>(bugsData.map((b: ProjectBug) => [b.id, { ...b }]));
      const computeCounts = () => {
        const counts = { triage: 0, open: 0, fixing: 0, draftPr: 0, resolved: 0, ignored: 0 };
        for (const b of store.values()) {
          if (b.stateGroup === "TRIAGE") counts.triage++;
          else if (b.stateGroup === "OPEN") counts.open++;
          else if (b.stateGroup === "FIXING") counts.fixing++;
          else if (b.stateGroup === "DRAFT_PR") counts.draftPr++;
          else if (b.stateGroup === "RESOLVED") counts.resolved++;
          else if (b.stateGroup === "IGNORED") counts.ignored++;
        }
        return counts;
      };
      const hostRecord = (window as unknown as { __hostRecord: (kind: string, payload: unknown) => Promise<void> }).__hostRecord;
      const mountFn = (window as unknown as { __mountBugsWorkbench: (target: Element, props: Record<string, unknown>) => unknown }).__mountBugsWorkbench;
      mountFn(document.getElementById("app")!, {
        initialStateGroup: "ALL",
        initialCategory: "LATENCY_CPU",
        onStateChange: (stateGroup: string, category: string) => {
          void hostRecord("state", { stateGroup, category });
        },
        onSelectBug: (bugKeyOrId: string | null) => {
          void hostRecord("select", bugKeyOrId);
        },
        adapter: {
          async listBugs(filters: { category?: string; severity?: string } = {}) {
            await hostRecord("list", filters);
            const items = [...store.values()].filter((b) => (!filters.category || b.category === filters.category));
            return {
              items,
              counts: computeCounts(),
              settings: { continueOnAssertionFailure: false, autoFixP0P1PrRegressions: false },
            };
          },
          async getBug(id: string) {
            const bug = store.get(id);
            if (!bug) throw new Error(`Missing bug ${id}`);
            return {
              bug: { ...bug },
              occurrences: [
                {
                  id: "occ_1",
                  runId: "run_13900000000000000000000000139",
                  prNumber: 139,
                  createdAt: "2026-12-30T08:00:00.000Z",
                },
              ],
            };
          },
          async triageBug(id: string, input: { action: string }) {
            await hostRecord("triage", { bugId: id, action: input.action });
            const bug = store.get(id)!;
            const nextState =
              input.action === "accept" || input.action === "reopen"
                ? "OPEN"
                : input.action === "resolve"
                  ? "RESOLVED"
                  : input.action === "ignore" || input.action === "snooze"
                    ? "IGNORED"
                    : bug.stateGroup;
            const updated = { ...bug, stateGroup: nextState as ProjectBug["stateGroup"] };
            store.set(id, updated);
            return updated;
          },
          async dispatchFix(id: string) {
            const bug = store.get(id)!;
            return { bug, workflowId: "wf_1", status: "LOCAL_HANDOFF_READY" };
          },
          openRun(runId: string, replayOffsetMs?: number, testId?: string | null) {
            void hostRecord("openRun", { runId, replayOffsetMs: replayOffsetMs ?? null, testId: testId ?? null });
          },
        },
      });
    }, initialBugs);

    // 1. Initial state props applied: All tab selected, LATENCY_CPU filter applied
    await page.getByText("QAW-1").waitFor({ state: "visible" });
    assert.equal(await page.getByRole("tab", { name: /^All/ }).getAttribute("aria-selected"), "true");
    assert.equal(await page.getByLabel("Filter by category").inputValue(), "LATENCY_CPU");
    assert.equal(listFilters[0]?.category, "LATENCY_CPU");
    assert.equal(await page.getByText("QAW-2").count(), 0);

    // 2. Category + tab changes fire onStateChange
    await page.getByLabel("Filter by category").selectOption("");
    await page.getByText("QAW-2").waitFor({ state: "visible" });
    await page.getByRole("tab", { name: /^Triage/ }).click();
    assert.deepEqual(stateChanges, [
      { stateGroup: "ALL", category: "ALL" },
      { stateGroup: "TRIAGE", category: "ALL" },
    ]);

    // 3. Selecting a bug fires onSelectBug and opens drawer; Open Run forwards testId
    await page.getByText("QAW-1").click();
    await page.getByRole("complementary", { name: /Bug details for QAW-1/ }).waitFor({ state: "visible" });
    assert.deepEqual(selectedBugs, ["bug_triage"]);

    await page.getByRole("button", { name: /Open Run @/ }).click();
    assert.deepEqual(openRunCalls, [{ runId: "run_lat_1", replayOffsetMs: 4250, testId: "tst_lat_1" }]);

    // Verify square corners (border-radius: 0) including 4-stage Verified Fix visual pipeline
    assert.equal(await page.locator("[data-verified-fix-pipeline] .vf-node").count(), 4);
    const radii = await page.evaluate(() => {
      const els = [
        ...document.querySelectorAll(".bugs-tabs button, .bugs-filters select, .bug-drawer, .bug-btn, .bug-kbd, .bug-input, .vf-node, .vf-node__art"),
      ];
      return els.map((el) => getComputedStyle(el).borderRadius);
    });
    assert.ok(radii.length > 0);
    assert.ok(radii.every((r) => r === "0px"), `Expected all borderRadius === '0px', got: ${radii.join(", ")}`);

    // Verify 390x844 mobile viewport has zero horizontal overflow with 36-char run IDs and drawer open
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      mobileOverflow.scrollWidth <= mobileOverflow.innerWidth,
      `Expected mobile scrollWidth (${mobileOverflow.scrollWidth}) <= innerWidth (${mobileOverflow.innerWidth})`,
    );
    await page.setViewportSize({ width: 1280, height: 720 });

    // 4. Keyboard shortcuts are ignored inside input / textarea / select / contentEditable
    await page.locator(".bug-input").focus();
    await page.keyboard.press("a");
    await page.locator("#ta").focus();
    await page.keyboard.press("r");
    await page.getByLabel("Filter by category").focus();
    await page.keyboard.press("i");
    await page.locator("#ce").focus();
    await page.keyboard.press("s");
    await page.keyboard.press("Escape");
    assert.equal(triageCalls.length, 0, "Shortcuts must be ignored inside editable targets");
    assert.equal(await page.getByRole("complementary", { name: /Bug details for QAW-1/ }).isVisible(), true);

    // 5. Keyboard triage shortcuts on normal focus: a (Accept), r (Resolve), r (Reopen), s (Snooze), i (Ignore), Escape (Close)
    await page.locator("#ce").evaluate((el) => (el as HTMLElement).blur());
    await page.getByRole("complementary", { name: /Bug details for QAW-1/ }).click();

    await page.keyboard.press("a");
    await page.getByText("Updated bug state.").first().waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelector(".bug-state")?.textContent === "OPEN");

    await page.keyboard.press("r");
    await page.waitForFunction(() => document.querySelector(".bug-state")?.textContent === "RESOLVED");

    await page.keyboard.press("r");
    await page.waitForFunction(() => document.querySelector(".bug-state")?.textContent === "OPEN");

    await page.keyboard.press("s");
    await page.waitForFunction(() => document.querySelector(".bug-state")?.textContent === "IGNORED");

    // Reopen via All/Resolved tab to verify 'i' (Ignore) on a non-ignored bug
    await page.getByRole("tab", { name: /^All/ }).click();
    await page.getByText("QAW-2").click();
    await page.waitForFunction(() => document.querySelector(".bug-drawer")?.getAttribute("aria-label") === "Bug details for QAW-2");
    await page.keyboard.press("i");
    await page.waitForFunction(() => document.querySelector(".bug-state")?.textContent === "IGNORED");

    assert.deepEqual(triageCalls, [
      { bugId: "bug_triage", action: "accept" },
      { bugId: "bug_triage", action: "resolve" },
      { bugId: "bug_triage", action: "reopen" },
      { bugId: "bug_triage", action: "snooze" },
      { bugId: "bug_open", action: "ignore" },
    ]);

    // Escape closes drawer and calls onSelectBug(null)
    await page.keyboard.press("Escape");
    await page.getByRole("complementary", { name: /Bug details/ }).waitFor({ state: "detached" });
    assert.equal(selectedBugs.at(-1), null);
  } finally {
    await browser.close();
    await server.close();
  }
});

test("ProjectBugsWorkbench paginates large lists in chunks of 50, resets on tab/filter changes, and renders <= 50 rows identically with no extra controls", async () => {
  const virtualId = "/@bugs-pagination-test-entry.ts";
  const server = await createServer({
    root: uiRoot,
    logLevel: "silent",
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    plugins: [
      {
        name: "bugs-pagination-test-harness",
        resolveId(id) {
          if (id === virtualId) return virtualId;
          return null;
        },
        load(id) {
          if (id === virtualId) {
            return `
              import { mount, unmount } from "svelte";
              import ProjectBugsWorkbench from "/src/bugs/ProjectBugsWorkbench.svelte";
              (window as any).__mountBugsWorkbench = (target: Element, props: Record<string, unknown>) =>
                mount(ProjectBugsWorkbench, { target, props });
              (window as any).__unmountBugsWorkbench = (comp: Record<string, unknown>) =>
                unmount(comp);
            `;
          }
          return null;
        },
        configureServer(srv) {
          srv.middlewares.use((req, res, next) => {
            if (req.url === "/__bugs_pagination_test__.html") {
              res.setHeader("Content-Type", "text/html");
              res.end(`<!doctype html>
<html>
  <body>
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
    const page = await browser.newPage();
    await page.goto(`${baseUrl}/__bugs_pagination_test__.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => typeof (window as unknown as { __mountBugsWorkbench?: unknown }).__mountBugsWorkbench === "function");

    const buildBugs = (count: number): ProjectBug[] =>
      Array.from({ length: count }, (_, i) =>
        makeBug({
          id: `bug_${i + 1}`,
          projectKey: `QAW-${i + 1}`,
          title: `Bug item #${i + 1}`,
          stateGroup: i < Math.floor(count * 0.7) ? "TRIAGE" : "OPEN",
          category: i === count - 1 ? "MEMORY" : i % 2 === 0 ? "LATENCY_CPU" : "FUNCTIONAL",
          severity: i === count - 1 ? "P0" : "P1",
        }),
      );

    // 1. Small list (50 bugs): zero pagination controls rendered
    const smallBugs = buildBugs(50);
    await page.evaluate((bugsData) => {
      const mountFn = (window as unknown as { __mountBugsWorkbench: (t: Element, p: Record<string, unknown>) => unknown }).__mountBugsWorkbench;
      const counts = {
        triage: bugsData.filter((b: ProjectBug) => b.stateGroup === "TRIAGE").length,
        open: bugsData.filter((b: ProjectBug) => b.stateGroup === "OPEN").length,
        fixing: 0,
        draftPr: 0,
        resolved: 0,
        ignored: 0,
      };
      (window as unknown as { __smallComp?: unknown }).__smallComp = mountFn(document.getElementById("app")!, {
        initialStateGroup: "ALL",
        adapter: {
          async listBugs() {
            return { items: bugsData, counts };
          },
          async getBug(id: string) {
            return { bug: bugsData.find((b: ProjectBug) => b.id === id)!, occurrences: [] };
          },
          async triageBug(id: string) {
            return bugsData.find((b: ProjectBug) => b.id === id)!;
          },
          async dispatchFix(id: string) {
            return { bug: bugsData.find((b: ProjectBug) => b.id === id)!, workflowId: "wf_1", status: "LOCAL_HANDOFF_READY" };
          },
        },
      });
    }, smallBugs);

    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 50);
    assert.equal(await page.locator(".bugs-pagination").count(), 0);

    await page.evaluate(() => {
      const unmountFn = (window as unknown as { __unmountBugsWorkbench: (c: unknown) => void }).__unmountBugsWorkbench;
      unmountFn((window as unknown as { __smallComp: unknown }).__smallComp);
    });

    // 2. Large list (130 bugs): renders 50 initially, expands by +50, resets on tab/filter change, filters across all 130
    const largeBugs = buildBugs(130);
    await page.evaluate((bugsData) => {
      const mountFn = (window as unknown as { __mountBugsWorkbench: (t: Element, p: Record<string, unknown>) => unknown }).__mountBugsWorkbench;
      const computeCounts = (items: ProjectBug[]) => ({
        triage: items.filter((b) => b.stateGroup === "TRIAGE").length,
        open: items.filter((b) => b.stateGroup === "OPEN").length,
        fixing: 0,
        draftPr: 0,
        resolved: 0,
        ignored: 0,
      });
      mountFn(document.getElementById("app")!, {
        initialStateGroup: "ALL",
        adapter: {
          async listBugs(filters: { category?: string; severity?: string } = {}) {
            const filtered = bugsData.filter(
              (b: ProjectBug) =>
                (!filters.category || b.category === filters.category) &&
                (!filters.severity || b.severity === filters.severity),
            );
            return { items: filtered, counts: computeCounts(filtered) };
          },
          async getBug(id: string) {
            return { bug: bugsData.find((b: ProjectBug) => b.id === id)!, occurrences: [] };
          },
          async triageBug(id: string) {
            return bugsData.find((b: ProjectBug) => b.id === id)!;
          },
          async dispatchFix(id: string) {
            return { bug: bugsData.find((b: ProjectBug) => b.id === id)!, workflowId: "wf_1", status: "LOCAL_HANDOFF_READY" };
          },
        },
      });
    }, largeBugs);

    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 50);
    assert.equal(await page.getByRole("tab", { name: "All (130)" }).count(), 1);
    assert.equal(await page.locator(".bugs-pagination__meta").textContent(), "Showing 50 of 130 bugs");

    // Verify square corners on pagination controls
    const paginationRadii = await page.evaluate(() =>
      [...document.querySelectorAll(".bugs-pagination, .bugs-pagination__btn")].map((el) => getComputedStyle(el).borderRadius),
    );
    assert.deepEqual(paginationRadii, ["0px", "0px"]);

    // Click Show 50 more -> 100 rows; click Show 30 more -> 130 rows and pagination hides
    await page.getByRole("button", { name: "Show 50 more (80 remaining)" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 100);
    await page.getByRole("button", { name: "Show 30 more (30 remaining)" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 130);
    assert.equal(await page.locator(".bugs-pagination").count(), 0);

    // Tab switch resets back to 50 rows (Triage has 91 bugs)
    await page.getByRole("tab", { name: /^Triage \(91\)/ }).click();
    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 50);
    assert.equal(await page.getByRole("button", { name: "Show 41 more (41 remaining)" }).count(), 1);

    // Expand Triage to 91, then switch back to All -> resets to 50
    await page.getByRole("button", { name: "Show 41 more (41 remaining)" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 91);
    await page.getByRole("tab", { name: /^All \(130\)/ }).click();
    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 50);

    // Filtering searches across ALL 130 bugs (including bug #130 which is MEMORY / P0 beyond initial 50)
    await page.getByLabel("Filter by category").selectOption("MEMORY");
    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 1);
    assert.equal(await page.getByText("QAW-130").count(), 1);
    assert.equal(await page.locator(".bugs-pagination").count(), 0);

    // Clear category filter -> resets to 50 rows, and severity filter resets + finds bug #130
    await page.getByLabel("Filter by category").selectOption("");
    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 50);
    await page.getByLabel("Filter by severity").selectOption("P0");
    await page.waitForFunction(() => document.querySelectorAll(".bug-row").length === 1);
    assert.equal(await page.getByText("QAW-130").count(), 1);

    // Detail drawer opens accurately for bug #130
    await page.getByText("QAW-130").click();
    await page.getByRole("complementary", { name: /Bug details for QAW-130/ }).waitFor({ state: "visible" });
  } finally {
    await browser.close();
    await server.close();
  }
});
