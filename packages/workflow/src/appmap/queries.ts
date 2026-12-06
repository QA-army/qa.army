// App map queries (capability 30): reads over a team's map of one app (runs/app-map.ts) and its runs' screengraphs.
// Nothing here writes: the map, the screengraphs and the change log stay as they are.
//
// - pathOf: the fewest moves the map has from one screen to another. With no `from`, from any screen a run started on.
// - frontierOf: the live screens with no move out, or fewer runs than asked: where a new test would see the most.
// - sightingsOf: each run's screens and moves, as they sit on the map now (through merges and splits), under its build.
// - coverageOf: the live screens a build's runs reached, and the ones they did not.
// - diffOf: two builds side by side.
//
// A screen no run reached on a build is "not seen" on it. The map knows only what runs reached, so it never says a
// screen was taken out of a build.
import type { AppMap, AppScreen, Screengraph, ScreenMove } from '@qa-army-platform/contracts';
import { liveScreens, placementsOf } from '../runs/app-map.ts';

export interface PathStep { from: string; to: string; move: ScreenMove; label: string; runs: number }
export interface PathAnswer { from: string | null; to: string; steps: PathStep[] | null }

export type FrontierWhy = 'no-move-out' | 'few-runs';
export interface FrontierScreen { screen: string; name: string; runs: number; movesOut: number; why: FrontierWhy[]; lastSeen: AppScreen['lastSeen'] }

/** What builds are told apart by: the shown version or the build number, as the run's screengraph names them. */
export type BuildField = 'appVersion' | 'build';
export interface Sighting { runId: string; version: string | null; screens: string[]; moves: string[] }

export interface ScreenRef { screen: string; name: string }
export interface MoveRef { from: string; to: string; move: ScreenMove; label: string }

export interface Coverage {
  version: string;
  runs: number;
  seen: Array<ScreenRef & { runs: number }>;
  notSeen: Array<ScreenRef & { seenOn: string[] }>;
  moves: { seen: number; total: number };
  note: string;
}

export interface BuildDiff {
  base: { version: string; runs: number };
  head: { version: string; runs: number };
  screens: { onBoth: ScreenRef[]; onlyOnHead: ScreenRef[]; notSeenOnHead: ScreenRef[] };
  moves: { onBoth: number; onlyOnHead: MoveRef[]; notSeenOnHead: MoveRef[] };
  note: string;
}

const idNumber = (id: string) => Number(id.slice(1)) || 0;
const byId = (a: { screen: string }, b: { screen: string }) => idNumber(a.screen) - idNumber(b.screen);
const moveKey = (m: MoveRef) => JSON.stringify([m.from, m.to, m.move, m.label.toLowerCase()]);

/** The live screen at the end of a screen's `mergedInto` chain; undefined for an unknown id, a missing link or a loop. */
function resolve(map: AppMap, id: string): AppScreen | undefined {
  const seen = new Set<string>();
  let screen = map.screens.find((s) => s.id === id);
  while (screen && screen.mergedInto !== null) {
    if (seen.has(screen.id)) return undefined;
    seen.add(screen.id);
    const next: string = screen.mergedInto;
    screen = map.screens.find((s) => s.id === next);
  }
  return screen;
}

/** The map's moves between live screens, each once, ends resolved through merges. */
function liveMoves(map: AppMap): Array<MoveRef & { runs: number }> {
  const out = new Map<string, MoveRef & { runs: number }>();
  for (const move of map.moves) {
    const from = resolve(map, move.from)?.id;
    const to = resolve(map, move.to)?.id;
    if (!from || !to || from === to) continue;
    const ref = { from, to, move: move.move, label: move.label };
    const known = out.get(moveKey(ref));
    if (known) known.runs += move.runs;
    else out.set(moveKey(ref), { ...ref, runs: move.runs });
  }
  return [...out.values()];
}

/**
 * The fewest moves from `from` to `to`, breadth first. Out of each screen the move more runs took is tried first, then
 * the lower screen id, so the answer is the same each time. `steps` is null when no run was seen going there.
 */
export function pathOf(map: AppMap, to: string, from?: string): PathAnswer | 'unknown' {
  const target = resolve(map, to);
  if (!target) return 'unknown';
  let starts: string[];
  if (from !== undefined) {
    const source = resolve(map, from);
    if (!source) return 'unknown';
    starts = [source.id];
  } else {
    starts = liveScreens(map).filter((s) => s.starts > 0).sort((a, b) => b.starts - a.starts || idNumber(a.id) - idNumber(b.id)).map((s) => s.id);
  }
  if (starts.includes(target.id)) return { from: target.id, to: target.id, steps: [] };

  const out = new Map<string, Array<MoveRef & { runs: number }>>();
  for (const move of liveMoves(map)) out.set(move.from, [...(out.get(move.from) ?? []), move]);
  for (const moves of out.values()) moves.sort((a, b) => b.runs - a.runs || idNumber(a.to) - idNumber(b.to) || a.label.localeCompare(b.label));

  const came = new Map<string, { origin: string; step: PathStep | null }>();
  for (const start of starts) came.set(start, { origin: start, step: null });
  const queue = [...starts];
  while (queue.length > 0) {
    const at = queue.shift()!;
    for (const move of out.get(at) ?? []) {
      if (came.has(move.to)) continue;
      came.set(move.to, { origin: came.get(at)!.origin, step: { ...move } });
      if (move.to === target.id) {
        const steps: PathStep[] = [];
        for (let node = target.id; came.get(node)!.step; node = came.get(node)!.step!.from) steps.unshift(came.get(node)!.step!);
        return { from: came.get(target.id)!.origin, to: target.id, steps };
      }
      queue.push(move.to);
    }
  }
  return { from: from === undefined ? (starts[0] ?? null) : starts[0]!, to: target.id, steps: null };
}

/** The live screens with no move out, or fewer than `minRuns` runs; fewest runs first, then the lower id. */
export function frontierOf(map: AppMap, minRuns: number): FrontierScreen[] {
  const outCount = new Map<string, number>();
  for (const move of liveMoves(map)) outCount.set(move.from, (outCount.get(move.from) ?? 0) + 1);
  const frontier: FrontierScreen[] = [];
  for (const screen of liveScreens(map)) {
    const movesOut = outCount.get(screen.id) ?? 0;
    const why: FrontierWhy[] = [];
    if (movesOut === 0) why.push('no-move-out');
    if (screen.runs < minRuns) why.push('few-runs');
    if (why.length > 0) frontier.push({ screen: screen.id, name: screen.name, runs: screen.runs, movesOut, why, lastSeen: screen.lastSeen });
  }
  return frontier.sort((a, b) => a.runs - b.runs || byId(a, b));
}

/** Each run's live screens and moves on the map now, under the build its screengraph names. */
export function sightingsOf(map: AppMap, graphs: readonly Screengraph[], by: BuildField): Sighting[] {
  return graphs.map((graph) => {
    const placed = placementsOf(map, graph);
    const live = (runScreen: string) => {
      const at = placed[runScreen]?.screen;
      return at === undefined ? undefined : resolve(map, at)?.id;
    };
    const screens = new Set<string>();
    for (const screen of graph.screens) {
      const id = live(screen.id);
      if (id) screens.add(id);
    }
    const moves = new Set<string>();
    for (const move of graph.moves) {
      const from = live(move.from);
      const to = live(move.to);
      if (from && to && from !== to) moves.add(moveKey({ from, to, move: move.move, label: move.label }));
    }
    return { runId: graph.runId, version: graph.scope[by], screens: [...screens], moves: [...moves] };
  });
}

const ref = (screen: AppScreen): ScreenRef => ({ screen: screen.id, name: screen.name });

/** The live screens and moves seen by runs on `version`, and the live screens not seen on it. */
export function coverageOf(map: AppMap, sightings: readonly Sighting[], version: string): Coverage {
  const on = sightings.filter((s) => s.version === version);
  const runsOn = new Map<string, number>();
  for (const s of on) for (const id of s.screens) runsOn.set(id, (runsOn.get(id) ?? 0) + 1);
  const seen: Coverage['seen'] = [];
  const notSeen: Coverage['notSeen'] = [];
  for (const screen of liveScreens(map).sort((a, b) => idNumber(a.id) - idNumber(b.id))) {
    const runs = runsOn.get(screen.id) ?? 0;
    if (runs > 0) {
      seen.push({ ...ref(screen), runs });
      continue;
    }
    const seenOn = [...new Set(sightings.filter((s) => s.version !== null && s.screens.includes(screen.id)).map((s) => s.version!))].sort();
    notSeen.push({ ...ref(screen), seenOn });
  }
  const moves = liveMoves(map).map(moveKey);
  const movesOn = new Set(on.flatMap((s) => s.moves));
  return {
    version, runs: on.length, seen, notSeen,
    moves: { seen: moves.filter((m) => movesOn.has(m)).length, total: moves.length },
    note: on.length === 0
      ? `No run read was on ${version}, so no screen was seen on it.`
      : `A screen not seen on ${version} was not reached by a run on it, in the runs read. It may still be in the build.`,
  };
}

/** Two builds side by side: what runs on each reached. */
export function diffOf(map: AppMap, sightings: readonly Sighting[], base: string, head: string): BuildDiff {
  const on = (version: string) => sightings.filter((s) => s.version === version);
  const [baseRuns, headRuns] = [on(base), on(head)];
  const screensOf = (runs: Sighting[]) => new Set(runs.flatMap((s) => s.screens));
  const movesOf = (runs: Sighting[]) => new Set(runs.flatMap((s) => s.moves));
  const [baseScreens, headScreens] = [screensOf(baseRuns), screensOf(headRuns)];
  const [baseMoves, headMoves] = [movesOf(baseRuns), movesOf(headRuns)];

  const screens: BuildDiff['screens'] = { onBoth: [], onlyOnHead: [], notSeenOnHead: [] };
  for (const screen of liveScreens(map).sort((a, b) => idNumber(a.id) - idNumber(b.id))) {
    const [b, h] = [baseScreens.has(screen.id), headScreens.has(screen.id)];
    if (b && h) screens.onBoth.push(ref(screen));
    else if (h) screens.onlyOnHead.push(ref(screen));
    else if (b) screens.notSeenOnHead.push(ref(screen));
  }
  const moves: BuildDiff['moves'] = { onBoth: 0, onlyOnHead: [], notSeenOnHead: [] };
  for (const move of liveMoves(map)) {
    const key = moveKey(move);
    const plain = { from: move.from, to: move.to, move: move.move, label: move.label };
    const [b, h] = [baseMoves.has(key), headMoves.has(key)];
    if (b && h) moves.onBoth += 1;
    else if (h) moves.onlyOnHead.push(plain);
    else if (b) moves.notSeenOnHead.push(plain);
  }
  const thin = [baseRuns.length === 0 ? base : null, headRuns.length === 0 ? head : null].filter((v) => v !== null);
  return {
    base: { version: base, runs: baseRuns.length },
    head: { version: head, runs: headRuns.length },
    screens, moves,
    note: thin.length > 0
      ? `No run read was on ${thin.join(' or ')}: compare again after a run on it.`
      : `Not seen on ${head} means no run on ${head} reached it, in the runs read. It may still be in the build.`,
  };
}
