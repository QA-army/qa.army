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
      assert.equal(got.labels, layout.edges.length);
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
  } finally {
    await browser.close();
    await site.close();
  }
});
