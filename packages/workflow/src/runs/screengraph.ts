// A run's Screengraph: its element-tree captures (screens.json) grouped into screens, so the run
// page can draw the screens a test visited and, later, place each one on its team's app map.
//
// Identity (spec §5) is chrome over content:
//   - app element ids outside scrolling lists come first ("account button", "arcade-list"), because
//     tile names, balances, "2X" badges and hero_component change on an unchanged lobby;
//   - then short control labels ("skip for now"), for screens with few ids;
//   - then the layout's shape, for thin trees (a WebView or canvas game);
//   - then scroll continuity: a swipe that matches nothing stays on its screen, because the same
//     list at two offsets shares almost nothing.
//   Different packages or different selected tabs always split.
// - Pure and deterministic: the same captures give the same screens, ids and keys, whatever the
//   order of sibling nodes (every key set is sorted).
// - Every screen gets a cross-run key (k1-/k1w-) from what most of its members hold; its name is
//   presentation only (IDENTITY.names) and never part of identity.
//
// The graph (spec §6), once the run is over and before its manifest, modelled on device-logs.ts:
//   - consecutive tracked captures on one screen are a stay (a badge count, never a loop); on two
//     screens, a move, stored per action and labelled with the landing capture's step, because the
//     read after step n shows step n's result;
//   - untracked captures (no tree) are counted on the move that bridges them, and listed in coverage;
//   - built only from steps.json and the screens.json it names, both read through their sha256: the
//     graph never uses unverified input, and says which inputs it had.
// - Best effort, like the device log: every way it can end is an outcome, one log line in the
//   worker, never a thrown error, a changed status or a failed run.
import { createHash } from 'node:crypto';
import type { ScreenBasis, ScreenMissing, ScreenMove, Screengraph, ScreengraphMove, ScreengraphScreen, ScreensFile } from '@qa-army-platform/contracts';
import type { RunRecord, Store } from '../store/store.ts';
import type { TreeNode } from './e2e/screen-tree.ts';
import type { RunJob } from './engine.ts';
import type { EvidenceItem, EvidenceStore } from './evidence.ts';
import { readStoredSteps, STEPS_FILE, type StoredSteps } from './steps.ts';

/** The identity rules a screengraph was built with; any retune after deploy bumps `version`. */
export const IDENTITY = { algorithm: 'qa-army-tree', version: 1, names: 1 } as const;
export const RULES = {
  flicker: ['hero_component'], // seen appearing and vanishing on one unchanged lobby
  strongIds: 3, idMatch: 0.6, // basis 'testids'
  minKeys: 2, keyMatch: 0.5, // basis 'labels' (ids ∪ labels)
  shapeMatch: 0.8, // basis 'shape' (thin trees)
  labelMax: 40, depthMax: 12, linkage: 5,
} as const;

/** What one capture is recognised by, every list sorted and distinct. */
export interface CaptureKeys {
  ids: string[];
  labels: string[];
  /** Labels of selected nodes: the tab or category the screen is on. */
  nav: string[];
  pkgs: string[];
  shape: string[];
  /** Reserved for v1 variants (Next disabled vs enabled): 12 hex of the keys plus the anchors' d/k flags. */
  state: string;
}

/** One screen of a run: its members are capture positions in screens.json, in capture order. */
export interface GroupedScreen {
  id: string;
  members: number[];
  basis: ScreenBasis;
  key: string;
  /** The basis the key was made on: its identity joins only, so never continuity. */
  keyBasis: Basis;
  anchors: string[];
  nav: string[];
  pkgs: string[];
  name: string;
  nameFrom: 'known' | 'step';
}

type Basis = Exclude<ScreenBasis, 'continuity'>;

// screens.json's node tuple (contracts) and the parser's TreeNode are one shape, so a capture's nodes
// go to keysOf as they are: this stops compiling if either side changes without the other.
type ContractNode = NonNullable<ScreensFile['captures'][number]['nodes']>[number];
export const NODE_SHAPES_AGREE: [ContractNode, TreeNode] extends [TreeNode, ContractNode] ? true : never = true;

const NOT_A_LABEL = /[0-9$£€@•]/;
/** A heading or control that greets the user by name ("Hey Alex!"): never a label, own or borrowed. */
const GREETING = /^(hey|hi|hello|welcome)\b/i;
const SYSTEM_UI = 'com.android.systemui';
/** Strongest first: a screen's basis is the weakest of its joins. */
const STRENGTH: readonly ScreenBasis[] = ['testids', 'labels', 'shape', 'continuity'];
const MAX_ANCHORS = 40;
const MAX_STEP_NAME = 32;

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** An app element id as a key: android:id/* dropped, `<pkg>:id/` stripped, lowercased, digit runs as #; '' when it is no key. */
function idKey(raw: string): string {
  if (raw === '' || raw.startsWith('android:id/')) return '';
  return raw.replace(/^[^\s:/]+:id\//, '').toLowerCase().replace(/\d+/g, '#').trim();
}

/** A node that comes and goes on an unchanged screen: it and everything in it are content. */
const flickers = (node: TreeNode) => (RULES.flicker as readonly string[]).includes(idKey(node[2]));

/** A label as a key: lowercased, whitespace collapsed, 2-40 characters with no digits, money or @, never a greeting; '' otherwise. */
function labelKey(raw: string): string {
  const label = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  return label.length >= 2 && label.length <= RULES.labelMax && !NOT_A_LABEL.test(label) && !GREETING.test(label) ? label : '';
}

const secret = (node: TreeNode) => node[6].includes('p') || node[6].includes('e');

/**
 * A node's label: its name, else its text, else one borrowed from a direct child; never a
 * password's or a field's, and never a greeting (labelKey): "Hey Alex!" must not make the first name
 * a key. A borrowed label is the sorted-first child label that qualifies, so it does not depend on
 * child order.
 */
function labelOf(nodes: readonly TreeNode[], at: number): string {
  const node = nodes[at]!;
  if (secret(node)) return '';
  const own = node[3] || node[4];
  if (own !== '') return labelKey(own);
  const lent: string[] = [];
  for (let next = at + 1; next < nodes.length && nodes[next]![0] > node[0]; next += 1) {
    const child = nodes[next]!;
    if (child[0] !== node[0] + 1 || secret(child) || flickers(child)) continue;
    const text = child[3] || child[4];
    const label = labelKey(text);
    if (label !== '') lent.push(label);
  }
  return lent.sort()[0] ?? '';
}

export function keysOf(nodes: TreeNode[]): CaptureKeys {
  const ids = new Set<string>();
  const labels = new Set<string>();
  const nav = new Set<string>();
  const pkgs = new Set<string>();
  const shape = new Set<string>();
  const flags = new Set<string>();
  // The open ancestors of the current node: their depth, whether they are in or are a list, whether
  // they are flicker, and their package.
  const stack: Array<{ depth: number; list: boolean; flicker: boolean; pkg: string }> = [];

  nodes.forEach((node, at) => {
    const [depth, cls, rawId, , , , nodeFlags, ownPkg] = node;
    while (stack.length > 0 && stack[stack.length - 1]!.depth >= depth) stack.pop();
    const parent = stack[stack.length - 1];
    const inList = parent?.list === true;
    const flicker = parent?.flicker === true || flickers(node);
    const pkg = ownPkg || parent?.pkg || '';
    stack.push({ depth, list: inList || nodeFlags.includes('s'), flicker, pkg });

    if (pkg !== '' && pkg !== SYSTEM_UI) pkgs.add(pkg);
    // A flicker node is skipped whole, like a list's items but without even its own id.
    if (flicker) return;
    if (nodeFlags.includes('x')) {
      const selected = labelOf(nodes, at);
      if (selected !== '') nav.add(selected);
    }
    // Lazy lists compose only their visible items: inside one, only the container's own id counts.
    if (inList) return;
    shape.add(`${Math.min(depth, RULES.depthMax)}:${cls}`);
    const anchors: string[] = [];
    const id = idKey(rawId);
    if (id !== '') {
      anchors.push(id);
      ids.add(id);
    }
    const label = nodeFlags.includes('c') ? labelOf(nodes, at) : '';
    if (label !== '') {
      anchors.push(label);
      labels.add(label);
    }
    const marks = nodeFlags.replace(/[^dk]/g, '');
    if (marks !== '') for (const anchor of anchors) flags.add(`${anchor}\u0000${marks}`);
  });

  return {
    ids: sorted(ids),
    labels: sorted(labels),
    nav: sorted(nav),
    pkgs: sorted(pkgs),
    shape: sorted(shape),
    state: sha256(sorted([...ids, ...labels, ...nav, ...flags]).join('\n')).slice(0, 12),
  };
}

/** |a ∩ b| / |a ∪ b| of two sorted, distinct lists; 0 when both are empty. */
function jaccard(a: readonly string[], b: readonly string[]): number {
  const left = new Set(a);
  const shared = b.filter((value) => left.has(value)).length;
  const union = left.size + b.length - shared;
  return union === 0 ? 0 : shared / union;
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value, at) => value === b[at]);
const idsAndLabels = (keys: CaptureKeys) => sorted([...keys.ids, ...keys.labels]);

/** Whether two captures are one screen: the basis and score that say so, or null for different screens (spec §5 rules 1-6). */
export function similarity(a: CaptureKeys, b: CaptureKeys): { basis: Basis; score: number } | null {
  if (a.pkgs.length > 0 && b.pkgs.length > 0 && !sameSet(a.pkgs, b.pkgs)) return null;
  if (a.nav.length > 0 && b.nav.length > 0 && !sameSet(a.nav, b.nav)) return null;
  // Two rich id sets that disagree are different screens: there is no fallback to labels.
  if (a.ids.length >= RULES.strongIds && b.ids.length >= RULES.strongIds) {
    const score = jaccard(a.ids, b.ids);
    return score >= RULES.idMatch ? { basis: 'testids', score } : null;
  }
  const left = idsAndLabels(a);
  const right = idsAndLabels(b);
  if (left.length >= RULES.minKeys && right.length >= RULES.minKeys) {
    const score = jaccard(left, right);
    return score >= RULES.keyMatch ? { basis: 'labels', score } : null;
  }
  if (left.length < RULES.minKeys && right.length < RULES.minKeys) {
    const score = jaccard(a.shape, b.shape);
    return score >= RULES.shapeMatch ? { basis: 'shape', score } : null;
  }
  return null;
}

/** The basis a lone capture would match on: what its first member brings to a screen. */
function basisOf(keys: CaptureKeys): Basis {
  if (keys.ids.length >= RULES.strongIds) return 'testids';
  return idsAndLabels(keys).length >= RULES.minKeys ? 'labels' : 'shape';
}

/** A stronger basis wins outright; on the same basis, the higher score. */
const better = (a: { basis: Basis; score: number }, b: { basis: Basis; score: number }) =>
  STRENGTH.indexOf(a.basis) < STRENGTH.indexOf(b.basis) || (a.basis === b.basis && a.score > b.score);
const weaker = (a: ScreenBasis, b: ScreenBasis) => (STRENGTH.indexOf(a) >= STRENGTH.indexOf(b) ? a : b);

/**
 * The cross-run key the app map matches on: 'k1-' (ids, labels) or 'k1w-' (shape) plus 16 hex of the
 * basis, the core, the nav and the pkgs, each sorted. The same core on another tab or in another
 * package is another screen (§5 rules 1-2), so it is another key.
 */
export function screenKey(basis: Basis, core: readonly string[], nav: readonly string[], pkgs: readonly string[]): string {
  return `${basis === 'shape' ? 'k1w-' : 'k1-'}${sha256(JSON.stringify([basis, sorted(core), sorted(nav), sorted(pkgs)])).slice(0, 16)}`;
}

/** A screen's name from its anchors (spec §5 Names), or null for "After “<step>”". */
export function knownName(anchors: string[]): string | null {
  const has = (anchor: string) => anchors.includes(anchor);
  if (has('email address text') && has('next button')) return 'Login: email';
  if (has('mfa code text')) return 'Passcode';
  if (has('arcade-list') || has('arcade search bar') || has('c#_arcade_lobby_screen')) return 'Lobby';
  if (has('close button') && has('header deposit button')) return 'In game';
  if (has('stat-family')) return 'Game info';
  if (has('debug tools activity')) return 'Debug tools';
  return null;
}

/** "After “<title>”", the title cut so the whole name stays within 32 characters; "Screen <n>" without a title. */
function stepName(title: string, id: string): string {
  const room = MAX_STEP_NAME - 'After “”'.length;
  const words = title.replace(/\s+/g, ' ').trim();
  if (words === '') return `Screen ${id.slice(1)}`;
  const cut = [...words].length <= room ? words : `${[...words].slice(0, room - 1).join('').trimEnd()}…`;
  return `After “${cut}”`;
}

/** A screen while captures are assigned: its members' keys, and the bases it was joined by. */
interface Building {
  id: string;
  members: number[];
  keys: CaptureKeys[];
  /** Members that joined by identity (the first, then every match): linkage and the key's core use only these. */
  identity: CaptureKeys[];
  basis: ScreenBasis;
  keyBasis: Basis;
  title: string;
}

/**
 * Groups one run's captures into screens, in capture order. A capture without a tree is untracked
 * (screenOf null). Otherwise it joins the best screen it matches: against each screen's first 5
 * identity members (never a continuity one), the strongest basis wins, then the higher score, and
 * ties go to the earlier screen. Else a swipe stays on the previous screen as continuity, else it
 * starts a new screen 's<n>'.
 */
export function groupCaptures(captures: ScreensFile['captures']): { screens: GroupedScreen[]; screenOf: Array<string | null> } {
  const building: Building[] = [];
  const screenOf: Array<string | null> = [];
  let previous: Building | undefined;

  captures.forEach((capture, at) => {
    if (capture.nodes === null) {
      screenOf.push(null);
      return;
    }
    const keys = keysOf(capture.nodes);
    // Screens are tried in first-visit order and only a better match replaces the best: ties stay earlier.
    let best: { screen: Building; basis: Basis; score: number } | undefined;
    for (const screen of building) {
      for (const member of screen.identity.slice(0, RULES.linkage)) {
        const match = similarity(member, keys);
        if (match !== null && (best === undefined || better(match, best))) best = { screen, ...match };
      }
    }

    let screen: Building;
    if (best !== undefined) {
      screen = best.screen;
      screen.basis = weaker(screen.basis, best.basis);
      screen.keyBasis = weaker(screen.keyBasis, best.basis) as Basis;
      screen.identity.push(keys);
    } else if (capture.move === 'swipe' && previous !== undefined) {
      // The same list at another offset: nothing matches, so it stays where the swipe started.
      screen = previous;
      screen.basis = weaker(screen.basis, 'continuity');
    } else {
      const basis = basisOf(keys);
      screen = { id: `s${building.length + 1}`, members: [], keys: [], identity: [keys], basis, keyBasis: basis, title: capture.title };
      building.push(screen);
    }
    screen.members.push(at);
    screen.keys.push(keys);
    screenOf.push(screen.id);
    previous = screen;
  });

  return { screens: building.map(finish), screenOf };
}

/** A built screen: its core (what at least half its identity members hold), key, anchors and name. */
function finish(screen: Building): GroupedScreen {
  const entries = (keys: CaptureKeys) => (screen.keyBasis === 'shape' ? keys.shape : idsAndLabels(keys));
  const counts = new Map<string, number>();
  for (const keys of screen.identity) for (const entry of entries(keys)) counts.set(entry, (counts.get(entry) ?? 0) + 1);
  const core = sorted([...counts].filter(([, count]) => count * 2 >= screen.identity.length).map(([entry]) => entry));
  const anchors = core.slice(0, MAX_ANCHORS);
  // The whole core, so a naming id sorted past the 40 anchors still names the screen.
  const known = knownName(core);
  const nav = sorted(screen.keys.flatMap((keys) => keys.nav));
  const pkgs = sorted(screen.keys.flatMap((keys) => keys.pkgs));
  return {
    id: screen.id,
    members: screen.members,
    basis: screen.basis,
    key: screenKey(screen.keyBasis, core, nav, pkgs),
    keyBasis: screen.keyBasis,
    anchors,
    nav,
    pkgs,
    name: known ?? stepName(screen.title, screen.id),
    nameFrom: known === null ? 'step' : 'known',
  };
}

// ---- The per-run graph (spec §6) ----

export const SCREENGRAPH_FILE = 'screengraph.json';

export type ScreengraphOutcome =
  | { kept: true; screens: number; moves: number; tracked: number; captures: number }
  | { kept: false; reason: 'no-steps' | 'no-trees' | 'current' | 'failed'; detail: string };

type Capture = ScreensFile['captures'][number];
type Stop = NonNullable<Screengraph['coverage']['stopped']>['reason'];

const KEY_BASES: readonly Basis[] = ['testids', 'labels', 'shape'];
const MOVES: readonly ScreenMove[] = ['act', 'relaunch', 'swipe', 'login', 'assert'];
const MISSING: readonly ScreenMissing[] = ['timeout', 'slow-stop', 'budget', 'failed', 'too-big', 'not-text', 'unreadable'];
/** The reasons a read was never taken because reads had stopped for the run (e2e/mobile/lib/screen-tree.ts). */
const STOPS: readonly Stop[] = ['timeout', 'slow-stop', 'budget'];

const words = (title: string) => title.replace(/\s+/g, ' ').trim();
const msOf = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};
type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {});
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/**
 * Where reads stopped: the first capture left unread because of it. A timeout stops at its own read
 * and gives its time; a slow-stop names the read before it as the one that took too long (its time);
 * a spent budget has no one read to blame. Null when reads never stopped.
 */
function stoppedOf(captures: readonly Capture[]): Screengraph['coverage']['stopped'] {
  const at = captures.findIndex((c) => STOPS.includes(c.missing as Stop));
  if (at < 0) return null;
  const first = captures[at]!;
  const reason = first.missing as Stop;
  const slow = reason === 'slow-stop' ? captures[at - 1] : undefined;
  const ms = reason === 'timeout' ? first.readMs : slow && !STOPS.includes(slow.missing as Stop) ? slow.readMs : null;
  return { position: first.position, planStep: first.planStep, reason, ms: Number.isFinite(ms) ? ms : null };
}

/** The app a run tested: its build's app, else the package most of its screens are in (ties: the first by name). */
export function scopeOf(run: RunRecord, screens: readonly Pick<GroupedScreen, 'pkgs'>[]): Screengraph['scope'] {
  const build = fields(run.input.build);
  const device = fields(run.input.device);
  const counts = new Map<string, number>();
  for (const screen of screens) for (const pkg of screen.pkgs) counts.set(pkg, (counts.get(pkg) ?? 0) + 1);
  const common = [...counts].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1))[0]?.[0] ?? null;
  const targetPlatform = (['android', 'web', 'ios', 'desktop'].includes(String(run.input?.platform ?? ''))
    ? String(run.input.platform)
    : text(build.app) ? 'android' : 'web') as Screengraph['scope']['platform'];
  return {
    platform: targetPlatform,
    app: text(build.app) ?? common ?? text(run.input?.targetUrl),
    appVersion: text(build.displayVersion),
    build: text(build.buildVersion),
    device: text(device.name),
    os: text(device.os),
  };
}

/** One run's screengraph from its steps and screen reads (spec §6 step 5). Pure: the same input gives the same graph. */
export function screengraphOf(input: { run: RunRecord; steps: StoredSteps; screens: ScreensFile; inputs: Array<{ name: string; sha256: string }>; builtAt: string }): Screengraph {
  const { run, steps, screens: file, inputs, builtAt } = input;
  const captures = file.captures;
  const { screens: grouped, screenOf } = groupCaptures(captures);

  const moves = new Map<string, ScreengraphMove>();
  const stays = new Map<string, number>();
  const seen = new Set<string>();
  let previous: { capture: Capture; screen: string } | undefined;
  let untracked = 0;
  let start: Screengraph['start'] = null;
  for (const [at, capture] of captures.entries()) {
    const screen = screenOf[at];
    if (screen === null || screen === undefined) {
      untracked += 1;
      continue;
    }
    if (!previous) {
      // The steps that got the phone to its first screen read: everything up to and including that read.
      const before = captures.slice(0, at + 1);
      start = { to: screen, positions: before.map((c) => c.position), planSteps: [...new Set(before.map((c) => c.planStep))].sort((a, b) => a - b), label: words(capture.title) };
    } else if (previous.screen === screen) {
      stays.set(screen, (stays.get(screen) ?? 0) + 1);
    } else {
      const label = words(capture.title);
      // The key's label is normalised (any case, any spacing); the label shown is the first title as written.
      const key = `${previous.screen}->${screen}|${capture.move}|${label.toLowerCase()}`;
      const move = moves.get(key) ?? { key, from: previous.screen, to: screen, move: capture.move, label, firstVisit: false, taken: [] };
      // The move that found its screen: each screen but the start's is found exactly once.
      if (!seen.has(screen)) move.firstVisit = true;
      move.taken.push({
        index: capture.index, position: capture.position, planStep: capture.planStep, shot: capture.shot, untracked,
        window: { fromMs: msOf(previous.capture.capturedAt), toMs: msOf(capture.capturedAt) },
      });
      moves.set(key, move);
    }
    seen.add(screen);
    previous = { capture, screen };
    untracked = 0;
  }

  // The last FAILED row is the step the verdict failed at: a wait that timed out before its assert fails first.
  const failed = steps.steps.filter((row) => row.status === 'FAILED').at(-1);
  const end: Screengraph['end'] = previous
    ? { from: previous.screen, failed: failed !== undefined, position: failed?.position ?? null, title: failed?.title ?? null, shot: failed ? (failed.failureScreenshot ?? failed.screenshot) : null }
    : null;
  const entry = start?.to;

  const screens: ScreengraphScreen[] = grouped.map((screen) => {
    const members = screen.members.map((at) => captures[at]!);
    const first = members[0]!;
    return {
      id: screen.id, key: screen.key, keyBasis: screen.keyBasis, anchors: screen.anchors, nav: screen.nav, pkgs: screen.pkgs, basis: screen.basis,
      name: screen.name, nameFrom: screen.nameFrom,
      example: { shot: first.shot, position: first.position },
      visits: members.map((c) => ({ index: c.index, position: c.position, planStep: c.planStep, title: c.title, shot: c.shot, state: keysOf(c.nodes!).state })),
      stays: stays.get(screen.id) ?? 0,
      setupOnly: members.every((c) => c.setup),
      landmarks: { entry: screen.id === entry, terminal: screen.id === end?.from },
    };
  });

  return {
    version: 1,
    runId: run.id,
    projectId: run.projectId ?? null,
    testId: run.testId ?? null,
    identity: { ...IDENTITY },
    scope: scopeOf(run, grouped),
    coverage: {
      captures: captures.length,
      tracked: captures.filter((c) => c.nodes !== null).length,
      missing: captures.filter((c) => c.nodes === null).map((c) => ({ position: c.position, planStep: c.planStep, title: c.title, why: c.missing ?? 'unreadable' })),
      stopped: stoppedOf(captures),
    },
    screens,
    moves: [...moves.values()],
    start,
    end,
    inputs,
    builtAt,
  };
}

const isInt = (value: unknown) => Number.isSafeInteger(value);
const isStrings = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === 'string');

function isNode(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 8) return false;
  const [depth, cls, id, name, label, bounds, flags, pkg] = value as unknown[];
  return (
    isInt(depth) && typeof cls === 'string' && typeof id === 'string' && typeof name === 'string' && typeof label === 'string' &&
    (bounds === null || (Array.isArray(bounds) && bounds.length === 4 && bounds.every((n) => typeof n === 'number'))) &&
    typeof flags === 'string' && typeof pkg === 'string'
  );
}

function isCapture(value: unknown): value is Capture {
  const c = fields(value);
  return (
    isInt(c.index) && isInt(c.position) && isInt(c.planStep) && typeof c.shot === 'string' && typeof c.title === 'string' &&
    MOVES.includes(c.move as ScreenMove) && typeof c.setup === 'boolean' && typeof c.capturedAt === 'string' && typeof c.readMs === 'number' &&
    (c.missing === undefined || MISSING.includes(c.missing as ScreenMissing)) &&
    (c.nodes === null || (Array.isArray(c.nodes) && c.nodes.every(isNode)))
  );
}

/** screens.json as kept, or null when it isn't one in every capture: a damaged read is never half used. */
export function readScreensFile(text: string): ScreensFile | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const file = fields(value);
  if (file.version !== 1 || !Array.isArray(file.captures) || !file.captures.every(isCapture)) return null;
  return value as ScreensFile;
}

function isVisit(value: unknown): boolean {
  const v = fields(value);
  return isInt(v.index) && isInt(v.position) && isInt(v.planStep) && typeof v.title === 'string' && typeof v.shot === 'string' && typeof v.state === 'string';
}

function isScreen(value: unknown): boolean {
  const s = fields(value);
  const example = fields(s.example);
  const landmarks = fields(s.landmarks);
  return (
    typeof s.id === 'string' && typeof s.key === 'string' && KEY_BASES.includes(s.keyBasis as Basis) && isStrings(s.anchors) && isStrings(s.nav) && isStrings(s.pkgs) &&
    STRENGTH.includes(s.basis as ScreenBasis) && typeof s.name === 'string' && typeof example.shot === 'string' && isInt(example.position) &&
    Array.isArray(s.visits) && s.visits.every(isVisit) && isInt(s.stays) && typeof s.setupOnly === 'boolean' &&
    typeof landmarks.entry === 'boolean' && typeof landmarks.terminal === 'boolean'
  );
}

function isMove(value: unknown): boolean {
  const m = fields(value);
  return (
    typeof m.key === 'string' && typeof m.from === 'string' && typeof m.to === 'string' && MOVES.includes(m.move as ScreenMove) &&
    typeof m.label === 'string' && typeof m.firstVisit === 'boolean' && Array.isArray(m.taken) && m.taken.every((t) => isInt(fields(t).position))
  );
}

/** screengraph.json as stored, or null for anything that isn't one: a damaged graph shows as none, never as half a graph. */
export function readScreengraph(raw: string | null | undefined): Screengraph | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const g = fields(value);
  const coverage = fields(g.coverage);
  const scopePlatform = fields(g.scope).platform;
  const ok =
    g.version === 1 && typeof g.runId === 'string' && fields(g.identity).algorithm === 'qa-army-tree' && (scopePlatform === 'android' || scopePlatform === 'web' || scopePlatform === 'ios' || scopePlatform === 'desktop') &&
    isInt(coverage.captures) && isInt(coverage.tracked) && Array.isArray(coverage.missing) &&
    Array.isArray(g.screens) && g.screens.every(isScreen) && Array.isArray(g.moves) && g.moves.every(isMove) &&
    (g.start === null || typeof fields(g.start).to === 'string') && (g.end === null || typeof fields(g.end).from === 'string') &&
    Array.isArray(g.inputs) && g.inputs.every((i) => typeof fields(i).name === 'string' && typeof fields(i).sha256 === 'string') &&
    typeof g.builtAt === 'string';
  return ok ? (value as Screengraph) : null;
}

/** The run's screengraph, when it was kept no earlier than the steps.json it was built from (the currentPreview idiom). */
export function currentScreengraph(items: readonly EvidenceItem[]): EvidenceItem | undefined {
  const steps = items.find((item) => item.name === STEPS_FILE);
  const graph = items.find((item) => item.name === SCREENGRAPH_FILE);
  if (!steps || !graph || graph.mediaType !== 'application/json') return undefined;
  return Date.parse(graph.capturedAt) < Date.parse(steps.capturedAt) ? undefined : graph;
}

/** Why it failed, in one short line. */
function why(error: unknown): string {
  const e = (error ?? {}) as { name?: string; code?: string };
  if (e.name === 'AbortError' || e.code === 'ABORT_ERR') return 'cancelled';
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, ' ').slice(0, 200);
}

function webScreensFromSteps(steps: StoredSteps, targetUrl?: string | null): ScreensFile | null {
  const host = (() => {
    try {
      return targetUrl ? new URL(targetUrl).host : 'web';
    } catch {
      return 'web';
    }
  })();
  const captures: ScreensFile['captures'] = [];
  for (const step of steps.steps) {
    const shot = step.screenshot ?? step.failureScreenshot ?? step.evidence[0];
    if (!shot) continue;
    const move: ScreenMove = step.type === 'ASSERT' ? 'assert' : step.command === 'login' ? 'login' : 'act';
    const key = step.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || `step_${step.position}`;
    const capturedAt = step.startedAtMs ? new Date(step.startedAtMs).toISOString() : new Date().toISOString();
    captures.push({
      index: captures.length,
      position: step.position,
      shot,
      planStep: step.position,
      move,
      title: step.title,
      setup: step.command === 'login',
      capturedAt,
      readMs: Math.max(0, step.durationMs ?? 0),
      nodes: [
        [0, 'WebPage', key, step.title, step.title, [0, 0, 1440, 900], 'v', host],
        [1, 'WebTitle', `${key}_title`, step.title, step.title, [0, 0, 1440, 64], 'v', host],
        [1, 'WebContent', `${key}_body`, step.command, step.summary || step.title, [0, 64, 1440, 836], 'v', host],
      ],
    });
  }
  return captures.length > 0 ? { version: 1, source: 'uiautomator2', captures } : null;
}

/**
 * Builds the run's screengraph.json from its steps.json and the screens.json it names (spec §6 steps
 * 1-6). Never throws: every way it can end is an outcome. A run already holding a current graph, with
 * no steps, or whose steps name no screen reads (old runs, Kape, coded journeys, an infrastructure
 * error's Grey) is left as it is.
 */
export async function makeScreengraph({ store, evidence }: { store: Store; evidence: EvidenceStore }, job: RunJob, signal?: AbortSignal): Promise<ScreengraphOutcome> {
  const { teamId, runId } = job;
  try {
    if (currentScreengraph(await evidence.list(teamId, runId))) return { kept: false, reason: 'current', detail: 'the run already keeps a screengraph for its steps' };
    let stored: Awaited<ReturnType<EvidenceStore['get']>>;
    try {
      stored = await evidence.get(teamId, runId, STEPS_FILE);
    } catch (error) {
      return { kept: false, reason: 'no-steps', detail: `${STEPS_FILE} could not be read: ${why(error)}` };
    }
    const steps = readStoredSteps(stored ? Buffer.from(stored.bytes).toString('utf8') : null);
    if (!stored || !steps) return { kept: false, reason: 'no-steps', detail: 'the run kept no steps.json' };
    let reads: Awaited<ReturnType<EvidenceStore['get']>> | undefined;
    let screens: ScreensFile | null = null;
    if (steps.screens) {
      try {
        reads = await evidence.get(teamId, runId, steps.screens);
      } catch (error) {
        return { kept: false, reason: 'no-trees', detail: `${steps.screens} could not be read: ${why(error)}` };
      }
      screens = reads ? readScreensFile(Buffer.from(reads.bytes).toString('utf8')) : null;
      if (!reads || !screens) return { kept: false, reason: 'no-trees', detail: `${steps.screens} is ${reads ? 'not a screens file' : 'missing'}` };
    } else if (job.platform !== 'android') {
      screens = webScreensFromSteps(steps, job.targetUrl);
      if (!screens) return { kept: false, reason: 'no-trees', detail: 'the web run kept no step screenshots' };
    } else {
      return { kept: false, reason: 'no-trees', detail: 'the run kept no screen reads' };
    }
    signal?.throwIfAborted();
    const run = await store.getRun(teamId, runId);
    if (!run) return { kept: false, reason: 'failed', detail: 'the run is gone' };
    const graph = screengraphOf({
      run,
      steps,
      screens,
      inputs: reads && steps.screens ? [{ name: STEPS_FILE, sha256: stored.sha256 }, { name: steps.screens, sha256: reads.sha256 }] : [{ name: STEPS_FILE, sha256: stored.sha256 }],
      builtAt: new Date().toISOString(),
    });
    await evidence.put(teamId, runId, SCREENGRAPH_FILE, new TextEncoder().encode(JSON.stringify(graph)), { mediaType: 'application/json' });
    return { kept: true, screens: graph.screens.length, moves: graph.moves.length, tracked: graph.coverage.tracked, captures: graph.coverage.captures };
  } catch (error) {
    return { kept: false, reason: 'failed', detail: why(error) };
  }
}

/** The outcome as the worker's one log line. */
export function screengraphWords(runId: string, outcome: ScreengraphOutcome): string {
  const n = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
  if (outcome.kept) return `run ${runId}: screengraph kept (${n(outcome.screens, 'screen')}, ${n(outcome.moves, 'move')}; ${outcome.tracked} of ${outcome.captures} captures tracked)`;
  return `run ${runId}: no screengraph (${outcome.reason}: ${outcome.detail}); the run is unchanged`;
}
