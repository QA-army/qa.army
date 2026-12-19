// SPDX-License-Identifier: MIT
// Verification tests for the closed exploration context loop:
// 1. formatExploreGoalWithRecon includes targetJourney, focusRoutes, avoidRoutes, priorFindings,
//    strips avoidRoutes from Prioritized routes, and enforces the 2000-char ceiling.
// 2. toDiscoveryResult extracts normalized same-origin visitedRoutes and appMap.routes.
// 3. Sequential DiscoveryRunWorkflow activity harness proves Run #1's visitedRoutes feed into
//    Run #2's enrichExploreContext so Run #2 starts on a different route and avoids Run #1's routes.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createExploreActivities,
  formatExploreGoalWithRecon,
  toDiscoveryResult,
} from './src/index.ts';

test('formatExploreGoalWithRecon formats journey, focusRoutes, avoidRoutes, priorFindings, and strips avoided routes', () => {
  const formatted = formatExploreGoalWithRecon(
    'Find regressions across billing flows',
    'Skeptical SaaS admin',
    {
      provider: 'firecrawl',
      title: 'Acme',
      summary: 'SaaS billing & analytics app.',
      routes: ['/', '/pricing', '/checkout', '/settings'],
    },
    {
      targetJourney: {
        id: 'puj_1',
        title: 'Billing Checkout',
        criticality: 'P0',
        routes: ['/checkout', '/billing'],
        description: 'Complete plan upgrade and verify invoice',
      },
      focusRoutes: ['/checkout', '/billing', 'https://evil.example/steal'],
      avoidRoutes: ['/', '/pricing', '/checkout'], // /checkout is in focusRoutes so must NOT be avoided
      priorFindings: ['Header link wraps on /pricing', '500 on /old-export'],
      knownRoutes: ['/', '/pricing', '/checkout', '/team'],
      explorationRound: 2,
      intentConstraints: ['Annual plans keep 20% discount'],
      memoryHints: ['Invoice table paginates at 25 rows'],
    },
  );

  assert.match(formatted, /Target journey: Billing Checkout \[P0\] — Complete plan upgrade and verify invoice/);
  assert.match(formatted, /Focus on uncovered routes: \/checkout, \/billing/);
  assert.doesNotMatch(formatted, /evil\.example/);
  assert.match(formatted, /Already explored \(avoid re-walking unless needed to reach new areas\): \/, \/pricing/);
  assert.doesNotMatch(formatted, /Already explored[^\n]*\/checkout/);
  assert.match(formatted, /Known open issues \(find NEW issues or deeper regressions\):/);
  assert.match(formatted, /- Header link wraps on \/pricing/);
  assert.match(formatted, /Prioritized routes: \/checkout, \/settings, \/team/);
  assert.doesNotMatch(formatted, /Prioritized routes:[^\n]*\/pricing/);
  assert.ok(formatted.length <= 2000, `Expected <= 2000 chars, got ${formatted.length}`);

  const longGoal = formatExploreGoalWithRecon(
    'G'.repeat(900),
    'P'.repeat(250),
    {
      provider: 'http-probe',
      title: 'BigApp',
      summary: 'S'.repeat(600),
      routes: Array.from({ length: 20 }, (_, i) => `/uncovered-route-${i}`),
    },
    {
      targetJourney: { title: 'J'.repeat(150), criticality: 'P0', description: 'D'.repeat(300) },
      focusRoutes: Array.from({ length: 8 }, (_, i) => `/focus-${i}`),
      avoidRoutes: Array.from({ length: 10 }, (_, i) => `/avoid-${i}`),
      priorFindings: ['F1 '.repeat(60), 'F2 '.repeat(60), 'F3 '.repeat(60)],
    },
  );
  assert.ok(longGoal.length <= 2000, `Expected bounded <= 2000 chars, got ${longGoal.length}`);
});

test('toDiscoveryResult extracts normalized same-origin visitedRoutes and appMap', () => {
  const result = toDiscoveryResult(
    {
      ended: 'finished',
      summary: 'Visited pricing and checkout',
      steps: [
        { index: 1, title: 'Open pricing', instruction: 'Go to /pricing', status: 'passed' },
        { index: 2, title: 'Go to checkout', instruction: 'Click upgrade', status: 'passed' },
      ],
      findings: [
        {
          id: 'f1',
          kind: 'issue',
          severity: 2,
          title: 'Checkout coupon error',
          expected: 'Discount applied',
          actual: '500 error',
          reproduction: ['Open /checkout/', 'Apply coupon'],
          path: '/checkout/?plan=pro',
        },
      ],
    },
    [
      { kind: 'agent', api: 'agent.act', screen: { location: 'https://acme.example.com/pricing?ref=nav' } },
      { kind: 'agent', api: 'agent.act', screen: { location: 'https://other.example.com/external' } },
    ],
    [],
    {
      projectId: 'prj_1',
      targetUrl: 'https://acme.example.com',
      startRoute: '/billing/',
    },
  );

  assert.deepEqual(result.visitedRoutes, ['/billing', '/pricing', '/checkout']);
  assert.ok(result.appMap);
  assert.deepEqual(result.appMap.routes, ['/billing', '/pricing', '/checkout']);
  assert.deepEqual(result.appMap.verifiedFlows, ['Open pricing', 'Go to checkout']);
  assert.equal(result.screensPlaced, 3);
});

test('sequential explore activities feed Run #1 visitedRoutes into Run #2 enrichExploreContext', async () => {
  const visitedHistory = new Set();
  const availableRoutes = ['/checkout', '/settings', '/team'];

  const activities = createExploreActivities({
    e2eRoot: '/tmp/unused-e2e-root',
    workDir: '/tmp/unused-work-dir',
    async enrichExploreContext(input) {
      const avoidRoutes = [...visitedHistory];
      const nextRoute = availableRoutes.find((r) => !visitedHistory.has(r)) ?? '/';
      return {
        ...input,
        startRoute: input.startRoute ?? nextRoute,
        focusRoutes: [nextRoute],
        avoidRoutes,
        explorationRound: avoidRoutes.length + 1,
        contextEnriched: true,
      };
    },
    async onDiscoveryComplete({ startRoute, result }) {
      if (startRoute) visitedHistory.add(startRoute);
      for (const route of result.visitedRoutes ?? []) visitedHistory.add(route);
    },
  });

  // Run #1: empty coverage -> picks /checkout
  const run1Input = await activities.enrichExploreContext({
    exploreRunId: 'exp_1',
    workspaceId: 'ws_1',
    projectId: 'prj_1',
    targetUrl: 'https://acme.example.com',
    surface: 'web',
    goal: 'Explore critical flows',
    mode: 'read-only',
    maxSteps: 4,
    timeoutMs: 180_000,
  });
  assert.equal(run1Input.startRoute, '/checkout');
  assert.deepEqual(run1Input.avoidRoutes, []);
  assert.equal(run1Input.contextEnriched, true);

  const run1Result = toDiscoveryResult(
    {
      ended: 'finished',
      summary: 'Explored checkout',
      steps: [{ index: 1, title: 'Open checkout', instruction: 'Inspect /checkout', status: 'passed' }],
      findings: [],
    },
    [],
    [],
    { projectId: 'prj_1', targetUrl: run1Input.targetUrl, startRoute: run1Input.startRoute },
  );
  await activities.persistDiscoveryArtifacts({
    exploreRunId: run1Input.exploreRunId,
    workspaceId: run1Input.workspaceId,
    projectId: run1Input.projectId,
    startRoute: run1Input.startRoute,
    goal: run1Input.goal,
    result: run1Result,
  });

  // Run #2: sees /checkout visited -> picks /settings and puts /checkout in avoidRoutes
  const run2Input = await activities.enrichExploreContext({
    exploreRunId: 'exp_2',
    workspaceId: 'ws_1',
    projectId: 'prj_1',
    targetUrl: 'https://acme.example.com',
    surface: 'web',
    goal: 'Explore critical flows',
    mode: 'read-only',
    maxSteps: 4,
    timeoutMs: 180_000,
  });
  assert.equal(run2Input.startRoute, '/settings');
  assert.deepEqual(run2Input.avoidRoutes, ['/checkout']);
  assert.notEqual(run2Input.startRoute, run1Input.startRoute);
  assert.equal(run2Input.explorationRound, 2);
});
