// The Screengraph tab's geometry, words and event targets (spec §8 Layout, Click → event, Keyboard and screen readers;
// §18.6). Pure: backend/test/ui-screengraph-layout.test.ts runs it, since .svelte files aren't type-checked and the UI
// has no test runner. A hand-written layered layout, no library: Start pill in column 0, then one column per BFS depth
// over the tree edges. The app map is laid out from the map alone, so a screen sits in the same place on every run page.
import type {
  AppPlacementHow,
  RunAppMapView,
  RunAppMove,
  RunAppScreen,
  RunEvent,
  RunScreengraph,
  RunScreengraphMove,
  RunScreengraphScreen,
  ScreenBasis,
  ScreenMoveKind,
} from "./model.ts";

/** A node is a 120×260 thumbnail plus a 40 px caption. */
export const NODE_WIDTH = 120;
export const NODE_HEIGHT = 300;
export const COLUMN_GAP = 136;
export const ROW_GAP = 48;
export const PADDING = 40;

export interface LayoutDimensions {
  readonly nodeWidth?: number;
  readonly nodeHeight?: number;
  readonly columnGap?: number;
  readonly rowGap?: number;
}

export const DESKTOP_LAYOUT_DIMS: Required<LayoutDimensions> = {
  nodeWidth: 236,
  nodeHeight: 196,
  columnGap: 108,
  rowGap: 44,
};

export const MOBILE_LAYOUT_DIMS: Required<LayoutDimensions> = {
  nodeWidth: 148,
  nodeHeight: 316,
  columnGap: 112,
  rowGap: 44,
};
/** The stroke-dasharray of back, cross and other non-tree edges. */
export const EDGE_DASH = "6 4";
/** A move bridging untracked captures is dotted. */
export const EDGE_DOT = "2 4";
/** An anchors placement below this score is weak: "Matched by layout, not exact". */
export const STRONG_SCORE = 0.8;
/** Above this many live screens the compact view shows the run's screens and their direct neighbours only. */
export const COMPACT_LIMIT = 60;

const ARC_LIFT = 36;
const ARC_SLOPE = 0.12;
const ARC_OFFSET = 16;

export interface Layout {
  width: number;
  height: number;
  nodeWidth?: number;
  nodeHeight?: number;
  /** x and y are the box's top left. */
  nodes: Array<{ id: string; x: number; y: number; column: number; row: number }>;
  /** One path per (from, to): parallel moves share it. `dotted` (untracked captures bridged) only on a run's own graph. */
  edges: Array<{ from: string; to: string; tree: boolean; dashed: boolean; dotted: boolean; path: string; label: { x: number; y: number; text: string } }>;
  /** The Start pill's centre in column 0, level with the entry; null with no entry. */
  start: { x: number; y: number } | null;
  /** Screens no tree edge reaches from the entry, in the last column ("Not reached from the start"). */
  unreached: string[];
}

/** The id an edge and a highlighted move share. */
export const edgeId = (from: string, to: string) => `${from}->${to}`;

// --- Layout ---

interface EdgeGroup {
  from: string;
  to: string;
  tree: boolean;
  dotted: boolean;
  text: string;
}

interface Point {
  x: number;
  y: number;
}

/** A run's own graph: column = BFS depth from start.to over first-visit moves, plus one; rows in first-visit order. */
export function layoutRunGraph(graph: RunScreengraph, dims?: LayoutDimensions): Layout {
  const order = graph.screens.map((screen) => screen.id);
  const known = new Set(order);
  const entry = graph.start && known.has(graph.start.to) ? graph.start.to : (order[0] ?? null);
  const depth = new Map<string, number>();
  const tree = new Set<string>();
  if (entry !== null) {
    depth.set(entry, 0);
    const queue = [entry];
    for (let head = 0; head < queue.length; head++) {
      const from = queue[head]!;
      for (const move of graph.moves) {
        if (move.from !== from || !move.firstVisit || !known.has(move.to) || depth.has(move.to)) continue;
        depth.set(move.to, depth.get(from)! + 1);
        tree.add(edgeId(from, move.to));
        queue.push(move.to);
      }
    }
  }
  return place(order, depth, groupEdges(graph.moves, known, tree), entry !== null && graph.start !== null ? entry : null, dims);
}

/**
 * The whole-app map, from the map alone (§18.6). The entry is the live screen with the most starts (ties to the lowest
 * id). Each screen's tree edge is its move with the earliest firstAt from a screen already reached; rows go in id order.
 */
export function layoutAppMap(map: RunAppMapView["map"], dims?: LayoutDimensions): Layout {
  const screens = [...map.screens].sort((a, b) => compareIds(a.id, b.id));
  const order = screens.map((screen) => screen.id);
  const known = new Set(order);
  let entry: string | null = null;
  let most = -1;
  for (const screen of screens) {
    if (screen.starts > most) {
      most = screen.starts;
      entry = screen.id;
    }
  }
  const outgoing = new Map<string, RunAppMove[]>();
  for (const move of map.moves) {
    if (move.from === move.to || !known.has(move.from) || !known.has(move.to)) continue;
    const list = outgoing.get(move.from) ?? [];
    list.push(move);
    outgoing.set(move.from, list);
  }
  const depth = new Map<string, number>();
  const tree = new Set<string>();
  if (entry !== null) {
    depth.set(entry, 0);
    // Level by level: a screen first reached at depth d+1 is reached only from depth d, so "from a screen already
    // reached" is "from the frontier".
    let frontier = [entry];
    for (let level = 0; frontier.length > 0; level++) {
      const best = new Map<string, RunAppMove>();
      for (const from of frontier) {
        for (const move of outgoing.get(from) ?? []) {
          if (depth.has(move.to)) continue;
          const held = best.get(move.to);
          if (!held || earlier(move, held)) best.set(move.to, move);
        }
      }
      frontier = [...best.keys()].sort(compareIds);
      for (const to of frontier) {
        depth.set(to, level + 1);
        tree.add(edgeId(best.get(to)!.from, to));
      }
    }
  }
  return place(order, depth, groupEdges(map.moves, known, tree), entry, dims);
}

/** The earlier first sighting; equal times go to the lower source id, then the label. */
function earlier(a: RunAppMove, b: RunAppMove): boolean {
  if (a.firstAt !== b.firstAt) return a.firstAt < b.firstAt;
  const byFrom = compareIds(a.from, b.from);
  return byFrom !== 0 ? byFrom < 0 : a.label < b.label;
}

/** 'a2' before 'a10': the number after the letters, then the text. */
function compareIds(a: string, b: string): number {
  const na = Number(/\d+$/.exec(a)?.[0] ?? NaN);
  const nb = Number(/\d+$/.exec(b)?.[0] ?? NaN);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

type GroupSource = Pick<RunScreengraphMove, "from" | "to" | "label" | "move"> & { readonly taken?: RunScreengraphMove["taken"] };

/** One group per (from, to) in first-seen order. Stays (from = to) and moves to screens not drawn make no path. */
function groupEdges(moves: readonly GroupSource[], known: ReadonlySet<string>, tree: ReadonlySet<string>): EdgeGroup[] {
  const groups = new Map<string, GroupSource[]>();
  for (const move of moves) {
    if (move.from === move.to || !known.has(move.from) || !known.has(move.to)) continue;
    const id = edgeId(move.from, move.to);
    const list = groups.get(id) ?? [];
    list.push(move);
    groups.set(id, list);
  }
  return [...groups.entries()].map(([id, list]) => ({
    from: list[0]!.from,
    to: list[0]!.to,
    tree: tree.has(id),
    dotted: untrackedOf(list) > 0,
    text: edgeLabel(list),
  }));
}

function place(order: readonly string[], depth: ReadonlyMap<string, number>, groups: readonly EdgeGroup[], entry: string | null, dims?: LayoutDimensions): Layout {
  const nw = dims?.nodeWidth ?? NODE_WIDTH;
  const nh = dims?.nodeHeight ?? NODE_HEIGHT;
  const cg = dims?.columnGap ?? COLUMN_GAP;
  const rg = dims?.rowGap ?? ROW_GAP;
  let lastColumn = 0;
  for (const d of depth.values()) lastColumn = Math.max(lastColumn, d + 1);
  const unreached = order.filter((id) => !depth.has(id));
  const unreachedColumn = lastColumn + 1;
  const rowsIn = new Map<number, number>();
  const nodes: Layout["nodes"] = [];
  const byId = new Map<string, Layout["nodes"][number]>();
  for (const id of order) {
    const d = depth.get(id);
    const column = d === undefined ? unreachedColumn : d + 1;
    const row = rowsIn.get(column) ?? 0;
    rowsIn.set(column, row + 1);
    const node = { id, x: PADDING + column * (nw + cg), y: PADDING + row * (nh + rg), column, row };
    nodes.push(node);
    byId.set(id, node);
  }

  // Arcs that share a side and a baseline and overlap along it are offset 16 px each, so none hides another.
  const lanes = new Map<string, Array<[number, number]>>();
  const offsetFor = (lane: string, a: number, b: number) => {
    const span: [number, number] = [Math.min(a, b), Math.max(a, b)];
    const taken = lanes.get(lane) ?? [];
    const k = taken.filter(([lo, hi]) => lo <= span[1] && span[0] <= hi).length;
    taken.push(span);
    lanes.set(lane, taken);
    return k * ARC_OFFSET;
  };
  const curves = groups.map((group) => {
    const from = byId.get(group.from)!;
    const to = byId.get(group.to)!;
    const columns = to.column - from.column;
    let points: [Point, Point, Point, Point];
    if (columns === 1) {
      // Right middle to left middle, the tree edge's shape (a non-tree one is the same curve, dashed).
      const p0 = { x: from.x + nw, y: from.y + nh / 2 };
      const p3 = { x: to.x, y: to.y + nh / 2 };
      const mid = (p0.x + p3.x) / 2;
      points = [p0, { x: mid, y: p0.y }, { x: mid, y: p3.y }, p3];
    } else if (columns === 0) {
      // Within one column: an arc out into the gap on the left.
      const p0 = { x: from.x, y: from.y + nh / 2 };
      const p3 = { x: to.x, y: to.y + nh / 2 };
      const lift = ARC_LIFT + offsetFor(`left:${from.column}`, p0.y, p3.y);
      points = [p0, { x: p0.x - lift, y: p0.y }, { x: p3.x - lift, y: p3.y }, p3];
    } else if (columns > 1) {
      // A forward skip arcs over the top.
      const p0 = { x: from.x + nw / 2, y: from.y };
      const p3 = { x: to.x + nw / 2, y: to.y };
      const top = Math.min(p0.y, p3.y);
      const lift = ARC_LIFT + ARC_SLOPE * Math.abs(p3.x - p0.x) + offsetFor(`over:${top}`, p0.x, p3.x);
      points = [p0, { x: p0.x, y: top - lift }, { x: p3.x, y: top - lift }, p3];
    } else {
      // Back and cross edges (target at or before the source's column) arc below the row.
      const p0 = { x: from.x + nw / 2, y: from.y + nh };
      const p3 = { x: to.x + nw / 2, y: to.y + nh };
      const base = Math.max(p0.y, p3.y);
      const lift = ARC_LIFT + ARC_SLOPE * Math.abs(p3.x - p0.x) + offsetFor(`below:${base}`, p0.x, p3.x);
      points = [p0, { x: p0.x, y: base + lift }, { x: p3.x, y: base + lift }, p3];
    }
    return { group, points };
  });

  // Arcs over the top of the first row would leave the canvas: move everything down to keep the padding.
  let minY = PADDING;
  for (const { points } of curves) for (const p of points) minY = Math.min(minY, p.y);
  const shift = PADDING - minY;
  if (shift > 0) {
    for (const node of nodes) node.y += shift;
    for (const { points } of curves) for (const p of points) p.y += shift;
  }

  const columns = Math.max(lastColumn, unreached.length > 0 ? unreachedColumn : 0) + 1;
  let width = PADDING * 2 + columns * nw + (columns - 1) * cg;
  let height = PADDING * 2 + nh;
  for (const node of nodes) height = Math.max(height, node.y + nh + PADDING);
  for (const { points } of curves) {
    for (const p of points) {
      height = Math.max(height, p.y + PADDING);
      width = Math.max(width, p.x + PADDING);
    }
  }

  const entryNode = entry === null ? undefined : byId.get(entry);
  return {
    width: round(width),
    height: round(height),
    nodeWidth: nw,
    nodeHeight: nh,
    nodes,
    edges: curves.map(({ group, points: [p0, p1, p2, p3] }) => ({
      from: group.from,
      to: group.to,
      tree: group.tree,
      dashed: !group.tree,
      dotted: group.dotted,
      path: `M ${xy(p0)} C ${xy(p1)}, ${xy(p2)}, ${xy(p3)}`,
      // The Bézier midpoint, t = 0.5.
      label: {
        x: round(0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x),
        y: round(0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y),
        text: group.text,
      },
    })),
    start: entryNode ? { x: PADDING + nw / 2, y: entryNode.y + nh / 2 } : null,
    unreached,
  };
}

const round = (n: number) => Math.round(n * 10) / 10;
const xy = (p: Point) => `${round(p.x)} ${round(p.y)}`;

// --- Words ---

function untrackedOf(group: readonly { readonly taken?: readonly { readonly untracked: number }[] }[]): number {
  let most = 0;
  for (const move of group) for (const taking of move.taken ?? []) most = Math.max(most, taking.untracked);
  return most;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The words on one (from, to) path: the action ("Open a slot game"), or "N moves" when the moves between them differ.
 * A move that bridged untracked captures says "3 steps not mapped" instead.
 */
export function edgeLabel(group: readonly { readonly label: string; readonly move?: string; readonly taken?: readonly { readonly untracked: number }[] }[]): string {
  const untracked = untrackedOf(group);
  if (untracked > 0) return plural(untracked, "step not mapped", "steps not mapped");
  const said = group.map((move) => move.label.trim() || move.move || "");
  const distinct = new Set(said.map((text) => text.toLowerCase().replace(/\s+/g, " ")));
  if (distinct.size <= 1) return said[0] ?? "";
  return plural(group.length, "move", "moves");
}

/** "step 4", "steps 1-3", "steps 1, 3 and 5". */
function stepsWords(positions: readonly number[]): string {
  const sorted = [...new Set(positions)].sort((a, b) => a - b);
  if (sorted.length === 1) return `step ${sorted[0]}`;
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (last - first === sorted.length - 1) return `steps ${first}-${last}`;
  return `steps ${sorted.slice(0, -1).join(", ")} and ${last}`;
}

/**
 * The journey for the screen-reader list, in the order it happened. Every step number is the transcript row.
 * "Start to Lobby, steps 1-3", "Step 4, Open a slot game: Lobby to In game", …, "Failed at step 9 after In game".
 */
export function journeyWords(graph: RunScreengraph): string[] {
  const names = new Map(graph.screens.map((screen) => [screen.id, screen.name]));
  const name = (id: string) => names.get(id) ?? id;
  const words: string[] = [];
  if (graph.start) words.push(`Start to ${name(graph.start.to)}${graph.start.positions.length > 0 ? `, ${stepsWords(graph.start.positions)}` : ""}`);
  const takings = graph.moves.flatMap((move) => move.taken.map((taking) => ({ move, taking })));
  takings.sort((a, b) => a.taking.index - b.taking.index || a.taking.position - b.taking.position);
  for (const { move, taking } of takings) {
    const what = move.label.trim() || move.move;
    const gap = taking.untracked > 0 ? ` (${plural(taking.untracked, "step", "steps")} not mapped)` : "";
    words.push(`Step ${taking.position}, ${what}: ${name(move.from)} to ${name(move.to)}${gap}`);
  }
  if (graph.end) {
    if (graph.end.failed) words.push(graph.end.position === null ? `Failed after ${name(graph.end.from)}` : `Failed at step ${graph.end.position} after ${name(graph.end.from)}`);
    else words.push(`Ended on ${name(graph.end.from)}`);
  }
  return words;
}

// --- Highlight ---

/** Whether a placement is weak: matched through a move, or by anchors below 0.8. The aside says so, not the node. */
export function isWeak(placement: { readonly how: AppPlacementHow; readonly score: number | null }): boolean {
  return placement.how === "move" || (placement.how === "anchors" && (placement.score ?? 0) < STRONG_SCORE);
}

/**
 * This run over the app map: each app screen it was placed on, with its visit count and whether any placement there is
 * weak, and the run's moves mapped through the placements (edge ids), where the map draws that edge.
 */
export function highlightRun(layout: Layout, view: RunAppMapView, graph: RunScreengraph): { screens: Map<string, { visits: number; weak: boolean }>; moves: Set<string> } {
  const drawn = new Set(layout.nodes.map((node) => node.id));
  const edges = new Set(layout.edges.map((edge) => edgeId(edge.from, edge.to)));
  const placed = new Map<string, string>();
  const screens = new Map<string, { visits: number; weak: boolean }>();
  for (const screen of graph.screens) {
    const placement = view.placements[screen.id];
    if (!placement || !drawn.has(placement.screen)) continue;
    placed.set(screen.id, placement.screen);
    const held = screens.get(placement.screen) ?? { visits: 0, weak: false };
    screens.set(placement.screen, { visits: held.visits + screen.visits.length, weak: held.weak || isWeak(placement) });
  }
  const moves = new Set<string>();
  for (const move of graph.moves) {
    const from = placed.get(move.from);
    const to = placed.get(move.to);
    if (from === undefined || to === undefined || from === to) continue;
    const id = edgeId(from, to);
    if (edges.has(id)) moves.add(id);
  }
  return { screens, moves };
}

/**
 * What the compact view shows: every screen up to `limit`; above it, the highlighted screens plus their direct
 * neighbours, and how many are left for the full view ("+N more in full view").
 */
export function compactSubset(layout: Layout, highlighted: ReadonlySet<string>, limit = COMPACT_LIMIT): { ids: Set<string>; hidden: number } {
  if (layout.nodes.length <= limit) return { ids: new Set(layout.nodes.map((node) => node.id)), hidden: 0 };
  const drawn = new Set(layout.nodes.map((node) => node.id));
  const ids = new Set([...highlighted].filter((id) => drawn.has(id)));
  for (const edge of layout.edges) {
    if (highlighted.has(edge.from)) ids.add(edge.to);
    if (highlighted.has(edge.to)) ids.add(edge.from);
  }
  return { ids, hidden: layout.nodes.length - ids.size };
}

// --- Click → event ---

const isShotEvent = (event: RunEvent) => event.kind === "evidence.ready" && event.safePayload.evidence_kind === "SCREENSHOT" && typeof event.safePayload.evidence_id === "string";

/** A screen (its example) or one visit: the evidence.ready event of its shot. */
export function eventForScreen(events: readonly RunEvent[], visit: { readonly shot: string }): RunEvent | null {
  return events.find((event) => isShotEvent(event) && event.safePayload.evidence_id === visit.shot) ?? null;
}

/**
 * One taking of a move: the landing row's step.state STARTED when the landing shot is that row's first screenshot;
 * otherwise (a swipe folded into an earlier row) the landing shot's own evidence.ready.
 */
export function eventForMove(events: readonly RunEvent[], graph: RunScreengraph, taken: { readonly position: number; readonly shot: string }): RunEvent | null {
  const stepId = `step-${taken.position}`;
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  const firstShot = ordered.find((event) => isShotEvent(event) && event.correlation.stepId === stepId);
  // Without the row's shots in the events, the graph knows which of its reads came first in the row.
  const first = firstShot ? String(firstShot.safePayload.evidence_id) : firstReadOf(graph, taken.position);
  if (first === taken.shot) {
    const started = ordered.find((event) => event.kind === "step.state" && event.type === "STARTED" && event.correlation.stepId === stepId);
    if (started) return started;
  }
  return eventForScreen(ordered, taken);
}

function firstReadOf(graph: RunScreengraph, position: number): string | null {
  let first: { index: number; shot: string } | null = null;
  for (const screen of graph.screens) for (const visit of screen.visits) if (visit.position === position && (!first || visit.index < first.index)) first = visit;
  return first?.shot ?? null;
}

/**
 * The screen the phone was on at a transcript row (step-<position>), and the edge into it when that row moved there.
 * A row without a read stays on the last screen read before it; rows before the first read belong to start.to.
 */
export function screenOfStep(graph: RunScreengraph, stepId: string | null): { screen: string; edge: string | null } | null {
  const position = Number(/^step-(\d+)$/.exec(stepId ?? "")?.[1] ?? NaN);
  if (!Number.isInteger(position)) return null;
  let latest: { screen: string; index: number; position: number } | null = null;
  for (const screen of graph.screens) {
    for (const visit of screen.visits) {
      if (visit.position > position) continue;
      if (!latest || visit.position > latest.position || (visit.position === latest.position && visit.index > latest.index)) latest = { screen: screen.id, index: visit.index, position: visit.position };
    }
  }
  if (!latest) return graph.start && graph.start.positions.includes(position) ? { screen: graph.start.to, edge: null } : null;
  let edge: { id: string; index: number } | null = null;
  for (const move of graph.moves) {
    for (const taking of move.taken) {
      if (taking.position === position && (!edge || taking.index > edge.index)) edge = { id: edgeId(move.from, move.to), index: taking.index };
    }
  }
  return { screen: latest.screen, edge: latest.position === position ? (edge?.id ?? null) : null };
}

/** The clip-path that shows only `inner` (the tab panel) inside `outer` (the stage): the stage's grow animation starts here. */
export function insetFrom(
  outer: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  inner: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
): string {
  const px = (n: number) => `${Math.max(0, Math.round(n))}px`;
  const top = inner.top - outer.top;
  const right = outer.left + outer.width - (inner.left + inner.width);
  const bottom = outer.top + outer.height - (inner.top + inner.height);
  const left = inner.left - outer.left;
  return `inset(${px(top)} ${px(right)} ${px(bottom)} ${px(left)})`;
}

// --- Tolerant readers: a malformed entry is dropped, never drawn half; nothing here throws ---

const MOVE_KINDS: readonly ScreenMoveKind[] = ["act", "relaunch", "swipe", "login", "assert"];
const BASES: readonly ScreenBasis[] = ["testids", "labels", "shape", "continuity"];
const HOWS: readonly AppPlacementHow[] = ["new", "exact", "move", "anchors", "manual"];
const STOPS = ["slow-stop", "timeout", "budget"] as const;

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : null);
const isInt = (value: unknown): value is number => Number.isInteger(value);
const str = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const int = (value: unknown, fallback = 0) => (isInt(value) ? value : fallback);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const list = (value: unknown) => (Array.isArray(value) ? value : []);
const oneOf = <T extends string>(options: readonly T[], value: unknown): T | null => (options.includes(value as T) ? (value as T) : null);

function parsed(value: unknown): Fields | null {
  if (typeof value !== "string") return fields(value);
  try {
    return fields(JSON.parse(value));
  } catch {
    return null;
  }
}

/** screengraph.json (text or parsed) as the tab reads it, or null for anything that isn't one. */
export function readScreengraph(value: unknown): RunScreengraph | null {
  const g = parsed(value);
  if (!g || g.version !== 1 || typeof g.runId !== "string" || !Array.isArray(g.screens)) return null;
  const screens: RunScreengraphScreen[] = [];
  const ids = new Set<string>();
  for (const item of g.screens) {
    const s = fields(item);
    const example = fields(s?.example);
    const basis = oneOf(BASES, s?.basis);
    if (!s || typeof s.id !== "string" || ids.has(s.id) || typeof s.name !== "string" || !basis || !example || typeof example.shot !== "string" || !isInt(example.position)) continue;
    ids.add(s.id);
    screens.push({
      id: s.id,
      name: s.name,
      basis,
      anchors: strings(s.anchors),
      example: { shot: example.shot, position: example.position },
      visits: list(s.visits).flatMap((v) => {
        const visit = fields(v);
        if (!visit || !isInt(visit.index) || !isInt(visit.position) || typeof visit.shot !== "string") return [];
        return [{ index: visit.index, position: visit.position, planStep: int(visit.planStep), title: str(visit.title), shot: visit.shot }];
      }),
      stays: Math.max(0, int(s.stays)),
      setupOnly: s.setupOnly === true,
    });
  }
  const moves: RunScreengraphMove[] = list(g.moves).flatMap((item) => {
    const m = fields(item);
    const kind = oneOf(MOVE_KINDS, m?.move);
    if (!m || !kind || typeof m.from !== "string" || typeof m.to !== "string" || !ids.has(m.from) || !ids.has(m.to) || typeof m.label !== "string") return [];
    return [{
      key: str(m.key, `${m.from}->${m.to}|${kind}|${m.label}`),
      from: m.from,
      to: m.to,
      move: kind,
      label: m.label,
      firstVisit: m.firstVisit === true,
      taken: list(m.taken).flatMap((t) => {
        const taking = fields(t);
        if (!taking || !isInt(taking.index) || !isInt(taking.position) || typeof taking.shot !== "string") return [];
        return [{ index: taking.index, position: taking.position, planStep: int(taking.planStep), shot: taking.shot, untracked: Math.max(0, int(taking.untracked)) }];
      }),
    }];
  });
  const coverage = fields(g.coverage);
  const stopped = fields(coverage?.stopped);
  const stopReason = oneOf(STOPS, stopped?.reason);
  const start = fields(g.start);
  const end = fields(g.end);
  return {
    runId: g.runId,
    scope: { app: typeof fields(g.scope)?.app === "string" ? (fields(g.scope)!.app as string) : null },
    coverage: {
      captures: int(coverage?.captures),
      tracked: int(coverage?.tracked),
      missing: list(coverage?.missing).flatMap((item) => {
        const m = fields(item);
        return m && isInt(m.position) ? [{ position: m.position, planStep: int(m.planStep), title: str(m.title), why: str(m.why) }] : [];
      }),
      stopped: stopped && stopReason && isInt(stopped.position) ? { position: stopped.position, reason: stopReason, ms: typeof stopped.ms === "number" ? stopped.ms : null } : null,
    },
    screens,
    moves,
    start: start && typeof start.to === "string" && ids.has(start.to) ? { to: start.to, positions: list(start.positions).filter(isInt), label: str(start.label) } : null,
    end:
      end && typeof end.from === "string" && ids.has(end.from)
        ? {
            from: end.from,
            failed: end.failed === true,
            position: isInt(end.position) ? end.position : null,
            title: typeof end.title === "string" ? end.title : null,
            shot: typeof end.shot === "string" ? end.shot : null,
          }
        : null,
  };
}

/** GET /v1/x/runs/{runId}/app-map's body (text or parsed) as the tab reads it, or null for anything that isn't one. Merged screens are left out. */
export function readRunAppMap(value: unknown): RunAppMapView | null {
  const body = parsed(value);
  const map = fields(body?.map);
  if (!body || typeof body.app !== "string" || !map || !Array.isArray(map.screens)) return null;
  const screens: RunAppScreen[] = [];
  const ids = new Set<string>();
  for (const item of map.screens) {
    const s = fields(item);
    const basis = oneOf(BASES, s?.basis);
    if (!s || typeof s.id !== "string" || ids.has(s.id) || typeof s.name !== "string" || !basis) continue;
    if (s.mergedInto !== undefined && s.mergedInto !== null) continue;
    ids.add(s.id);
    const example = fields(s.example);
    screens.push({
      id: s.id,
      name: s.name,
      basis,
      anchors: strings(s.anchors),
      example: example && typeof example.runId === "string" && typeof example.shot === "string" && isInt(example.position) ? { runId: example.runId, shot: example.shot, position: example.position } : null,
      firstSeen: seen(s.firstSeen),
      lastSeen: seen(s.lastSeen),
      runs: Math.max(0, int(s.runs)),
      starts: Math.max(0, int(s.starts)),
    });
  }
  const moves: RunAppMove[] = list(map.moves).flatMap((item) => {
    const m = fields(item);
    const kind = oneOf(MOVE_KINDS, m?.move);
    if (!m || !kind || typeof m.from !== "string" || typeof m.to !== "string" || !ids.has(m.from) || !ids.has(m.to) || typeof m.label !== "string") return [];
    return [{ from: m.from, to: m.to, move: kind, label: m.label, runs: Math.max(0, int(m.runs)), firstAt: str(m.firstAt) }];
  });
  const placements: Record<string, RunAppMapView["placements"][string]> = {};
  for (const [runScreen, raw] of Object.entries(fields(body.placements) ?? {})) {
    const p = fields(raw);
    const how = oneOf(HOWS, p?.how);
    const ok = p && how && typeof p.screen === "string" && ids.has(p.screen) && (p.score === null || typeof p.score === "number");
    placements[runScreen] = ok ? { screen: p.screen as string, how, score: p.score as number | null } : null;
  }
  return { app: body.app, map: { runs: Math.max(0, int(map.runs)), screens, moves }, placements };
}

function seen(value: unknown): { runId: string; at: string } | null {
  const s = fields(value);
  return s && typeof s.runId === "string" && typeof s.at === "string" ? { runId: s.runId, at: s.at } : null;
}

// --- The tab's words and view helpers (spec §8 Stage layout, Detail aside, Keyboard; §9 States; §18.6) ---

export { stepsWords };

/** "reads stopped at step 12: a read took 9.4 s". */
export function stoppedWords(stopped: NonNullable<RunScreengraph["coverage"]["stopped"]>): string {
  const seconds = stopped.ms === null ? null : `${(Math.round(stopped.ms / 100) / 10).toFixed(1)} s`;
  const why =
    stopped.reason === "slow-stop"
      ? seconds ? `a read took ${seconds}` : "a read was too slow"
      : stopped.reason === "timeout"
        ? seconds ? `a read timed out after ${seconds}` : "a read timed out"
        : "the time for reads ran out";
  return `reads stopped at step ${stopped.position}: ${why}`;
}

/** The stage header's coverage line: "14 of 15 steps mapped; reads stopped at step 12: a read took 9.4 s". */
export function coverageWords(graph: RunScreengraph): string {
  const { tracked, captures, stopped } = graph.coverage;
  const mapped = `${tracked} of ${captures} ${captures === 1 ? "step" : "steps"} mapped`;
  return stopped ? `${mapped}; ${stoppedWords(stopped)}` : mapped;
}

/** §9, a graph with no tracked screens: "Screens weren't read for this run (reads stopped at step 1: a read took 9.4 s)." */
export function noScreensWords(graph: RunScreengraph): string {
  const stopped = graph.coverage.stopped;
  return stopped ? `Screens weren't read for this run (${stoppedWords(stopped)}).` : "Screens weren't read for this run.";
}

/** Whether every screen came from setup steps only (a run that ended Grey in setup). */
export const setupOnly = (graph: RunScreengraph) => graph.screens.length > 0 && graph.screens.every((screen) => screen.setupOnly);

/** The end marker under end.from: "Ended", "Failed at step N", or "Setup stopped at step N" for a run that ended in setup. */
export function endWords(graph: RunScreengraph): { text: string; failed: boolean } | null {
  const end = graph.end;
  if (!end) return null;
  const position = end.position ?? graph.coverage.stopped?.position ?? null;
  if (setupOnly(graph) && (end.failed || position !== null)) return { text: position === null ? "Setup stopped" : `Setup stopped at step ${position}`, failed: true };
  if (end.failed) return { text: end.position === null ? "Failed" : `Failed at step ${end.position}`, failed: true };
  return { text: "Ended", failed: false };
}

/** The app screen a run screen sits on (through the placements), or the run screen itself when the run's own graph is drawn. */
export function drawnIdOf(view: RunAppMapView | null, runScreen: string): string | null {
  if (!view) return runScreen;
  return view.placements[runScreen]?.screen ?? null;
}

/**
 * Why the tab draws the run's own graph instead of the app map (§9 "Not on the app map yet: <why>"), or null when the
 * run is placed. Any failure to load the map is a why, never an error state.
 */
export function notPlacedWhy(graph: RunScreengraph, view: RunAppMapView | null, failure: string | null): string | null {
  if (failure !== null) {
    const said = failure.trim().replace(/[.\s]+$/, "");
    return said ? `the app map couldn't be loaded (${said.charAt(0).toLowerCase()}${said.slice(1)})` : "the app map couldn't be loaded";
  }
  const live = view ? new Set(view.map.screens.map((screen) => screen.id)) : null;
  if (view && live && graph.screens.some((screen) => live.has(view.placements[screen.id]?.screen ?? ""))) return null;
  if (view) return `this run's screens aren't placed on the ${view.app} map`;
  if (graph.scope.app === null) return "this run didn't record which app it tested";
  return `there's no ${graph.scope.app} map with this run on it`;
}

/**
 * The part of the layout the compact view shows: the bounding box of those nodes (and the Start pill when the entry is
 * among them), padded. Positions stay the full layout's, so a screen sits in the same place however much is shown.
 */
export function viewBoxOf(layout: Layout, ids: ReadonlySet<string> | null): { x: number; y: number; width: number; height: number } {
  if (ids === null || layout.nodes.every((node) => ids.has(node.id))) return { x: 0, y: 0, width: layout.width, height: layout.height };
  const shown = layout.nodes.filter((node) => ids.has(node.id));
  if (shown.length === 0) return { x: 0, y: 0, width: layout.width, height: layout.height };
  const nw = layout.nodeWidth ?? NODE_WIDTH;
  const nh = layout.nodeHeight ?? NODE_HEIGHT;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const node of shown) {
    left = Math.min(left, node.x);
    top = Math.min(top, node.y);
    right = Math.max(right, node.x + nw);
    bottom = Math.max(bottom, node.y + nh);
  }
  // Column 1 holds only the entry (BFS depth 0), so the Start pill comes along with it.
  if (layout.start && shown.some((node) => node.column === 1)) left = Math.min(left, PADDING);
  const x = Math.max(0, left - PADDING);
  const y = Math.max(0, top - PADDING);
  return { x, y, width: Math.min(layout.width, right + PADDING) - x, height: Math.min(layout.height, bottom + PADDING) - y };
}

/**
 * The roving focus in the canvas: Left and Right in the layout's order (first-visit order on a run's graph, id order on
 * the map), Up and Down within a column, Home and End to the ends. Only `ids` (the shown screens) take part; null for
 * a key the canvas doesn't use.
 */
export function nextScreen(layout: Layout, current: string | null, key: string, ids: ReadonlySet<string> | null = null): string | null {
  const nodes = layout.nodes.filter((node) => ids === null || ids.has(node.id));
  if (nodes.length === 0) return null;
  const index = nodes.findIndex((node) => node.id === current);
  if (key === "Home") return nodes[0]!.id;
  if (key === "End") return nodes[nodes.length - 1]!.id;
  if (index < 0) return key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown" ? nodes[0]!.id : null;
  const here = nodes[index]!;
  if (key === "ArrowRight") return nodes[Math.min(nodes.length - 1, index + 1)]!.id;
  if (key === "ArrowLeft") return nodes[Math.max(0, index - 1)]!.id;
  if (key === "ArrowUp" || key === "ArrowDown") {
    const column = nodes.filter((node) => node.column === here.column).sort((a, b) => a.row - b.row);
    const at = column.findIndex((node) => node.id === here.id);
    const next = column[key === "ArrowUp" ? Math.max(0, at - 1) : Math.min(column.length - 1, at + 1)]!;
    return next.id;
  }
  return null;
}

/** The aside's words for a screen's basis; null for the plain element-id grouping. */
export function basisWords(basis: ScreenBasis): string | null {
  if (basis === "shape") return "Grouped by layout only";
  if (basis === "continuity") return "Kept on this screen after a swipe; nothing else matched";
  if (basis === "labels") return "Grouped by the app's labels";
  return null;
}

/** A dashed frame: grouped by layout only, or kept after a swipe. */
export const isThin = (basis: ScreenBasis) => basis === "shape" || basis === "continuity";

/**
 * A screen's label for screen readers: "Screen 2 of 6, In game, reached at steps 4 and 7"; on the app map,
 * "…, in this run, reached at steps 4 and 7" or "…, not in this run, seen in 12 runs".
 */
export function screenWords(input: { index: number; total: number; name: string; positions: readonly number[]; onMap: boolean; runs?: number }): string {
  const head = `Screen ${input.index + 1} of ${input.total}, ${input.name}`;
  if (input.positions.length > 0) return `${head}${input.onMap ? ", in this run" : ""}, reached at ${stepsWords(input.positions)}`;
  if (!input.onMap) return head;
  return `${head}, not in this run${input.runs !== undefined ? `, seen in ${input.runs} ${input.runs === 1 ? "run" : "runs"}` : ""}`;
}
