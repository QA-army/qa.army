// What an exploration has already tried, and what to do when the planner proposes something that already
// changed nothing. Pure and deterministic: it runs inside the Temporal workflow sandbox, so every planner
// (the built-in one or an injected one) is held to it.
import type { ExploreObservationRef, ExploreStepDecision, StepAttemptFailureCode, StepRunnerKind } from './shared.ts';
import type { ExploreBlocked } from './work-lifecycle.ts';

/** One earlier turn, as the planner sees it. */
export interface ExploreRecentStep {
  readonly turn: number;
  readonly instruction: string;
  readonly runner: StepRunnerKind;
  readonly status: string;
  readonly failureCode?: StepAttemptFailureCode;
  readonly fromRoute: string;
  readonly targetRoute?: string;
  readonly endRoute?: string;
  /** Whether the page looked different afterwards. Absent until the next look at the page. */
  readonly changed?: boolean;
  readonly summary?: string;
}

/** Carried across `continueAsNew`, so a long exploration doesn't forget its dead ends. */
export interface ExploreProgressState {
  readonly recentSteps: readonly ExploreRecentStep[];
  readonly deadEnds: readonly string[];
  readonly triedRoutes: readonly string[];
  readonly linkRoutes: readonly string[];
}

export interface ExploreRouteHints {
  readonly focusRoutes?: readonly string[];
  readonly avoidRoutes?: readonly string[];
  readonly reconSeed?: { readonly routes: readonly string[] };
}

export const MAX_RECENT_STEPS = 8;
const MAX_DEAD_ENDS = 120;
const MAX_ROUTES = 60;
/** The same action on the same page is worth a second try only while it still changes something. */
const MAX_REPEATS = 2;

const OPEN_RE = /^\s*(?:navigate|go|open)\s+(?:to\s+)?["'`]?((?:https?:\/\/|\/)[^\s"'`]*)["'`]?(?:\s+on\s+the\s+current\s+origin)?\s*\.?\s*$/i;
const FILLER_RE = /\b(?:the|a|an|on|in|at|to|of|for|and|please|button|link|cta|tab|control|element|labell?ed|named|called|page|header|footer|hero|section|main|primary|click|tap|press|select|choose|hit)\b/g;
/** Places a walk around the site must not go by itself: signing out, removing things, files and APIs. */
const UNSAFE_ROUTE_RE = /(?:log|sign)-?_?out|\/(?:delete|remove|unsubscribe|cancel|api)(?:\/|$)|\.(?:pdf|zip|dmg|exe|xml|json|txt|png|jpe?g|svg|webp|gif|css|js|ico)$/i;
/** Controls it must not press by itself: anything that could pay, send, delete or sign out. */
const UNSAFE_CONTROL_RE = /\b(?:buy|pay|purchase|order|checkout|subscribe|donate|delete|remove|cancel|log ?out|sign ?out|send|submit|post|publish|confirm|accept|agree|invite|download|unsubscribe)\b/i;
/** e2e found the control but couldn't work it: a runner that looks at the picture may still manage. */
const TRY_VISUALLY: readonly (StepAttemptFailureCode | undefined)[] = ['NOT_ACTIONABLE', 'STEP_BUDGET_EXHAUSTED', 'STEP_TIMEOUT'];

export function routeOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const path = raw.trim().replace(/^https?:\/\/[^/?#]+/i, '') || '/';
  if (!path.startsWith('/') || path.startsWith('//')) return null;
  const clean = path.split(/[?#]/, 1)[0]!;
  return clean.length > 1 ? clean.replace(/\/+$/, '') || '/' : '/';
}

/** The route an instruction opens directly ("Open /pricing"), or null when it does anything else. */
export function openedRoute(instruction: string): string | null {
  return routeOf(OPEN_RE.exec(instruction)?.[1]);
}

/** From this many on, pages under one address are taken as copies of one kind: the products of a shop, the posts of a blog. */
const SAME_KIND = 4;

/** What kind of page a route is: "/products/red-shoe" and 49 more like it are all "/products/*". A lone page is its own kind. */
export function routeKinds(routes: Iterable<string>): (route: string) => string {
  const parentOf = (route: string) => route.slice(0, route.lastIndexOf('/'));
  const siblings = new Map<string, number>();
  for (const route of new Set(routes)) siblings.set(parentOf(route), (siblings.get(parentOf(route)) ?? 0) + 1);
  return (route) => {
    const parent = parentOf(route);
    return parent && (siblings.get(parent) ?? 0) >= SAME_KIND ? `${parent}/*` : route;
  };
}

/** How long and how wide to look at a site with this many known routes. Few kinds of pages: go deeper into each. */
export function explorePlan(routes: readonly string[]): { readonly strategy: 'breadth' | 'depth'; readonly maxSteps: number } {
  const known = routes.map(routeOf).filter((route): route is string => route !== null);
  const kinds = new Set(known.map(routeKinds(known))).size;
  return kinds > 6 ? { strategy: 'breadth', maxSteps: 12 } : { strategy: 'depth', maxSteps: Math.max(6, kinds + 4) };
}

/** The first page shows that nothing behind it can be explored: the site is down, or its protection turned the browser away. */
export function blockedAtTheDoor(seen: ExploreObservationRef, address: string): ExploreBlocked | undefined {
  if (seen.observedUrl.startsWith('chrome-error:')) return { reason: 'SITE_UNREACHABLE', detail: `${address} did not open in the browser.` };
  const status = seen.httpStatus ?? 200;
  if (/^(?:just a moment|attention required|access denied|verify(?:ing)? you are human|are you a robot|security check(?:point)?)\b/i.test(seen.pageTitle ?? '')) {
    return { reason: 'SITE_BLOCKED', detail: `${address} shows a bot check ("${seen.pageTitle}") instead of the site.` };
  }
  if (seen.asksForPassword) return undefined;
  if (status >= 500) return { reason: 'SITE_UNREACHABLE', detail: `${address} answered with an error (HTTP ${status}).` };
  if (status === 401 || status === 403 || status === 429) return { reason: 'SITE_BLOCKED', detail: `${address} turned the browser away (HTTP ${status}).` };
  return undefined;
}

function plain(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}/ ]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** The labels in an observation's `tag:label | tag:label` summary, or only its buttons' labels. */
export function controlLabels(interactiveSummary: string | undefined, buttonsOnly = false): string[] {
  return (interactiveSummary ?? '')
    .split(' | ')
    .filter((entry) => !buttonsOnly || !/^(?:a|input|select|textarea):/.test(entry))
    .map((entry) => entry.slice(entry.indexOf(':') + 1).trim())
    .filter(Boolean);
}

/**
 * What an instruction acts on, so two wordings of one action compare equal: the route it opens, the text it
 * quotes, the longest label on the page it names, or its own words without the filler.
 */
export function actionTarget(instruction: string, interactiveSummary?: string): string {
  const opened = openedRoute(instruction);
  if (opened) return `open ${opened}`;
  const words = plain(instruction);
  const verb = /^(?:type|enter|fill|search)\b/.test(words) ? 'type ' : /^(?:scroll|swipe|hover)\b/.test(words) ? `${words.split(' ', 1)[0]} ` : '';
  const quoted = /"([^"]+)"|“([^”]+)”|'([^']{2,})'(?!\w)/.exec(instruction);
  if (!verb && quoted) return plain(quoted[1] ?? quoted[2] ?? quoted[3]!);
  const label = controlLabels(interactiveSummary)
    .map(plain)
    .filter((candidate) => candidate.length > 1 && ` ${words} `.includes(` ${candidate} `))
    .sort((a, b) => b.length - a.length)[0];
  if (!verb && label) return label;
  return `${verb}${words.replace(FILLER_RE, ' ').replace(/\s+/g, ' ').trim() || words}`;
}

/** The dead ends, tried routes and recent turns of one exploration. */
export class ExploreProgress {
  #recent: ExploreRecentStep[];
  #deadEnds: Set<string>;
  #triedRoutes: Set<string>;
  #linkRoutes: Set<string>;
  #pending: { key: string; fingerprint?: string; route: string } | null = null;

  /** After one page of a kind, others of that kind come last. */
  readonly #oneOfAKind: boolean;

  constructor(state?: ExploreProgressState, oneOfAKind = false) {
    this.#oneOfAKind = oneOfAKind;
    this.#recent = [...(state?.recentSteps ?? [])];
    this.#deadEnds = new Set(state?.deadEnds);
    this.#triedRoutes = new Set(state?.triedRoutes);
    this.#linkRoutes = new Set(state?.linkRoutes);
  }

  state(): ExploreProgressState {
    return {
      recentSteps: this.#recent,
      deadEnds: [...this.#deadEnds].slice(-MAX_DEAD_ENDS),
      triedRoutes: [...this.#triedRoutes].slice(-MAX_ROUTES),
      linkRoutes: [...this.#linkRoutes].slice(0, MAX_ROUTES),
    };
  }

  get recentSteps(): readonly ExploreRecentStep[] {
    return this.#recent;
  }

  /** Routes seen in links or handed in, not yet opened, safest and most wanted first. */
  unvisitedRoutes(hints: ExploreRouteHints, visited: ReadonlySet<string>): string[] {
    const avoid = (hints.avoidRoutes ?? []).map(routeOf).filter((r): r is string => r !== null && r !== '/');
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of [...(hints.focusRoutes ?? []), ...(hints.reconSeed?.routes ?? []), ...this.#linkRoutes]) {
      const route = routeOf(raw);
      if (!route || seen.has(route) || visited.has(route) || this.#triedRoutes.has(route)) continue;
      seen.add(route);
      if (UNSAFE_ROUTE_RE.test(route) || avoid.some((a) => route === a || route.startsWith(`${a}/`))) continue;
      out.push(route);
    }
    if (!this.#oneOfAKind) return out;
    const kindOf = routeKinds([...visited, ...this.#triedRoutes, ...this.#linkRoutes, ...out]);
    const known = new Set([...visited, ...this.#triedRoutes].map(kindOf));
    const fresh = out.filter((route) => !known.has(kindOf(route)) && known.add(kindOf(route)));
    // Copies of a page already seen teach nothing new. They stay out, except the ones somebody asked for.
    const wanted = new Set((hints.focusRoutes ?? []).map(routeOf));
    return out.filter((route) => wanted.has(route) || fresh.includes(route));
  }

  /** How to get to the page on screen again: the steps since the last address that was opened. */
  pathHere(): string[] {
    const from = this.#recent.findLastIndex((step) => openedRoute(step.instruction) !== null);
    return this.#recent.slice(Math.max(0, from)).filter((step) => step.changed !== false).map((step) => step.instruction);
  }

  /** Takes in a new look at the page: settles whether the last action changed anything. Returns that answer. */
  observe(observation: ExploreObservationRef, offOrigin = false): boolean | undefined {
    for (const link of offOrigin ? [] : (observation.linkRoutes ?? [])) {
      const route = routeOf(link);
      if (route && this.#linkRoutes.size < MAX_ROUTES) this.#linkRoutes.add(route);
    }
    const pending = this.#pending;
    this.#pending = null;
    if (!pending) return undefined;
    const sameRoute = routeOf(observation.routePath) === pending.route;
    // A runner that sends no fingerprint can only be judged by its route.
    const samePage = sameRoute && (!pending.fingerprint || !observation.pageFingerprint || pending.fingerprint === observation.pageFingerprint);
    const changed = !samePage && !offOrigin;
    if (!changed) this.#deadEnds.add(pending.key);
    const last = this.#recent.at(-1);
    if (last) this.#recent[this.#recent.length - 1] = { ...last, changed };
    return changed;
  }

  /** Records a finished turn. `from` is the look at the page the turn was decided on. */
  record(step: Omit<ExploreRecentStep, 'fromRoute' | 'changed'>, from: ExploreObservationRef): void {
    const fromRoute = routeOf(from.routePath) ?? '/';
    const target = actionTarget(step.instruction, from.interactiveSummary);
    const key = actionKey(step.runner, fromRoute, target);
    const opened = openedRoute(step.instruction);
    if (opened) this.#triedRoutes.add(opened);
    const repeats = this.#recent.filter((s) => actionKey(s.runner, s.fromRoute, actionTarget(s.instruction, from.interactiveSummary)) === key).length + 1;
    if (step.status !== 'PASSED' || repeats >= MAX_REPEATS) this.#deadEnds.add(key);
    this.#pending = { key, route: fromRoute, ...(from.pageFingerprint ? { fingerprint: from.pageFingerprint } : {}) };
    this.#recent = [
      ...this.#recent,
      { ...step, fromRoute, instruction: step.instruction.slice(0, 200), ...(step.summary ? { summary: step.summary.slice(0, 200) } : {}) },
    ].slice(-MAX_RECENT_STEPS);
  }

  /**
   * Holds the planner to what is already known. An action that changed nothing on this page is replaced: by the
   * visual runner when e2e couldn't work the control, else by the next unvisited route, else by a safe control
   * not tried yet. With none of those left the exploration is stuck, and says so instead of using up its turns.
   */
  redirect(decision: ExploreStepDecision, runner: StepRunnerKind, from: ExploreObservationRef, hints: ExploreRouteHints, visited: ReadonlySet<string>): ExploreStepDecision {
    if (decision.action !== 'step') return decision;
    const route = routeOf(from.routePath) ?? '/';
    const instruction = decision.instruction?.trim() || decision.title?.trim() || '';
    const target = actionTarget(instruction, from.interactiveSummary);
    const opened = openedRoute(instruction);
    const isDead = (kind: StepRunnerKind, what: string) => this.#deadEnds.has(actionKey(kind, route, what));
    const reopens = opened === route && !/[?#]/.test(instruction);
    if (!reopens && !isDead(runner, target)) return decision;

    const failure = this.#recent.findLast((s) => s.fromRoute === route && actionTarget(s.instruction, from.interactiveSummary) === target)?.failureCode;
    if (runner === 'e2e' && !opened && TRY_VISUALLY.includes(failure) && !isDead('midscene', target)) {
      return { ...decision, runner: 'midscene', reason: `e2e could not do this on ${route} (${failure}); trying it visually.` };
    }
    const reason = reopens ? `Already on ${route}.` : `"${target}" already changed nothing on ${route}.`;
    const next = this.unvisitedRoutes(hints, visited)[0];
    if (next) return { action: 'step', runner: 'e2e', title: `Open ${next}`, instruction: `Open ${next}`, targetRoute: next, reason };
    // Links are routes above, so only buttons are left to press.
    const label = controlLabels(from.interactiveSummary, true).find(
      (candidate) => !UNSAFE_CONTROL_RE.test(candidate) && !candidate.includes('"') && !isDead('e2e', plain(candidate)),
    );
    if (label) return { action: 'step', runner: 'e2e', title: `Click ${label}`, instruction: `Click "${label}"`, reason };
    return { action: 'stop', stopReason: 'stuck', reason: `${reason} Nothing else is left to try.` };
  }
}

function actionKey(runner: StepRunnerKind, route: string, target: string): string {
  return `${runner} ${route} ${target}`;
}
