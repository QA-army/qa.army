// Deterministic Trace-to-Test compiler for `e2e explore` onboarding & PR discovery results.
// Compiles DiscoveryExecutionResult (observedSteps, findings, targetUrl, reconSeed) into:
//   - 1..5 (target 3..5 when distinct journeys exist) Saved Test candidates with replay-cache seed metadata
//   - clean-session `repro_*` candidates for findings with severity <= 2 (severity >= 3 excluded)
//   - project appMap snapshot ({ routes, redirects, verifiedFlows, updatedAt })
import { createHash } from 'node:crypto';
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
const MAX_APP_MAP_ROUTES = 50;
const ASSET_EXT = /\.(?:png|jpe?g|webp|gif|svg|ico|css|js|mjs|json|map|woff2?|ttf|mp4)$/i;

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

function assertionTextFor(step: ObservedExploreStep, route: string): string {
  const summary = stripSnapshotNodeRefs(step.summary?.replace(/\s+/g, ' ').trim() ?? '');
  if (summary && !INCONCLUSIVE_SUMMARY.test(summary)) {
    return trimAssertionCleanly(summary, 220);
  }
  const safeTitle = stripSnapshotNodeRefs(step.title);
  return trimAssertionCleanly(`Verify ${route} renders and completes "${safeTitle}" cleanly`, 220);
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
    steps.push({
      type: 'act',
      title: action.slice(0, 200),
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
    const fallbackTitle = stripSnapshotNodeRefs(goal?.trim() || finding.title).slice(0, 200);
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

  const assertTitle = stripSnapshotNodeRefs(`${finding.expected.trim()} (observed failure: ${finding.actual.trim()})`).slice(0, 240);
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
    title: `Repro: ${finding.title}`.slice(0, 120),
    startRoute,
    steps,
  };
}

interface StepWithContext {
  readonly stepIndex: number;
  readonly route: string;
  readonly observedUrl: string;
  readonly step: ObservedExploreStep;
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
  const observedSteps = input.result.observedSteps ?? [];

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
      observedUrl: fullObservedUrl(resolvedRoute, step.observedUrl, base),
      step,
    };
  });

  // 3. Group steps by distinct route journey while preserving discovery order.
  const buckets = new Map<string, StepWithContext[]>();
  for (const item of annotated) {
    const list = buckets.get(item.route);
    if (list) list.push(item);
    else buckets.set(item.route, [item]);
  }

  const tests: CompiledOnboardingTestCandidate[] = [];
  for (const [route, items] of buckets) {
    if (tests.length >= MAX_COMPILED_TESTS) break;
    const steps: CompiledExploreTestStep[] = [];
    const observedUrls = new Set<string>();

    for (const item of items) {
      observedUrls.add(item.observedUrl);
      const actTitle = stripSnapshotNodeRefs(item.step.title) || `Exercise ${routeDisplayName(route)}`;
      const actInstruction = stripSnapshotNodeRefs(item.step.instruction || actTitle) || actTitle;
      steps.push({
        type: 'act',
        title: actTitle.slice(0, 200),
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
        ? (stripSnapshotNodeRefs(items[0]!.step.title) || `Verify ${routeDisplayName(route)}`).slice(0, 120)
        : `Verify ${routeDisplayName(route)} flow`.slice(0, 120);
    const description =
      items
        .map((i) => i.step.summary?.trim())
        .filter((s): s is string => Boolean(s))
        .slice(0, 2)
        .join(' · ') || `Compiled from ${items.length} observed exploration step(s) on ${route}.`;

    tests.push({
      id: `test_${shaHex(`${base.origin}:${route}:${title}`, 20)}`,
      title,
      description: description.slice(0, 300),
      startRoute: route,
      steps,
      observedUrls: [...observedUrls],
    });
  }

  // Fallback when explore ended without any observedSteps: emit 1 deterministic baseline check.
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
