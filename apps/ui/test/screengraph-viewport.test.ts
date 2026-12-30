// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { chromium, type Page } from "playwright";
import { build } from "vite";
import type { RunScreengraph } from "../src/run-page/run/model.ts";
import {
  DESKTOP_LAYOUT_DIMS,
  cullGraph,
  edgeCurves,
  edgeId,
  layoutClusteredStage,
  layoutConstellationStage,
  layoutRunGraph,
  sameRect,
  visibleRect,
  type Rect,
} from "../src/run-page/run/screengraph-layout.ts";

const uiRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function random(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** A tree of `count` screens (three children each) plus extra moves, some of them first visits and some self-moves. */
function graphOf(count: number, extra: number, seed = 1): RunScreengraph {
  const next = random(seed);
  const at = (max: number) => Math.floor(next() * max);
  const screens: RunScreengraph["screens"][number][] = Array.from({ length: count }, (_, i) => ({
    id: `s${i + 1}`,
    name: `Screen ${i + 1}`,
    basis: "testids",
    setupOnly: false,
    stays: 0,
    anchors: [`anchor-${i}`],
    example: { shot: `shot_${i + 1}`, position: i + 1 },
    visits: [{ index: i, position: i + 1, planStep: i + 1, title: `Open screen ${i + 1}`, shot: `shot_${i + 1}` }],
  }));
  const moves: RunScreengraph["moves"][number][] = [];
  const add = (from: number, to: number, firstVisit: boolean) => moves.push({
    key: `${from}->${to}:${moves.length}`,
    from: `s${from + 1}`,
    to: `s${to + 1}`,
    label: `Go ${moves.length}`,
    move: "act",
    firstVisit,
    taken: [{ index: moves.length, position: to + 1, planStep: to + 1, shot: `shot_${to + 1}`, untracked: 0 }],
  });
  for (let i = 1; i < count; i++) add(Math.floor((i - 1) / 3), i, true);
  for (let i = 0; i < extra; i++) add(at(count), at(count), next() < 0.3);
  return {
    runId: "run_sg_view",
    scope: { app: "storefront.example.test" },
    coverage: { captures: count, tracked: count, missing: [], stopped: null },
    start: { to: "s1", positions: [1], label: "Open storefront" },
    end: { from: `s${count}`, failed: false, position: count, title: "Done", shot: null },
    screens,
    moves,
  };
}

test("layoutRunGraph keeps the columns, rows and tree edges of a walk that scans every move per screen", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const next = random(seed);
    const made = graphOf(1 + Math.floor(next() * 40), Math.floor(next() * 80), seed);
    // Shuffled, cut and dangling moves: order decides rows, and unreached screens go to the last column.
    const moves = [...made.moves].sort(() => next() - 0.5).filter(() => next() > 0.15);
    if (moves[0]) moves.push({ ...moves[0], to: "gone" }, { ...moves[0], from: "gone" });
    const graph = { ...made, moves };

    const known = new Set(graph.screens.map((screen) => screen.id));
    const depth = new Map([["s1", 0]]);
    const tree = new Set<string>();
    const queue = ["s1"];
    for (const from of queue) {
      for (const move of graph.moves) {
        if (move.from !== from || !move.firstVisit || !known.has(move.to) || depth.has(move.to)) continue;
        depth.set(move.to, depth.get(from)! + 1);
        tree.add(edgeId(from, move.to));
        queue.push(move.to);
      }
    }
    const last = Math.max(...depth.values()) + 2;
    const rows = new Map<number, number>();
    const expected = graph.screens.map(({ id }) => {
      const column = depth.has(id) ? depth.get(id)! + 1 : last;
      const row = rows.get(column) ?? 0;
      rows.set(column, row + 1);
      return { id, column, row };
    });

    const layout = layoutRunGraph(graph);
    assert.deepEqual(layout.nodes.map(({ id, column, row }) => ({ id, column, row })), expected);
    assert.deepEqual(new Set(layout.edges.filter((edge) => edge.tree).map((edge) => edgeId(edge.from, edge.to))), tree);
  }
});

test("cullGraph keeps everything the view shows, the pinned screens with their moves, and nothing at all without a size", () => {
  const layout = layoutRunGraph(graphOf(400, 500), DESKTOP_LAYOUT_DIMS);
  const curves = edgeCurves(layout);
  const cell = { width: layout.nodeWidth!, height: layout.nodeHeight! };
  const next = random(7);
  for (let round = 0; round < 40; round++) {
    const view = {
      box: { x: 0, y: 0 }, scale: 0.2 + next() * 1.4, width: 300 + next() * 1200, height: 200 + next() * 800,
      x: -next() * layout.width, y: -next() * layout.height,
    };
    const rect = visibleRect(view, cell)!;
    const seen: Rect = { left: -view.x / view.scale, top: -view.y / view.scale, right: (view.width - view.x) / view.scale, bottom: (view.height - view.y) / view.scale };
    const inside = (x: number, y: number) => x >= seen.left && x <= seen.right && y >= seen.top && y <= seen.bottom;
    const drawn = cullGraph(layout, curves, rect, {});
    const nodes = new Set(drawn.nodes), edges = new Set(drawn.edges), labels = new Set(drawn.labels);
    for (const node of layout.nodes) {
      if (node.x <= seen.right && node.x + cell.width >= seen.left && node.y <= seen.bottom && node.y + cell.height >= seen.top) assert.ok(nodes.has(node), `${node.id} is on screen`);
    }
    layout.edges.forEach((edge, index) => {
      const [x0, y0, x1, y1, x2, y2, x3, y3] = curves[index] as [number, number, number, number, number, number, number, number];
      for (let i = 0; i <= 200; i++) {
        const t = i / 200, u = 1 - t;
        const x = u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3;
        const y = u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3;
        if (inside(x, y)) { assert.ok(edges.has(edge), `${edge.from}->${edge.to} crosses the screen`); break; }
      }
      if (inside(edge.label.x, edge.label.y)) assert.ok(labels.has(edge), `the ${edge.from}->${edge.to} label is on screen`);
    });
  }

  const pinned = cullGraph(layout, curves, null, { screens: new Set(["s5"]), move: "s1->s2" });
  assert.deepEqual(pinned.nodes.map((node) => node.id), ["s5"]);
  assert.deepEqual(pinned.edges, layout.edges.filter((edge) => edge.from === "s5" || edge.to === "s5" || edgeId(edge.from, edge.to) === "s1->s2"));
  assert.deepEqual(cullGraph(layout, curves, null, {}), { nodes: [], edges: [], labels: [] });
  assert.equal(visibleRect({ box: { x: 0, y: 0 }, scale: 1, x: 0, y: 0, width: 0, height: 500 }, cell), null);
});

test("visibleRect holds still inside a cell and changes when the view crosses one", () => {
  const view = { box: { x: 0, y: 0 }, scale: 1, x: -110, y: -110, width: 500, height: 500 };
  const cell = { width: 200, height: 200 };
  assert.ok(sameRect(visibleRect(view, cell), visibleRect({ ...view, x: -180, y: -190 }, cell)));
  assert.ok(!sameRect(visibleRect(view, cell), visibleRect({ ...view, x: -210 }, cell)));
});

const MIME: Record<string, string> = { ".js": "application/javascript", ".css": "text/css" };

async function serveScreengraph() {
  const dir = mkdtempSync(join(tmpdir(), "qa-army-sg-view-"));
  const entry = join(uiRoot, "__screengraph_viewport_test_entry.ts");
  await build({
    root: uiRoot,
    configFile: false,
    logLevel: "silent",
    base: "/",
    plugins: [
      {
        name: "screengraph-viewport-test-entry",
        resolveId: (id) => (id === entry ? id : null),
        load: (id) => (id !== entry ? null : `
          import { mount } from "svelte";
          import "./src/app.css";
          import RunScreengraph from "./src/run-page/run/RunScreengraph.svelte";
          window.__mount = (target, props) => mount(RunScreengraph, { target, props });
        `),
      },
      svelte(),
    ],
    build: { target: "es2022", outDir: dir, emptyOutDir: true, rollupOptions: { input: { view: entry } } },
  });
  const assets = readdirSync(join(dir, "assets"));
  const html = `<!doctype html><html><head><meta charset="utf-8">${assets.filter((f) => f.endsWith(".css")).map((f) => `<link rel="stylesheet" href="/assets/${f}">`).join("")}</head><body><div id="app" style="display:flex;flex-direction:column;height:420px"></div><script type="module" src="/assets/${assets.find((f) => f.startsWith("view-") && f.endsWith(".js"))}"></script></body></html>`;
  const server = createServer((req, res) => {
    const name = (req.url ?? "/").replace("/assets/", "");
    if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(html);
    if (!assets.includes(name)) return res.writeHead(404).end();
    return res.writeHead(200, { "content-type": MIME[extname(name)] ?? "application/octet-stream" }).end(readFileSync(join(dir, "assets", name)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("a large screengraph mounts and loads only what its viewport shows; a small one mounts everything", async () => {
  const site = await serveScreengraph();
  const browser = await chromium.launch({ headless: true });
  try {
    const open = async (graph: RunScreengraph, failShots = false): Promise<Page> => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
      await page.goto(site.url);
      await page.waitForFunction(() => "__mount" in window);
      await page.evaluate(({ graph, failShots }) => {
        const w = window as unknown as { __mount: (target: Element, props: object) => { open: () => Promise<void> }; __asked: string[]; __view: { open: () => Promise<void> } };
        w.__asked = [];
        w.__view = w.__mount(document.getElementById("app")!, {
          runs: {
            loadScreenshots: async (_run: string, ids: string[]) => {
              w.__asked.push(...ids);
              if (failShots) throw new Error("unavailable");
              return [];
            },
          },
          runId: graph.runId, events: [], terminal: true, selectedStepId: null, onSelect: () => {}, graph, appMap: null, onRetry: () => {},
        });
      }, { graph, failShots });
      await page.locator(".sg-compact .sg-node").first().waitFor();
      return page;
    };
    const openStage = async (page: Page) => {
      await page.evaluate(() => (window as unknown as { __view: { open: () => Promise<void> } }).__view.open());
      await page.locator("dialog.sg-stage .sg-node").nth(1).waitFor();
      await settle(page);
    };
    const settle = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 20)))));
    const read = (page: Page) => page.evaluate(() => ({
      stage: [...document.querySelectorAll("dialog .sg-node__button")].map((el) => el.id.replace("sg-stage-", "")),
      compact: [...document.querySelectorAll(".sg-compact .sg-node__button")].map((el) => el.id.replace("sg-compact-", "")),
      edges: document.querySelectorAll("dialog path.sg-edge").length,
      labels: document.querySelectorAll("dialog .sg-edge-label").length,
      asked: [...(window as unknown as { __asked: string[] }).__asked],
    }));
    const pan = async (page: Page, dx: number, dy: number) => {
      await page.evaluate(([dx, dy]) => {
        const canvas = document.querySelector(".sg-stage__canvas")!;
        const fire = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
        fire("pointerdown", 0, 0);
        fire("pointermove", dx!, dy!);
        fire("pointerup", dx!, dy!);
      }, [dx, dy]);
      await settle(page);
    };
    const shots = (ids: readonly string[]) => new Set(ids.map((id) => id.replace("s", "shot_")));

    // Small: everything is mounted and asked for, as without culling.
    {
      const graph = graphOf(10, 6);
      const page = await open(graph);
      await openStage(page);
      const layout = layoutRunGraph(graph, DESKTOP_LAYOUT_DIMS);
      const got = await read(page);
      assert.deepEqual(got.stage, graph.screens.map((screen) => screen.id));
      assert.deepEqual(got.compact, graph.screens.map((screen) => screen.id));
      assert.equal(got.edges, layout.edges.length);
      assert.equal(new Set(got.asked).size, 10);
      await page.close();
    }

    // Large: a slice is mounted, and only its screenshots are asked for, each once.
    {
      const graph = graphOf(400, 400);
      const page = await open(graph);
      await openStage(page);
      const first = await read(page);
      assert.ok(first.stage.length > 5 && first.stage.length < 200, `mounted ${first.stage.length} of 400`);
      assert.deepEqual(new Set(first.asked), shots([...first.stage, ...first.compact]));

      // Panning brings new screens in, asks for theirs only, and keeps the selected one mounted.
      await pan(page, 0, -4000);
      const panned = await read(page);
      const entered = panned.stage.filter((id) => !first.stage.includes(id));
      assert.ok(entered.length > 0, "panning mounts the screens that came into view");
      assert.ok(first.stage.some((id) => !panned.stage.includes(id)), "and drops the ones that left");
      assert.ok(panned.stage.includes("s1"), "the selected screen stays mounted");
      assert.equal(new Set(panned.asked).size, panned.asked.length, "no screenshot is asked for twice");
      for (const shot of shots(entered)) assert.ok(panned.asked.includes(shot), `${shot} is asked for on demand`);

      // The keyboard still reaches a screen far outside the viewport, and scrolls to it.
      await page.locator("#sg-stage-s1").focus();
      await page.keyboard.press("End");
      await settle(page);
      assert.equal(await page.evaluate(() => document.activeElement?.id), "sg-stage-s400");
      await page.keyboard.press("Home");
      await settle(page);
      assert.equal(await page.evaluate(() => document.activeElement?.id), "sg-stage-s1");

      // Node Studio opens on the selected screen, and the graph comes back.
      await page.getByRole("button", { name: "Node Studio ✦" }).click();
      await page.locator('[data-testid="sg-node-studio"]').waitFor({ state: "visible" });
      await page.locator(".sg-stage-tabs").getByRole("button", { name: "Graph" }).click();
      await page.locator("#sg-stage-s1").waitFor({ state: "attached" });
      await page.close();
    }

    // Screenshots that fail to load aren't asked for again on every frame of a drag.
    {
      const page = await open(graphOf(400, 400), true);
      await openStage(page);
      const before = (await read(page)).asked.length;
      await page.evaluate(async () => {
        const node = document.querySelector<HTMLElement>("#sg-stage-s2")!;
        node.setPointerCapture = () => {};
        const canvas = document.querySelector(".sg-stage__canvas")!;
        const fire = (el: Element, type: string, x: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 0 }));
        fire(node, "pointerdown", 0);
        for (let x = 10; x <= 200; x += 10) {
          fire(canvas, "pointermove", x);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        fire(canvas, "pointerup", 200);
      });
      await settle(page);
      assert.equal((await read(page)).asked.length, before);
      await page.close();
    }

    // Multi-area standalone studio: full-bleed constellation, zero card/orb overlap on 11-screen storefront, and clean mobile 390x844 framing.
    {
      const multiAreaGraph: RunScreengraph = {
        runId: "run_sg_standalone",
        scope: { app: "northwind.example.test" },
        coverage: { captures: 11, tracked: 11, missing: [], stopped: null },
        start: { to: "scr_home", positions: [1], label: "Open home" },
        end: { from: "scr_checkout", failed: false, position: 11, title: "Checkout", shot: "shot_4" },
        screens: [
          { id: "scr_home", name: "Home (/)", basis: "testids", setupOnly: false, stays: 0, anchors: ["home"], example: { shot: "shot_0", position: 1 }, visits: [{ index: 0, position: 1, planStep: 1, title: "Open home", shot: "shot_0" }] },
          { id: "scr_shop", name: "Products (/products)", basis: "testids", setupOnly: false, stays: 0, anchors: ["catalog"], example: { shot: "shot_1", position: 2 }, visits: [{ index: 1, position: 2, planStep: 2, title: "Open shop", shot: "shot_1" }] },
          { id: "scr_search", name: "Search (/search)", basis: "testids", setupOnly: false, stays: 0, anchors: ["search"], example: { shot: "shot_1b", position: 3 }, visits: [{ index: 2, position: 3, planStep: 3, title: "Search", shot: "shot_1b" }] },
          { id: "scr_cart", name: "Cart (/cart)", basis: "testids", setupOnly: false, stays: 0, anchors: ["cart"], example: { shot: "shot_2", position: 4 }, visits: [{ index: 3, position: 4, planStep: 4, title: "Open cart", shot: "shot_2" }] },
          { id: "scr_checkout", name: "Checkout (/checkout)", basis: "testids", setupOnly: false, stays: 0, anchors: ["checkout"], example: { shot: "shot_4", position: 5 }, visits: [{ index: 4, position: 5, planStep: 5, title: "Checkout", shot: "shot_4" }] },
          { id: "scr_orders", name: "Orders (/orders)", basis: "testids", setupOnly: false, stays: 0, anchors: ["orders"], example: { shot: "shot_5", position: 6 }, visits: [{ index: 5, position: 6, planStep: 6, title: "Orders", shot: "shot_5" }] },
          { id: "scr_address", name: "Save delivery address (/save-delivery-address)", basis: "testids", setupOnly: false, stays: 0, anchors: ["address"], example: { shot: "shot_6", position: 7 }, visits: [{ index: 6, position: 7, planStep: 7, title: "Address", shot: "shot_6" }] },
          { id: "scr_login", name: "Sign in (/login)", basis: "testids", setupOnly: false, stays: 0, anchors: ["login"], example: { shot: "shot_3", position: 8 }, visits: [{ index: 7, position: 8, planStep: 8, title: "Sign in", shot: "shot_3" }] },
          { id: "scr_account", name: "Account (/account)", basis: "testids", setupOnly: false, stays: 0, anchors: ["account"], example: { shot: "shot_7", position: 9 }, visits: [{ index: 8, position: 9, planStep: 9, title: "Account", shot: "shot_7" }] },
          { id: "scr_reset", name: "Reset a password (/reset-a-password)", basis: "testids", setupOnly: false, stays: 0, anchors: ["reset"], example: { shot: "shot_8", position: 10 }, visits: [{ index: 9, position: 10, planStep: 10, title: "Reset", shot: "shot_8" }] },
          { id: "scr_signout", name: "Sign out (/sign-out)", basis: "testids", setupOnly: false, stays: 0, anchors: ["signout"], example: { shot: "shot_9", position: 11 }, visits: [{ index: 10, position: 11, planStep: 11, title: "Sign out", shot: "shot_9" }] },
        ],
        moves: [
          { key: "m0", from: "scr_home", to: "scr_shop", label: "Browse catalog", move: "act", firstVisit: true, taken: [{ index: 0, position: 2, planStep: 2, shot: "shot_1", untracked: 0 }] },
          { key: "m0s", from: "scr_shop", to: "scr_search", label: "Search", move: "act", firstVisit: true, taken: [{ index: 1, position: 3, planStep: 3, shot: "shot_1b", untracked: 0 }] },
          { key: "m1", from: "scr_shop", to: "scr_cart", label: "Add to cart", move: "act", firstVisit: true, taken: [{ index: 2, position: 4, planStep: 4, shot: "shot_2", untracked: 0 }] },
          { key: "m2", from: "scr_cart", to: "scr_checkout", label: "Checkout", move: "act", firstVisit: true, taken: [{ index: 3, position: 5, planStep: 5, shot: "shot_4", untracked: 0 }] },
          { key: "m3", from: "scr_checkout", to: "scr_orders", label: "Place order", move: "act", firstVisit: true, taken: [{ index: 4, position: 6, planStep: 6, shot: "shot_5", untracked: 0 }] },
          { key: "m4", from: "scr_checkout", to: "scr_address", label: "Save address", move: "act", firstVisit: true, taken: [{ index: 5, position: 7, planStep: 7, shot: "shot_6", untracked: 0 }] },
          { key: "m5", from: "scr_home", to: "scr_login", label: "Sign in", move: "login", firstVisit: true, taken: [{ index: 6, position: 8, planStep: 8, shot: "shot_3", untracked: 0 }] },
          { key: "m6", from: "scr_login", to: "scr_account", label: "Account", move: "act", firstVisit: true, taken: [{ index: 7, position: 9, planStep: 9, shot: "shot_7", untracked: 0 }] },
          { key: "m7", from: "scr_login", to: "scr_reset", label: "Reset", move: "act", firstVisit: true, taken: [{ index: 8, position: 10, planStep: 10, shot: "shot_8", untracked: 0 }] },
          { key: "m8", from: "scr_account", to: "scr_signout", label: "Sign out", move: "act", firstVisit: true, taken: [{ index: 9, position: 11, planStep: 11, shot: "shot_9", untracked: 0 }] },
        ],
      };
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      await page.goto(site.url);
      await page.waitForFunction(() => "__mount" in window);
      await page.evaluate((graph) => {
        const w = window as unknown as { __mount: (target: Element, props: object) => unknown };
        const app = document.getElementById("app")!;
        (app as HTMLElement).style.width = "1080px";
        (app as HTMLElement).style.height = "820px";
        w.__mount(app, {
          runs: { loadScreenshots: async () => [] },
          runId: graph.runId,
          events: [],
          terminal: true,
          selectedStepId: null,
          onSelect: () => {},
          graph,
          appMap: null,
          onRetry: () => {},
          standalone: true,
          standaloneTitle: "Northwind Shop / ScreenGraph",
        });
      }, multiAreaGraph);

      await page.locator('[data-testid="sg-standalone-studio"]').waitFor({ state: "visible" });
      assert.equal(await page.locator("dialog.sg-stage").count(), 0, "standalone renders inline without dialog");

      // 100% full-bleed open constellation canvas: zero permanent sidebars, zero default Copilot/timeline clutter.
      assert.equal(await page.locator('[data-testid="sg-nav-rail"]').count(), 0, "no permanent left navigator sidebar");
      assert.equal(await page.locator(".sg-aside").count(), 0, "no permanent right inspector wall");
      assert.equal(await page.locator(".sg-copilot").count(), 0, "Copilot drawer hidden by default");
      assert.equal(await page.locator(".sg-replay-bar").count(), 0, "Replay scrubber hidden by default");

      const canvasCoverage = await page.evaluate(() => {
        const stageRect = document.querySelector('[data-testid="sg-standalone-studio"]')!.getBoundingClientRect();
        const canvasRect = document.querySelector(".sg-stage__canvas")!.getBoundingClientRect();
        return (canvasRect.width * canvasRect.height) / Math.max(1, stageRect.width * stageRect.height);
      });
      assert.ok(canvasCoverage >= 0.92, `full-bleed canvas fills ${Math.round(canvasCoverage * 100)}% of viewport`);

      // Ambient triangulation mesh + App Hub + 4 Feature Constellation Hubs + 11 wf-kg-screen miniature wireframes + pulses.
      assert.equal(await page.locator(".sg-mesh-lines").count(), 1, "renders ambient triangulation background mesh");
      assert.ok((await page.locator(".sg-mesh-dots circle").count()) >= 20, "renders subtle background mesh vertices");
      assert.equal(await page.locator('[data-testid="sg-app-hub"]').count(), 1, "renders central App Root Hub");
      assert.equal(await page.locator('[data-testid="sg-feature-hub"]').count(), 4, "renders 4 radial Feature Constellation Hubs");
      assert.equal(await page.locator(".sg-kg-screen").count(), 11, "renders 11 wf-kg-screen miniature screen nodes");
      assert.ok((await page.locator(".sg-kg-pulses path").count()) >= 2, "renders animated wf-kg-pulses along active focal path");

      // Pairwise non-overlap check: zero screen cards/captions overlap each other, and zero Knowledge Orb tags overlap any screen card/caption/hub.
      const desktopGeometry = await page.evaluate(() => {
        const unionBox = (el: Element) => {
          const r = el.getBoundingClientRect();
          const cap = el.querySelector(".sg-kg-caption, .sg-hub__label")?.getBoundingClientRect();
          if (!cap) return r;
          const left = Math.min(r.left, cap.left);
          const top = Math.min(r.top, cap.top);
          const right = Math.max(r.right, cap.right);
          const bottom = Math.max(r.bottom, cap.bottom);
          return { left, top, right, bottom };
        };
        const hits = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) =>
          a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;

        const screens = [...document.querySelectorAll(".sg-kg-screen")].map(unionBox);
        const hubs = [...document.querySelectorAll(".sg-hub")].map(unionBox);
        const orbTags = [
          ...document.querySelectorAll(".sg-kg-orb"),
          ...document.querySelectorAll(".sg-kg-tag-rect"),
        ].map((el) => el.getBoundingClientRect());

        let screenOverlaps = 0;
        for (let i = 0; i < screens.length; i += 1) {
          for (let j = i + 1; j < screens.length; j += 1) {
            if (hits(screens[i]!, screens[j]!)) screenOverlaps += 1;
          }
        }
        let orbOverlaps = 0;
        for (const ob of orbTags) {
          for (const sc of [...screens, ...hubs]) {
            if (hits(ob, sc)) orbOverlaps += 1;
          }
        }
        return { screenOverlaps, orbOverlaps };
      });
      assert.equal(desktopGeometry.screenOverlaps, 0, "zero overlapping wf-kg-screen cards or captions");
      assert.equal(desktopGeometry.orbOverlaps, 0, "zero Knowledge Orb or tag overlaps against screen cards or hubs");

      // Top-left focused breadcrumb + top-right Floating Focus Card (FEATURE) with action-first CTA and zero Upgrade button.
      const pathText = await page.locator('[data-testid="sg-constellation-path"]').textContent();
      assert.ok(pathText?.includes("Northwind Shop") && pathText?.includes("Cart & Checkout"), `focused breadcrumb: ${pathText}`);

      const focusCard = page.locator('[data-testid="sg-focus-card"]');
      await focusCard.waitFor({ state: "visible" });
      assert.equal(await focusCard.getAttribute("data-focus-kind"), "feature");
      const cardText = (await focusCard.textContent()) ?? "";
      assert.ok(cardText.includes("FEATURE") && cardText.includes("Actions on map") && cardText.includes("Pages") && cardText.includes("Tested"));
      assert.ok(cardText.includes("Write tests for"), "primary CTA is action-first Write tests");
      assert.equal(await page.getByRole("button", { name: /upgrade/i }).count(), 0, "zero Upgrade buttons anywhere");

      // Landing-page `□ Screens` · `● Knowledge` toggle shows and hides connected Knowledge orbs.
      assert.equal(await page.locator('[data-testid="sg-kg-knowledge"]').count(), 1, "Knowledge orbs visible when ● Knowledge is active");
      await page.locator('[data-testid="sg-kg-legend"]').getByRole("button", { name: "Knowledge" }).click();
      await settle(page);
      assert.equal(await page.locator('[data-testid="sg-kg-knowledge"]').count(), 0, "Knowledge orbs hide cleanly when toggled off");
      await page.locator('[data-testid="sg-kg-legend"]').getByRole("button", { name: "Knowledge" }).click();
      await settle(page);
      assert.equal(await page.locator('[data-testid="sg-kg-knowledge"]').count(), 1);

      // Mobile 390×844 framing: active feature screens fit inside canvas width, and [+][-][Fit] clears both breadcrumb and bottom card.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        const app = document.getElementById("app")!;
        (app as HTMLElement).style.width = "366px";
        (app as HTMLElement).style.height = "736px";
      });
      await settle(page);
      const mobileGeometry = await page.evaluate(() => {
        const canvas = document.querySelector(".sg-stage__canvas")!.getBoundingClientRect();
        const litScreens = [...document.querySelectorAll(".sg-kg-screen.is-lit .sg-kg-screen__frame")].map((el) => el.getBoundingClientRect());
        const clipped = litScreens.filter((r) => r.left < canvas.left - 1 || r.right > canvas.right + 1).length;
        const zoom = document.querySelector(".sg-zoom-dock")!.getBoundingClientRect();
        const path = document.querySelector('[data-testid="sg-constellation-path"]')!.getBoundingClientRect();
        const card = document.querySelector('[data-testid="sg-focus-card"]')!.getBoundingClientRect();
        const hits = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        return {
          litCount: litScreens.length,
          clipped,
          zoomHitsPath: hits(zoom, path),
          zoomHitsCard: hits(zoom, card),
        };
      });
      assert.equal(mobileGeometry.litCount, 4);
      assert.equal(mobileGeometry.clipped, 0, "mobile 390x844 fits all 4 active feature screens without left/right clipping");
      assert.equal(mobileGeometry.zoomHitsPath, false, "mobile [+][-][Fit] never overlaps top-left breadcrumb");
      assert.equal(mobileGeometry.zoomHitsCard, false, "mobile [+][-][Fit] sits cleanly above bottom FEATURE card");

      // Restore desktop viewport for interaction & dark-mode checks.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => {
        const app = document.getElementById("app")!;
        (app as HTMLElement).style.width = "1080px";
        (app as HTMLElement).style.height = "820px";
      });
      await settle(page);

      // Clicking App Root in breadcrumb zooms out to whole-app constellation (`From Northwind Shop · click a feature or screen`).
      await page.locator('[data-testid="sg-constellation-path"]').getByRole("button", { name: "Northwind Shop" }).click();
      await settle(page);
      assert.equal(await focusCard.getAttribute("data-focus-kind"), "app");
      assert.ok((await page.locator('[data-testid="sg-constellation-path"]').textContent())?.includes("From Northwind Shop"));

      // Clicking a wf-kg-screen node switches Floating Focus Card to SCREEN; Close button dismisses card for 100% open map.
      await page.locator("#sg-stage-scr_checkout").click();
      await settle(page);
      assert.equal(await focusCard.getAttribute("data-focus-kind"), "screen");
      await focusCard.getByRole("button", { name: "Close focus card" }).click();
      await settle(page);
      assert.equal(await page.locator('[data-testid="sg-focus-card"]').count(), 0, "Close dismisses Floating Focus Card");

      // Dark mode: active segmented buttons use #5b57d6 background + #ffffff foreground (never white-on-white).
      const darkContrast = await page.evaluate(() => {
        document.documentElement.dataset.theme = "dark";
        const actives = [...document.querySelectorAll<HTMLElement>('[data-testid="sg-standalone-studio"] button.sg-lg-btn.is-active')];
        return actives.map((btn) => {
          const cs = getComputedStyle(btn);
          return { text: btn.textContent?.trim(), bg: cs.backgroundColor, fg: cs.color };
        });
      });
      assert.ok(darkContrast.length >= 1, "found active view tab in dark mode");
      for (const item of darkContrast) {
        assert.equal(item.bg, "rgb(91, 87, 214)", `dark-mode active button "${item.text}" uses #5b57d6 background`);
        assert.equal(item.fg, "rgb(255, 255, 255)", `dark-mode active button "${item.text}" uses #ffffff foreground`);
      }

      const roundedCount = await page.evaluate(() => {
        let count = 0;
        for (const el of document.querySelectorAll('[data-testid="sg-standalone-studio"], [data-testid="sg-standalone-studio"] *')) {
          const br = getComputedStyle(el).borderRadius;
          if (br && br !== "0px") count += 1;
        }
        return count;
      });
      assert.equal(roundedCount, 0, "strict border-radius: 0 across standalone ScreenGraph Studio");
      await page.close();
    }
  } finally {
    await browser.close();
    await site.close();
  }
});

test("layoutClusteredStage packs 500+ multi-area screens without overlapping Section Frames and bundles collapsed transitions", () => {
  const base = layoutRunGraph(graphOf(520, 600), DESKTOP_LAYOUT_DIMS);
  const areas = ["Shop & Catalog", "Cart & Checkout", "Auth & Account", "Billing & Upgrades", "Store Admin"];
  const areaOf = new Map(base.nodes.map((n, idx) => [n.id, areas[idx % areas.length]!]));
  const clustered = layoutClusteredStage(base, areaOf, () => "#5b5bd6", { collapsed: new Set(), sectionsOnly: false });
  assert.equal(clustered.frames.length, 5);
  assert.equal(clustered.layout.nodes.length, 520);
  for (let i = 0; i < clustered.frames.length; i++) {
    for (let j = i + 1; j < clustered.frames.length; j++) {
      const a = clustered.frames[i]!;
      const b = clustered.frames[j]!;
      const overlap = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
      assert.equal(overlap, false, `frames ${a.area} and ${b.area} must not overlap`);
    }
  }
  const sectionsLod = layoutClusteredStage(base, areaOf, () => "#5b5bd6", { collapsed: new Set(), sectionsOnly: true });
  assert.equal(sectionsLod.hiddenNodeIds.size, 520);
  assert.ok(sectionsLod.bundles.length > 0, "Sections LOD bundles cross-section transitions");

  const constellation = layoutConstellationStage(base, areaOf, () => "#5b57d6");
  assert.equal(constellation.features.length, 5);
  assert.equal(constellation.layout.nodes.length, 520);
  assert.ok(constellation.meshPath.startsWith("M"), "generates ambient triangulation background mesh");
});
