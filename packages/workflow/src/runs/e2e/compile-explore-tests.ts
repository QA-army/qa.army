// Deterministic Trace-to-Test compiler for `e2e explore` onboarding & PR discovery results.
// Compiles DiscoveryExecutionResult (observedSteps, findings, targetUrl, reconSeed) into:
//   - 1..5 (target 3..5 when distinct journeys exist) Saved Test candidates with replay-cache seed metadata
//   - clean-session `repro_*` candidates for findings with severity <= 2 (severity >= 3 excluded)
//   - project appMap snapshot ({ routes, redirects, verifiedFlows, updatedAt })
import { createHash } from 'node:crypto';
import { openedRoute } from '../../temporal/explore-progress.ts';
import type {
  CompiledExploreAppMap,
  CompiledExploreReproCandidate,
  CompiledExploreTestStep,
  CompiledOnboardingArtifacts,
  CompiledOnboardingTestCandidate,
  DiscoveryExecutionResult,
  ExploreFindingRecord,
  ExploreReconSeed,
  ObservedExploreStep,
} from '../../temporal/discovery-run.ts';

export type {
  CompiledExploreAppMap,
  CompiledExploreReproCandidate,
  CompiledExploreTestStep,
  CompiledOnboardingArtifacts,
  CompiledOnboardingTestCandidate,
  CompiledTestReplayHint,
} from '../../temporal/discovery-run.ts';

export interface CompileExploreTestsInput {
  readonly targetUrl: string;
  readonly goal?: string;
  readonly result: DiscoveryExecutionResult;
  readonly reconSeed?: ExploreReconSeed | null;
  readonly updatedAt?: string;
}

const MAX_COMPILED_TESTS = 5;
const MAX_JOURNEY_STEPS = 6;
/** How many plain page visits go into one Test. */
const MAX_PAGES_PER_TOUR = 3;
const MAX_APP_MAP_ROUTES = 50;
const ASSET_EXT = /\.(?:png|jpe?g|webp|gif|svg|ico|css|js|mjs|json|map|woff2?|ttf|mp4)$/i;
const PASSED_OBSERVED_STATUSES = new Set(['PASS', 'PASSED', 'OK']);

function isPassedObservedStep(step: ObservedExploreStep): boolean {
  return PASSED_OBSERVED_STATUSES.has(String(step.status ?? '').trim().toUpperCase());
}

function shaHex(input: string, len: number): string {
  return createHash('sha256').update(input).digest('hex').slice(0, len);
}

function toSameOriginRoute(candidate: string | undefined | null, base: URL): string | null {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.startsWith('//')) return null;
  try {
    const resolved = trimmed.startsWith('/') ? new URL(trimmed, base) : new URL(trimmed);
    if (resolved.origin !== base.origin) return null;
    return `${resolved.pathname || '/'}${resolved.search}`;
  } catch {
    return null;
  }
}

function extractMentionedRoutes(text: string | undefined, base: URL): string[] {
  if (!text) return [];
  const matches = text.match(/(?:^|[\s"'`(])(\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]*)/g) ?? [];
  const out: string[] = [];
  for (const rawMatch of matches) {
    const token = rawMatch.replace(/^[\s"'`(]+/, '').replace(/[.,;:!?)'"`]+$/, '');
    if (!token || token.startsWith('//') || ASSET_EXT.test(token)) continue;
    const normalized = toSameOriginRoute(token, base);
    if (normalized) out.push(normalized);
  }
  return out;
}

function cacheHintFor(route: string, stepIndex: number, label: string): string {
  return `e2e-explore:${route}#${stepIndex}:${shaHex(`${route}:${stepIndex}:${label}`, 8)}`;
}

function fullObservedUrl(route: string, observedUrl: string | undefined, base: URL): string {
  if (observedUrl) {
    try {
      const parsed = new URL(observedUrl, base);
      if (parsed.origin === base.origin) return parsed.href;
    } catch {
      // fall back to base + route
    }
  }
  return new URL(route, base).href;
}

function routeDisplayName(route: string): string {
  if (route === '/') return 'Home';
  const clean = route.split('?')[0]!.replace(/^\/+|\/+$/g, '');
  if (!clean) return 'Home';
  return clean
    .split('/')
    .map((seg) => seg.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))
    .join(' / ');
}

const INCONCLUSIVE_SUMMARY =
  /\b(?:could\s+not\s+(?:confirm|verify|determine)|unable\s+to\s+(?:confirm|verify)|cannot\s+(?:confirm|verify)|inconclusive|blank\s+space|stray\s+dots|did\s+not\s+render|failed\s+to\s+(?:render|load)|not\s+visible|missing\s+from\s+(?:(?:the|this|a)\s+)?(?:screen|page))\b/i;

function trimAssertionCleanly(text: string, maxChars = 220): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  const slice = normalized.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  let trimmed = (lastSpace >= Math.floor(maxChars * 0.5) ? slice.slice(0, lastSpace) : slice)
    .replace(/[,:;/-]+$/, '')
    .trim();
  if ((trimmed.match(/"/g) ?? []).length % 2 === 1) {
    const lastQuote = trimmed.lastIndexOf('"');
    const beforeQuote = trimmed.slice(0, lastQuote).replace(/[,:;/-]+$/, '').trim();
    if (beforeQuote.length >= Math.floor(maxChars * 0.4)) trimmed = beforeQuote;
  }
  return trimmed;
}

function stripSnapshotNodeRefs(text: string): string {
  return text
    .replace(/\s*\(\s*#n\d+\s*\)/gi, '')
    .replace(/(?:^|\s)#n\d+\b/gi, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const OPEN_ROUTE = /^\s*(?:open|go to|navigate to|visit)\s+(\S+?)(?:\s+on the current origin)?\.?\s*$/i;

/**
 * Whether a step opens the page that the step before it has just opened. Only that repeat is dropped: a second
 * click on the same button is a step of its own, and often the one that shows the bug.
 */
function reopensPage(steps: readonly CompiledExploreTestStep[], instruction: string, base: URL): boolean {
  const prev = steps.at(-1);
  if (prev?.type !== 'act') return false;
  const opened = (text: string): string | null => {
    const address = OPEN_ROUTE.exec(text)?.[1];
    return address && toSameOriginRoute(address, base) !== null ? new URL(address, base).href : null;
  };
  const address = opened(instruction);
  return address !== null && address === opened(prev.instruction);
}

function assertionTextFor(step: ObservedExploreStep, route: string): string {
  const summary = stripSnapshotNodeRefs(step.summary?.replace(/\s+/g, ' ').trim() ?? '');
  if (summary && !INCONCLUSIVE_SUMMARY.test(summary)) {
    return trimAssertionCleanly(summary, 220);
  }
  // The step's own outcome: a check that names only the page passes whether or not the step did anything.
  const action = trimAssertionCleanly(stripSnapshotNodeRefs(step.title), 140).replace(/"/g, "'");
  return opensDirectly(step) || !action
    ? trimAssertionCleanly(`Verify ${route} displays its ${routeDisplayName(route)} heading, primary content, and navigation with no error banner`, 220)
    : trimAssertionCleanly(`Verify ${route} displays the outcome of "${action}" with no error banner`, 220);
}

function extractRedirects(
  observedSteps: readonly ObservedExploreStep[],
  base: URL,
): { from: string; to: string }[] {
  const seen = new Set<string>();
  const redirects: { from: string; to: string }[] = [];

  const record = (from: string | null, to: string | null) => {
    if (!from || !to || from === to) return;
    const key = `${from}->${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    redirects.push({ from, to });
  };

  for (const step of observedSteps) {
    const observed = toSameOriginRoute(step.observedUrl, base);
    if (observed) {
      const requested = [...extractMentionedRoutes(step.title, base), ...extractMentionedRoutes(step.instruction, base)];
      for (const req of requested) {
        if (req !== observed) record(req, observed);
      }
    }

    for (const sub of step.substeps ?? []) {
      if (sub.source !== 'navigation') continue;
      const label = typeof sub.label === 'string' ? sub.label : '';
      const arrow = /(?:->|→)/.exec(label);
      if (arrow) {
        const [left, right] = label.split(/->|→/, 2);
        const from = extractMentionedRoutes(left, base)[0] ?? toSameOriginRoute(left?.trim(), base);
        const to = extractMentionedRoutes(right, base)[0] ?? toSameOriginRoute(right?.trim(), base);
        record(from, to);
      }
    }
  }

  return redirects;
}

function compileReproCandidate(
  finding: ExploreFindingRecord,
  base: URL,
  goal: string | undefined,
): CompiledExploreReproCandidate {
  const startRoute = toSameOriginRoute(finding.path, base) ?? '/';
  const observedUrl = new URL(startRoute, base).href;
  const steps: CompiledExploreTestStep[] = [];

  let stepIdx = 1;
  steps.push({
    type: 'act',
    title: `Open ${startRoute}`,
    instruction: `Navigate to ${startRoute}`,
    replayHint: {
      observedUrl,
      stepIndex: stepIdx,
      cacheHint: cacheHintFor(startRoute, stepIdx, `Open ${startRoute}`),
    },
  });
  stepIdx += 1;

  for (const rawAction of finding.reproduction) {
    const action = stripSnapshotNodeRefs(rawAction.trim());
    if (!action) continue;
    if (reopensPage(steps, action, base)) continue;
    steps.push({
      type: 'act',
      title: trimAssertionCleanly(action, 200),
      instruction: action,
      replayHint: {
        observedUrl,
        stepIndex: stepIdx,
        cacheHint: cacheHintFor(startRoute, stepIdx, action),
      },
    });
    stepIdx += 1;
  }

  if (steps.length < 2) {
    const fallbackTitle = trimAssertionCleanly(stripSnapshotNodeRefs(goal?.trim() || finding.title), 200);
    steps.push({
      type: 'act',
      title: fallbackTitle,
      instruction: fallbackTitle,
      replayHint: {
        observedUrl,
        stepIndex: stepIdx,
        cacheHint: cacheHintFor(startRoute, stepIdx, fallbackTitle),
      },
    });
    stepIdx += 1;
  }

  const assertTitle = trimAssertionCleanly(stripSnapshotNodeRefs(`${finding.expected.trim()} (observed failure: ${finding.actual.trim()})`), 240);
  steps.push({
    type: 'assert',
    title: assertTitle,
    instruction: assertTitle,
    replayHint: {
      observedUrl,
      stepIndex: stepIdx,
      cacheHint: cacheHintFor(startRoute, stepIdx, assertTitle),
    },
  });

  const testId = `repro_${shaHex(`${base.origin}:${finding.id}:${finding.title}`, 26)}`;
  return {
    findingId: finding.id,
    testId,
    severity: finding.severity,
    kind: finding.kind,
    title: trimAssertionCleanly(`Repro: ${finding.title}`, 120),
    startRoute,
    steps,
  };
}

interface StepWithContext {
  readonly stepIndex: number;
  readonly route: string;
  /** The page the step began on, when the exploration recorded it. */
  readonly fromRoute: string | null;
  readonly observedUrl: string;
  readonly step: ObservedExploreStep;
}

interface Journey {
  readonly startRoute: string;
  readonly items: readonly StepWithContext[];
  readonly routes: readonly string[];
}

/** "Open /pricing": the step goes to a page by its address, so it needs nothing from the page before it. */
function opensDirectly(step: ObservedExploreStep): boolean {
  return openedRoute(step.instruction) !== null || openedRoute(step.title) !== null;
}

/**
 * Cuts an exploration into the paths a person could walk: each action carries on from the page the last one ended
 * on, and opening an address, or a gap in the path, begins a new one. Steps that did not pass or changed nothing
 * are left out. Paths across pages come first, then paths with an action, then page visits, a few to a Test.
 */
function journeysOf(annotated: readonly StepWithContext[]): Journey[] {
  const paths: StepWithContext[][] = [];
  for (const item of annotated) {
    const stayed = !opensDirectly(item.step) && item.fromRoute === item.route;
    // Without a later look at the page, only a move to another page shows that a step did something.
    if ((item.step.changed ?? !stayed) === false || !/^(?:passed|succeeded|ok|completed)$/i.test(item.step.status)) continue;
    const path = paths.at(-1);
    const last = path?.at(-1);
    if (path && last && !opensDirectly(item.step) && item.fromRoute === last.route && path.length < MAX_JOURNEY_STEPS) path.push(item);
    else paths.push([item]);
  }
  const journeys = paths.map((items): Journey => {
    const first = items[0]!;
    const startRoute = opensDirectly(first.step) ? first.route : (first.fromRoute ?? first.route);
    return { startRoute, items, routes: [...new Set([startRoute, ...items.map((i) => i.route)])] };
  });
  const isVisit = (j: Journey) => j.items.every((i) => opensDirectly(i.step));
  const visits = [...new Map(journeys.filter(isVisit).map((j) => [j.startRoute, j])).values()].filter(
    (visit) => !journeys.some((j) => !isVisit(j) && j.routes.includes(visit.startRoute)),
  );
  const tours: Journey[] = [];
  for (let i = 0; i < visits.length; i += MAX_PAGES_PER_TOUR) {
    const group = visits.slice(i, i + MAX_PAGES_PER_TOUR);
    tours.push({ startRoute: group[0]!.startRoute, items: group.flatMap((j) => j.items), routes: group.flatMap((j) => j.routes) });
  }
  const acting = journeys.filter((j) => !isVisit(j));
  return [...acting.filter((j) => j.routes.length > 1), ...acting.filter((j) => j.routes.length === 1), ...tours];
}

function journeyTitle(journey: Journey): string {
  const names = journey.routes.map(routeDisplayName);
  if (journey.items.every((i) => opensDirectly(i.step))) return trimAssertionCleanly(`Visit ${listOf(names)}`, 120);
  if (names.length > 1) return trimAssertionCleanly(`Go from ${names[0]} to ${names.at(-1)}`, 120);
  const action = journey.items.find((i) => !opensDirectly(i.step))!;
  return trimAssertionCleanly(stripSnapshotNodeRefs(action.step.title) || `Use ${names[0]}`, 120);
}

function listOf(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function compileJourney(journey: Journey, base: URL): CompiledOnboardingTestCandidate {
  const steps: CompiledExploreTestStep[] = [];
  const urls = new Set<string>([new URL(journey.startRoute, base).href]);
  const add = (type: 'act' | 'assert', text: string, route: string, observedUrl: string, stepIndex: number) => {
    if (type === 'act' && reopensPage(steps, text, base)) return;
    urls.add(observedUrl);
    steps.push({ type, title: trimAssertionCleanly(text, 200), instruction: text, replayHint: { observedUrl, stepIndex, cacheHint: cacheHintFor(route, stepIndex, text) } });
  };
  const first = journey.items[0]!;
  if (!opensDirectly(first.step)) add('act', `Open ${journey.startRoute}`, journey.startRoute, new URL(journey.startRoute, base).href, first.stepIndex);
  for (const [i, item] of journey.items.entries()) {
    const visit = opensDirectly(item.step);
    const instruction = stripSnapshotNodeRefs(item.step.instruction || item.step.title) || `Use ${routeDisplayName(item.route)}`;
    add('act', visit ? `Open ${item.route}` : instruction, item.route, item.observedUrl, item.stepIndex);
    // A page visited on the way is checked before it is left. A path is checked where it ends.
    if (visit ? opensDirectly(journey.items[i + 1]?.step ?? item.step) : i === journey.items.length - 1) {
      add('assert', assertionTextFor(item.step, item.route), item.route, item.observedUrl, item.stepIndex);
    }
  }
  const title = journeyTitle(journey);
  const summaries = journey.items.map((i) => i.step.summary?.trim()).filter((text): text is string => Boolean(text));
  return {
    id: `test_${shaHex(`${base.origin}:${journey.startRoute}:${title}`, 20)}`,
    title,
    description: trimAssertionCleanly(summaries.slice(0, 2).join(' · ') || `Compiled from ${journey.items.length} explored step(s) across ${listOf(journey.routes)}.`, 300),
    startRoute: journey.startRoute,
    steps,
    observedUrls: [...urls],
  };
}

const ROUTE_INTENTS: readonly RegExp[] = [
  /pric|plan|cart|checkout|shop|store|product|buy/i,
  /sign-?up|register|get-?started|trial|demo|sign-?in|log-?in|account/i,
  /feature|solution|how|doc|guide|help|about/i,
];
const NOT_A_PAGE = /(?:log|sign)-?_?out|\/(?:delete|remove|unsubscribe|api)(?:\/|$)/i;

/** With nothing explored, the links found on the site still say which pages matter: one Test per kind of visitor. */
function journeysFromRoutes(routes: readonly string[], base: URL, baseRoute: string): CompiledOnboardingTestCandidate[] {
  const pages = [...new Set(routes.map((r) => toSameOriginRoute(r, base)))].filter(
    (r): r is string => r !== null && r !== baseRoute && !ASSET_EXT.test(r) && !NOT_A_PAGE.test(r),
  );
  const groups = [...ROUTE_INTENTS, /./].map((intent, i) => pages.filter((p) => intent.test(p) && !ROUTE_INTENTS.slice(0, i).some((earlier) => earlier.test(p))));
  return groups
    .filter((group) => group.length > 0)
    .map((group) => {
      const visited = [baseRoute, ...group.slice(0, MAX_PAGES_PER_TOUR - 1)];
      const items = visited.map((route, i): StepWithContext => ({
        stepIndex: i + 1,
        route,
        fromRoute: null,
        observedUrl: new URL(route, base).href,
        step: { title: `Open ${route}`, instruction: `Open ${route}`, status: 'PASSED', summary: `The ${routeDisplayName(route)} page is shown, with its content and no error message` },
      }));
      return compileJourney({ startRoute: baseRoute, items, routes: visited }, base);
    });
}

/**
 * Deterministically compiles an exploration execution result into:
 *   1. `tests`: 1..5 Saved Test candidates (3..5 when distinct route journeys exist) with replay-cache hints
 *   2. `confirmedReproCandidates`: `repro_*` clean-session Tests for findings with `severity <= 2` only
 *   3. `appMap`: `{ routes, redirects, verifiedFlows, updatedAt }`
 */
export function compileExploreTests(input: CompileExploreTestsInput): CompiledOnboardingArtifacts {
  const base = new URL(input.targetUrl);
  const baseRoute = toSameOriginRoute(`${base.pathname}${base.search}`, base) ?? '/';
  const observedSteps = (input.result.observedSteps ?? []).filter(isPassedObservedStep);

  // 1. Collect verified same-origin routes (base, recon seed, and observedUrl only; never prose regex guesses).
  const verifiedRoutes = new Set<string>([baseRoute]);
  const routeSet = new Set<string>([baseRoute]);
  const addVerifiedRoute = (route: string | null) => {
    if (!route || routeSet.size >= MAX_APP_MAP_ROUTES) return;
    verifiedRoutes.add(route);
    routeSet.add(route);
  };
  for (const r of input.reconSeed?.routes ?? []) addVerifiedRoute(toSameOriginRoute(r, base));
  for (const step of observedSteps) {
    addVerifiedRoute(toSameOriginRoute(step.observedUrl, base));
  }
  for (const finding of input.result.findings) {
    addVerifiedRoute(toSameOriginRoute(finding.path, base));
  }

  // 2. Annotate each observed step with its normalized verified route + full observed URL.
  let currentRoute = baseRoute;
  const annotated: StepWithContext[] = observedSteps.map((step, idx) => {
    const mentionedVerified =
      extractMentionedRoutes(step.title, base).find((r) => verifiedRoutes.has(r)) ??
      extractMentionedRoutes(step.instruction, base).find((r) => verifiedRoutes.has(r));
    const resolvedRoute =
      toSameOriginRoute(step.observedUrl, base) ??
      mentionedVerified ??
      currentRoute;
    currentRoute = resolvedRoute;
    return {
      stepIndex: idx + 1,
      route: resolvedRoute,
      fromRoute: toSameOriginRoute(step.fromUrl, base),
      observedUrl: fullObservedUrl(resolvedRoute, step.observedUrl, base),
      step,
    };
  });

  // 3. An exploration that recorded where each step began becomes journeys. One that did not is grouped by page.
  const traced = annotated.some((item) => item.fromRoute !== null);
  const buckets = new Map<string, StepWithContext[]>();
  for (const item of traced ? [] : annotated) {
    const list = buckets.get(item.route);
    if (list) list.push(item);
    else buckets.set(item.route, [item]);
  }

  const tests: CompiledOnboardingTestCandidate[] = traced ? journeysOf(annotated).slice(0, MAX_COMPILED_TESTS).map((j) => compileJourney(j, base)) : [];
  for (const [route, items] of buckets) {
    if (tests.length >= MAX_COMPILED_TESTS) break;
    const steps: CompiledExploreTestStep[] = [];
    const observedUrls = new Set<string>();

    for (const item of items) {
      observedUrls.add(item.observedUrl);
      const actTitle = stripSnapshotNodeRefs(item.step.title) || `Exercise ${routeDisplayName(route)}`;
      const actInstruction = stripSnapshotNodeRefs(item.step.instruction || actTitle) || actTitle;
      if (reopensPage(steps, actInstruction, base)) continue;
      steps.push({
        type: 'act',
        title: trimAssertionCleanly(actTitle, 200),
        instruction: actInstruction,
        replayHint: {
          observedUrl: item.observedUrl,
          stepIndex: item.stepIndex,
          cacheHint: cacheHintFor(route, item.stepIndex, actTitle),
        },
      });
    }

    const last = items.at(-1)!;
    const assertTitle = assertionTextFor(last.step, route);
    steps.push({
      type: 'assert',
      title: assertTitle,
      instruction: assertTitle,
      replayHint: {
        observedUrl: last.observedUrl,
        stepIndex: last.stepIndex,
        cacheHint: cacheHintFor(route, last.stepIndex, assertTitle),
      },
    });

    const title =
      items.length === 1
        ? trimAssertionCleanly(stripSnapshotNodeRefs(items[0]!.step.title) || `Verify ${routeDisplayName(route)}`, 120)
        : trimAssertionCleanly(`Verify ${routeDisplayName(route)} flow`, 120);
    const description =
      items
        .map((i) => i.step.summary?.trim())
        .filter((s): s is string => Boolean(s))
        .slice(0, 2)
        .join(' · ') || `Compiled from ${items.length} observed exploration step(s) on ${route}.`;

    tests.push({
      id: `test_${shaHex(`${base.origin}:${route}:${title}`, 20)}`,
      title,
      description: trimAssertionCleanly(description, 300),
      startRoute: route,
      steps,
      observedUrls: [...observedUrls],
    });
  }

  // Nothing usable was explored: build the journeys from the site's own links, or check the one page there is.
  if (tests.length === 0) tests.push(...journeysFromRoutes(input.reconSeed?.routes ?? [], base, baseRoute).slice(0, MAX_COMPILED_TESTS));
  if (tests.length === 0) {
    const fallbackRoute = toSameOriginRoute(input.reconSeed?.routes[0], base) ?? baseRoute;
    const fallbackUrl = new URL(fallbackRoute, base).href;
    const actTitle = `Open ${fallbackRoute}`;
    const assertTitle = `Verify ${routeDisplayName(fallbackRoute)} loads without errors`;
    tests.push({
      id: `test_${shaHex(`${base.origin}:${fallbackRoute}:${actTitle}`, 20)}`,
      title: assertTitle,
      description: input.result.summary || `Fallback smoke check for ${fallbackUrl}`,
      startRoute: fallbackRoute,
      observedUrls: [fallbackUrl],
      steps: [
        {
          type: 'act',
          title: actTitle,
          instruction: `Navigate to ${fallbackRoute}`,
          replayHint: {
            observedUrl: fallbackUrl,
            stepIndex: 1,
            cacheHint: cacheHintFor(fallbackRoute, 1, actTitle),
          },
        },
        {
          type: 'assert',
          title: assertTitle,
          instruction: assertTitle,
          replayHint: {
            observedUrl: fallbackUrl,
            stepIndex: 1,
            cacheHint: cacheHintFor(fallbackRoute, 1, assertTitle),
          },
        },
      ],
    });
  }

  // 4. Clean-session repro candidates ONLY for severity <= 2 findings (severity >= 3 excluded).
  const confirmedReproCandidates: CompiledExploreReproCandidate[] = input.result.findings
    .filter((f) => f.severity <= 2)
    .map((f) => compileReproCandidate(f, base, input.goal));

  // 5. Build AppMap snapshot.
  const appMap: CompiledExploreAppMap = {
    routes: [...routeSet],
    redirects: extractRedirects(observedSteps, base),
    verifiedFlows: tests.map((t) => t.title),
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  };

  return {
    tests,
    confirmedReproCandidates,
    appMap,
  };
}
