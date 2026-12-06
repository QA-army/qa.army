// A team's app map: every run's screengraph placed on one map per team and app (spec §18), so the
// screens a test visited are the same app screens across runs and builds.
//
// Placement (spec §18.4) takes the run's screens in first-visit order, each by the first rule that holds:
//   1. exact: an app screen already holds its key;
//   2. move: the run reached it by a move (same kind, same label in any case) the map already has
//      from the app screen the move's start was placed on, and the screen there is compatible:
//      packages and nav don't differ, and at least one anchor is shared unless both are layout only;
//   3. anchors: the best app screen by §5's similarity (the stronger basis, then the higher score,
//      ties to the lower id), scored by its Jaccard;
//   4. new: a new screen 'a<n+1>', named as the run screen is.
// - Each key keeps the basis it was made on (the run screen's keyBasis), so an app screen compares as
//   the run screens it was made of: a 'testids' key's anchors as ids, a 'labels' key's as labels, a
//   'shape' key's as shape (R1, R6).
// - The key hashes nav and pkgs too (R5), so an exact match is always the same tab in the same package.
// - Rules 2 and 3 never land on an app screen this run made: the run's grouping kept the two apart (R7).
// - A placed run whose change can't be logged (3 tries) is still placed, and its outcome says so.
// - A merged screen stays, hidden: a key found on it resolves along `mergedInto` to the live screen,
//   for placement and for an old run's page alike.
// - Pure where it can be: placeRun returns a new map and never touches the one it was given, and so do
//   the corrections a person or QA.army-Soldier makes through the routes (mergeScreens, splitScreen, renameScreen).
// The activity body places a run once (its change id is place:<runId>), with a compare-and-set on
// the map's version retried five times, and is best effort like the screengraph: every way it can
// end is an outcome, one log line in the worker, never a thrown error, a changed status or a failed run.
import type { AppMap, AppMapChange, AppMove, AppPlacement, AppScreen, RunAppMap, ScreenBasis, Screengraph, ScreengraphScreen } from '@qa-army-platform/contracts';
import type { Store } from '../store/store.ts';
import type { RunJob } from './engine.ts';
import type { EvidenceStore } from './evidence.ts';
import { type CaptureKeys, currentScreengraph, knownName, readScreengraph, SCREENGRAPH_FILE, similarity } from './screengraph.ts';

export type AppMapOutcome =
  /** `detail` only when the map was written but its `place` change could not be logged. */
  | { placed: true; screens: number; created: number; moves: number; detail?: string }
  | { placed: false; reason: 'no-app' | 'no-graph' | 'already' | 'conflict' | 'failed'; detail: string };

export interface PlacementDecision { runScreen: string; screen: string; how: AppPlacement; score: number | null }

type Basis = Exclude<ScreenBasis, 'continuity'>;

/** Strongest first, as screengraph.ts ranks them. */
const STRENGTH: readonly Basis[] = ['testids', 'labels', 'shape'];
const MAX_ANCHORS = 80;
const TRIES = 5;
export const LOG_TRIES = 3;

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
/** 'a12' → 12, so ids compare as numbers. */
const idNumber = (id: string) => Number(id.slice(1)) || 0;
const byLowerId = (a: AppScreen, b: AppScreen) => idNumber(a.id) - idNumber(b.id);
const stronger = (a: Basis, b: Basis) => (STRENGTH.indexOf(a) <= STRENGTH.indexOf(b) ? a : b);
const moveId = (m: Pick<AppMove, 'from' | 'to' | 'move' | 'label'>) => JSON.stringify([m.from, m.to, m.move, m.label.toLowerCase()]);

/** The live screens of a map: a merged one stays only so old links resolve. */
export function liveScreens(map: AppMap): AppScreen[] {
  return map.screens.filter((screen) => screen.mergedInto === null);
}

/** Anchors as capture keys, by the basis they were made on (R1). */
function keysFrom(parts: Array<{ basis: Basis; anchors: readonly string[] }>, nav: string[], pkgs: string[]): CaptureKeys {
  const of = (basis: Basis) => sorted(parts.filter((p) => p.basis === basis).flatMap((p) => p.anchors));
  return { ids: of('testids'), labels: of('labels'), shape: of('shape'), nav: sorted(nav), pkgs: sorted(pkgs), state: '' };
}

const runKeys = (screen: ScreengraphScreen) => keysFrom([{ basis: screen.keyBasis, anchors: screen.anchors }], screen.nav, screen.pkgs);
const appKeys = (screen: AppScreen) => keysFrom(screen.keys, screen.nav, screen.pkgs);

/** §5 rules 1-2: two screens whose packages, or whose selected tabs, both known, differ are never one. */
const sameSet = (a: readonly string[], b: readonly string[]) => sorted(a).join('\n') === sorted(b).join('\n');
const clash = (a: readonly string[], b: readonly string[]) => a.length > 0 && b.length > 0 && !sameSet(a, b);
/** The app screen's nav or pkgs, filled from the run only where it had none: two that differ keep the app screen's. */
const filled = (app: string[], run: readonly string[]) => (app.length === 0 ? sorted(run) : app);

/** The live screen at the end of a screen's `mergedInto` chain; undefined for a missing link or a loop. */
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

/** The live screen holding a key, and the key as placed: a live holder first, else through its merges. */
function holderOf(map: AppMap, key: string): { screen: AppScreen; placed: AppScreen['keys'][number] } | undefined {
  const holders = map.screens.filter((s) => s.keys.some((k) => k.key === key));
  for (const holder of [...holders.filter((s) => s.mergedInto === null), ...holders.filter((s) => s.mergedInto !== null)]) {
    const screen = resolve(map, holder.id);
    if (screen) return { screen, placed: holder.keys.find((k) => k.key === key)! };
  }
  return undefined;
}

/**
 * Places one run's screens on the map (spec §18.4), returning the map at its next version and how
 * each run screen was placed. Pure: the map it is given is never changed.
 */
export function placeRun(map: AppMap | undefined, graph: Screengraph, ctx: { teamId: string; app: string; at: string }): { map: AppMap; decisions: PlacementDecision[] } {
  const next: AppMap = map
    ? structuredClone(map)
    : { teamId: ctx.teamId, app: ctx.app, version: 0, identity: { algorithm: 'qa-army-tree', version: 1 }, screens: [], moves: [], runs: 0, updatedAt: ctx.at };
  const runId = graph.runId;
  const placedOn = new Map<string, AppScreen>();
  const visited = new Set<string>();
  /** Screens this run made: rules 2 and 3 never place on them. */
  const made = new Set<string>();
  const decisions: PlacementDecision[] = [];

  for (const screen of graph.screens) {
    const keys = runKeys(screen);
    let how: AppPlacement;
    let score: number | null = null;
    let target = holderOf(next, screen.key)?.screen;
    if (target) {
      how = 'exact';
    } else if ((target = byMove(next, graph, screen, keys, placedOn, made))) {
      how = 'move';
    } else {
      const best = byAnchors(next, keys, made);
      if (best) {
        target = best.screen;
        how = 'anchors';
        score = best.score;
      } else {
        how = 'new';
        target = newScreen(next, graph, screen, ctx.at);
        made.add(target.id);
      }
    }

    // The key goes on once: an exact placement already holds it.
    if (how !== 'exact') {
      target.keys.push({ key: screen.key, basis: screen.keyBasis, anchors: [...screen.anchors], how, score, runId, appVersion: graph.scope.appVersion, at: ctx.at, by: null });
    }
    target.anchors = sorted(target.keys.flatMap((k) => k.anchors)).slice(0, MAX_ANCHORS);
    target.basis = target.keys.map((k) => k.basis).reduce(stronger);
    target.nav = filled(target.nav, screen.nav);
    target.pkgs = filled(target.pkgs, screen.pkgs);
    if (!visited.has(target.id)) {
      target.runs += 1;
      visited.add(target.id);
    }
    if (graph.start?.to === screen.id) target.starts += 1;
    target.lastSeen = { runId, at: ctx.at };
    target.example = { runId, shot: screen.example.shot, position: screen.example.position };
    placedOn.set(screen.id, target);
    decisions.push({ runScreen: screen.id, screen: target.id, how, score });
  }

  // The run's moves through the placements: one whose ends are one app screen is a stay; each app move counts the run once.
  const counted = new Set<string>();
  for (const move of graph.moves) {
    const from = placedOn.get(move.from);
    const to = placedOn.get(move.to);
    if (!from || !to || from.id === to.id) continue;
    const entry = { from: from.id, to: to.id, move: move.move, label: move.label };
    const id = moveId(entry);
    if (counted.has(id)) continue;
    counted.add(id);
    const known = next.moves.find((m) => moveId(m) === id);
    if (known) {
      known.runs += 1;
      known.lastRunId = runId;
    } else {
      next.moves.push({ ...entry, runs: 1, firstRunId: runId, firstAt: ctx.at, lastRunId: runId });
    }
  }

  next.version += 1;
  next.runs += 1;
  next.updatedAt = ctx.at;
  return { map: next, decisions };
}

/** Rule 2: the app screen the map's same move leads to from where the run's move started, when it is compatible. */
function byMove(map: AppMap, graph: Screengraph, screen: ScreengraphScreen, keys: CaptureKeys, placedOn: Map<string, AppScreen>, made: Set<string>): AppScreen | undefined {
  const into = graph.moves.filter((m) => m.to === screen.id && placedOn.has(m.from));
  // The move that found the screen first, then the others as the run took them.
  into.sort((a, b) => Number(b.firstVisit) - Number(a.firstVisit));
  const shapeOnly = screen.keyBasis === 'shape';
  for (const move of into) {
    const from = placedOn.get(move.from)!.id;
    const label = move.label.toLowerCase();
    const targets = map.moves
      .filter((m) => m.from === from && m.move === move.move && m.label.toLowerCase() === label)
      .map((m) => resolve(map, m.to))
      .filter((s): s is AppScreen => s !== undefined && s.id !== from && !made.has(s.id))
      .sort(byLowerId);
    for (const target of targets) {
      if (clash(keys.pkgs, target.pkgs) || clash(keys.nav, target.nav)) continue;
      const shared = screen.anchors.some((anchor) => target.anchors.includes(anchor));
      if (shared || (shapeOnly && target.basis === 'shape')) return target;
    }
  }
  return undefined;
}

/** Rule 3: the best live screen by similarity, the stronger basis first, then the score, ties to the lower id. */
function byAnchors(map: AppMap, keys: CaptureKeys, made: Set<string>): { screen: AppScreen; score: number } | undefined {
  let best: { screen: AppScreen; basis: Basis; score: number } | undefined;
  for (const screen of liveScreens(map).sort(byLowerId)) {
    if (made.has(screen.id)) continue;
    const match = similarity(keys, appKeys(screen));
    if (!match) continue;
    const wins = !best || STRENGTH.indexOf(match.basis) < STRENGTH.indexOf(best.basis) || (match.basis === best.basis && match.score > best.score);
    if (wins) best = { screen, ...match };
  }
  return best && { screen: best.screen, score: best.score };
}

/** Rule 4: a new screen 'a<n+1>', never a reused id; a known name wins, else the run screen's step name. */
function newScreen(map: AppMap, graph: Screengraph, screen: ScreengraphScreen, at: string): AppScreen {
  const id = `a${map.screens.reduce((n, s) => Math.max(n, idNumber(s.id)), 0) + 1}`;
  const known = screen.nameFrom === 'known' ? screen.name : knownName(screen.anchors);
  const created: AppScreen = {
    id, name: known ?? screen.name, nameFrom: known === null ? 'step' : 'known', basis: screen.keyBasis,
    keys: [], anchors: [], nav: [], pkgs: [],
    example: { runId: graph.runId, shot: screen.example.shot, position: screen.example.position },
    firstSeen: { runId: graph.runId, at }, lastSeen: { runId: graph.runId, at },
    runs: 0, starts: 0, mergedInto: null,
  };
  map.screens.push(created);
  return created;
}

/**
 * Where each of a run's screens sits on the map: the live screen holding its key (through any
 * merges since), with how that key was placed; null for a key the map doesn't hold.
 */
export function placementsOf(map: AppMap, graph: Screengraph): RunAppMap['placements'] {
  const placements: RunAppMap['placements'] = {};
  /** Keys this run has already reported: a later screen of the same key was placed exact. */
  const reported = new Set<string>();
  for (const screen of graph.screens) {
    const found = holderOf(map, screen.key);
    // This run's placement: a key another run brought, or one this run already placed, was an exact match.
    const own = found?.placed.runId === graph.runId && !reported.has(screen.key);
    reported.add(screen.key);
    placements[screen.id] = found ? { screen: found.screen.id, how: own ? found.placed.how : 'exact', score: own ? found.placed.score : null } : null;
  }
  return placements;
}

/** The live screen with this id, or undefined for an unknown or merged one. */
const liveScreen = (map: AppMap, id: string) => map.screens.find((s) => s.id === id && s.mergedInto === null);

/** A screen's anchors and basis again from the keys it holds now. */
function recompute(screen: AppScreen): void {
  screen.anchors = sorted(screen.keys.flatMap((k) => k.anchors)).slice(0, MAX_ANCHORS);
  if (screen.keys.length > 0) screen.basis = screen.keys.map((k) => k.basis).reduce(stronger);
}

/**
 * Merges `from` into `into` (spec §18.5): from's keys move to into, runs and starts are summed, and
 * the later sighting's example and lastSeen win. Moves are rewired: one that becomes a stay is dropped,
 * and two that become the same move are one, their runs summed, first seen at the earlier. `from`
 * stays, hidden, with `mergedInto` set, so old links resolve. A refusal is a word; pure.
 */
export function mergeScreens(map: AppMap, from: string, into: string): AppMap | 'unknown' | 'same' | 'merged' {
  const found = [from, into].map((id) => map.screens.find((s) => s.id === id));
  if (found.some((s) => s === undefined)) return 'unknown';
  if (found.some((s) => s!.mergedInto !== null)) return 'merged';
  if (from === into) return 'same';
  const next = structuredClone(map);
  const source = liveScreen(next, from)!;
  const target = liveScreen(next, into)!;
  target.keys.push(...source.keys);
  source.keys = [];
  recompute(target);
  // Kept as into's where both are known: two that differ are never unioned (R5).
  target.nav = filled(target.nav, source.nav);
  target.pkgs = filled(target.pkgs, source.pkgs);
  target.runs += source.runs;
  target.starts += source.starts;
  if (source.firstSeen.at < target.firstSeen.at) target.firstSeen = source.firstSeen;
  if (source.lastSeen.at > target.lastSeen.at) {
    target.lastSeen = source.lastSeen;
    target.example = source.example;
  }
  source.mergedInto = into;

  const moves: AppMove[] = [];
  for (const move of next.moves) {
    const rewired = { ...move, from: move.from === from ? into : move.from, to: move.to === from ? into : move.to };
    if (rewired.from === rewired.to) continue;
    const same = moves.find((m) => moveId(m) === moveId(rewired));
    if (!same) {
      moves.push(rewired);
      continue;
    }
    same.runs += rewired.runs;
    if (rewired.firstAt < same.firstAt) Object.assign(same, { firstAt: rewired.firstAt, firstRunId: rewired.firstRunId });
  }
  next.moves = moves;
  next.version += 1;
  return next;
}

/**
 * Splits the named keys off a live screen onto a new one, '<name> (split)' (spec §18.5). Both screens'
 * anchors and basis come again from their keys. The original keeps its runs and starts; the new one
 * starts at 0 starts, counts the runs its keys came from, and shows the original's example until a run
 * is placed on it. Moves stay on the original, since moves aren't kept per key. A refusal is a word; pure.
 */
export function splitScreen(map: AppMap, screen: string, keys: string[]): AppMap | 'unknown' | 'empty' | 'all' | 'not-its-key' {
  const original = liveScreen(map, screen);
  if (!original) return 'unknown';
  const named = new Set(keys);
  if (named.size === 0) return 'empty';
  if ([...named].some((key) => !original.keys.some((k) => k.key === key))) return 'not-its-key';
  if (named.size === original.keys.length) return 'all';
  const next = structuredClone(map);
  const kept = liveScreen(next, screen)!;
  const moved = kept.keys.filter((k) => named.has(k.key));
  kept.keys = kept.keys.filter((k) => !named.has(k.key));
  recompute(kept);
  const byAt = [...moved].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const id = `a${next.screens.reduce((n, s) => Math.max(n, idNumber(s.id)), 0) + 1}`;
  const made: AppScreen = {
    id, name: `${kept.name} (split)`, nameFrom: 'manual', basis: kept.basis,
    keys: moved, anchors: [], nav: [...kept.nav], pkgs: [...kept.pkgs],
    // A key keeps no screenshot of its own: the original's example stands in until a run is placed on it.
    example: { ...kept.example },
    firstSeen: { runId: byAt[0]!.runId, at: byAt[0]!.at }, lastSeen: { runId: byAt.at(-1)!.runId, at: byAt.at(-1)!.at },
    runs: new Set(moved.map((k) => k.runId)).size, starts: 0, mergedInto: null,
  };
  recompute(made);
  next.screens.push(made);
  next.version += 1;
  return next;
}

/** Names a live screen by hand: `nameFrom: 'manual'`. The route checks the name (1-60 characters, one line). Pure. */
export function renameScreen(map: AppMap, screen: string, name: string): AppMap | 'unknown' {
  if (!liveScreen(map, screen)) return 'unknown';
  const next = structuredClone(map);
  Object.assign(liveScreen(next, screen)!, { name, nameFrom: 'manual' });
  next.version += 1;
  return next;
}

/** Why it failed, in one short line. */
function why(error: unknown): string {
  const e = (error ?? {}) as { name?: string; code?: string };
  if (e.name === 'AbortError' || e.code === 'ABORT_ERR') return 'cancelled';
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, ' ').slice(0, 200);
}

/**
 * Places the run's current screengraph on its team's map of its app (spec §18.4 steps 1-5). Never
 * throws: every way it can end is an outcome. A run with no graph or no app is left off the map, and
 * a run already placed is never placed again.
 */
export async function makeAppMapPlacement({ store, evidence }: { store: Store; evidence: EvidenceStore }, job: RunJob, signal?: AbortSignal): Promise<AppMapOutcome> {
  const { teamId, runId } = job;
  try {
    // The app is the graph's scope, so the graph is read first.
    if (!currentScreengraph(await evidence.list(teamId, runId))) return { placed: false, reason: 'no-graph', detail: 'the run keeps no current screengraph' };
    let stored: Awaited<ReturnType<EvidenceStore['get']>>;
    try {
      stored = await evidence.get(teamId, runId, SCREENGRAPH_FILE);
    } catch (error) {
      return { placed: false, reason: 'no-graph', detail: `${SCREENGRAPH_FILE} could not be read: ${why(error)}` };
    }
    const graph = readScreengraph(stored ? Buffer.from(stored.bytes).toString('utf8') : null);
    if (!graph) return { placed: false, reason: 'no-graph', detail: `${SCREENGRAPH_FILE} is ${stored ? 'not a screengraph' : 'missing'}` };
    const app = graph.scope.app;
    if (!app) return { placed: false, reason: 'no-app', detail: 'the run names no app' };
    const changeId = `place:${runId}`;
    if (await store.getAppMapChange(teamId, app, changeId)) return { placed: false, reason: 'already', detail: `${changeId} is in the change log` };

    const at = new Date().toISOString();
    for (let tries = 0; tries < TRIES; tries += 1) {
      signal?.throwIfAborted();
      const map = await store.getAppMap(teamId, app);
      const placed = placeRun(map, graph, { teamId, app, at });
      if (!(await store.putAppMap(placed.map, map ? map.version : null))) continue;
      const change: AppMapChange = { id: changeId, at, kind: 'place', by: 'placement', reason: null, runId, detail: { decisions: placed.decisions } };
      const missing = await logChange(store, teamId, app, change);
      const moves = new Set(graph.moves.flatMap((m) => {
        const from = placed.decisions.find((d) => d.runScreen === m.from)?.screen;
        const to = placed.decisions.find((d) => d.runScreen === m.to)?.screen;
        return from && to && from !== to ? [moveId({ from, to, move: m.move, label: m.label })] : [];
      }));
      const outcome = { placed: true as const, screens: placed.decisions.length, created: placed.decisions.filter((d) => d.how === 'new').length, moves: moves.size };
      return missing === null ? outcome : { ...outcome, detail: `the change log is missing ${changeId} after ${LOG_TRIES} tries (${missing})` };
    }
    return { placed: false, reason: 'conflict', detail: `lost the race for the map ${TRIES} times in a row` };
  } catch (error) {
    return { placed: false, reason: 'failed', detail: why(error) };
  }
}

/**
 * Logs a change to the map, a placement's or a correction's, up to 3 tries: null once it is logged, else
 * why the last try failed. The map is already written by then, so a change that can't be logged never
 * undoes the write.
 */
export async function logChange(store: Store, teamId: string, app: string, change: AppMapChange): Promise<string | null> {
  let last = '';
  for (let tries = 0; tries < LOG_TRIES; tries += 1) {
    try {
      if (await store.addAppMapChange(teamId, app, change)) return null;
      last = 'it was refused';
    } catch (error) {
      last = why(error);
    }
  }
  return last;
}

/** The outcome as the worker's one log line. */
export function appMapWords(runId: string, outcome: AppMapOutcome): string {
  const n = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
  if (outcome.placed) return `run ${runId}: placed on the app map (${n(outcome.screens, 'screen')}, ${outcome.created} new; ${n(outcome.moves, 'move')})${outcome.detail ? `, but ${outcome.detail}` : ''}`;
  return `run ${runId}: not placed on the app map (${outcome.reason}: ${outcome.detail}); the run is unchanged`;
}
