// SPDX-License-Identifier: MIT
// Unit tests for recon-seeded explore goals, live `#39` substep streaming (`@@QAARMY_SUBSTEP@@ `),
// post-run ReportStep substep extraction (cache tokens + screen_diff), and `compileExploreTests`.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { qaArmyLiveSubstepReporter } from './e2e/web/lib/live-substeps-reporter.ts';
import {
  LIVE_ACTIVITY_LABELS,
  LIVE_SUBSTEP_PREFIX,
  compileExploreTests,
  createExploreActivities,
  formatExploreGoalWithRecon,
  parseLiveSubstepLine,
  substepsOf,
  toDiscoveryResult,
  toSubstepPayload,
} from './src/index.ts';

test('formatExploreGoalWithRecon injects bounded routes & summary and falls back cleanly when empty', () => {
  const plain = formatExploreGoalWithRecon('Explore checkout', null, undefined);
  assert.equal(plain, 'Explore checkout');

  const emptySeed = formatExploreGoalWithRecon('Explore checkout', 'Careful buyer', {
    provider: 'none',
    routes: [],
    title: null,
    summary: null,
  });
  assert.equal(emptySeed, 'Explore checkout\n\nPersona: Careful buyer');

  const seeded = formatExploreGoalWithRecon('Verify core journeys', 'First-time founder', {
    provider: 'firecrawl',
    title: 'Acme App',
    summary: 'SaaS analytics dashboard with pricing and signup.',
    routes: ['/', '/pricing', 'https://evil.example/phish', '//other.example/x', '/pricing', '/signup', '/docs'],
    sourceCount: 4,
  });
  assert.match(seeded, /^Verify core journeys\n\nPersona: First-time founder/);
  assert.match(seeded, /Recon context:/);
  assert.match(seeded, /Prioritized routes: \/, \/pricing, \/signup, \/docs/);
  assert.doesNotMatch(seeded, /evil\.example/);
  assert.doesNotMatch(seeded, /other\.example/);

  const manyRoutes = Array.from({ length: 30 }, (_, i) => `/route-${i}-with-extra-segment`);
  const bounded = formatExploreGoalWithRecon('A'.repeat(1600), 'P'.repeat(200), {
    provider: 'firecrawl',
    title: 'Huge App',
    summary: 'S'.repeat(500),
    routes: manyRoutes,
  });
  assert.ok(bounded.length <= 2000, `Expected <= 2000 chars, got ${bounded.length}`);
  assert.ok(bounded.startsWith('A'.repeat(100)));
});

test('qaArmyLiveSubstepReporter + executeExploreOrScout streams live #39 substeps and extracts post-run telemetry', async () => {
  const work = mkdtempSync(join(tmpdir(), 'explore-substeps-'));
  const e2eRoot = join(work, 'e2e-root');
  const mobileDir = join(e2eRoot, 'e2e', 'mobile');
  const outDir = join(mobileDir, '.e2e', 'qaarmy', 'exp_live_1');
  await mkdir(outDir, { recursive: true });

  const emitted = [];
  const reporter = qaArmyLiveSubstepReporter({
    env: { QAARMY_USER_PASSWORD: 'SecretPassword!9', QAARMY_USER_EMAIL: 'alice@example.com' },
    write: (line) => emitted.push(line),
  });

  // Drive representative RunEvents matching e2e@0.25.0 shapes.
  reporter.onEvent({
    seq: 1,
    at: '2026-12-09T05:00:00.000Z',
    type: 'explore',
    progress: { phase: 'step-started', step: { index: 1, title: 'Open /pricing', instruction: 'Navigate to /pricing' } },
  });
  reporter.onEvent({
    seq: 2,
    at: '2026-12-09T05:00:00.100Z',
    type: 'step',
    progress: { phase: 'activity', api: 'agent.act', activity: 'observe', identity: { attemptId: 'att_1', attemptIndex: 1, stepId: 'stp_1', stepIndex: 1 } },
  });
  reporter.onEvent({
    seq: 3,
    at: '2026-12-09T05:00:00.200Z',
    type: 'step',
    progress: { phase: 'activity', api: 'agent.act', activity: 'model', identity: { attemptId: 'att_1', attemptIndex: 1, stepId: 'stp_1', stepIndex: 1 } },
  });
  reporter.onEvent({
    seq: 4,
    at: '2026-12-09T05:00:00.800Z',
    type: 'step',
    progress: {
      phase: 'event',
      api: 'agent.act',
      identity: { attemptId: 'att_1', attemptIndex: 1, stepId: 'stp_1', stepIndex: 1 },
      event: {
        kind: 'model',
        startedAt: '2026-12-09T05:00:00.200Z',
        durationMs: 600,
        status: 'passed',
        inputTokens: 1200,
        outputTokens: 85,
        reasoning: 'Clicking pricing link for alice@example.com with SecretPassword!9',
      },
    },
  });
  reporter.onEvent({
    seq: 5,
    at: '2026-12-09T05:00:00.900Z',
    type: 'step',
    progress: { phase: 'replay', api: 'agent.act', active: true, identity: { attemptId: 'att_1', attemptIndex: 1, stepId: 'stp_1', stepIndex: 1 } },
  });

  assert.equal(emitted.length, 5);
  assert.ok(emitted.every((l) => l.startsWith(LIVE_SUBSTEP_PREFIX)));
  assert.doesNotMatch(emitted.join('\n'), /SecretPassword!9/);
  assert.doesNotMatch(emitted.join('\n'), /alice@example\.com/);

  // Include a synthetic live line carrying cache_read_tokens & screen_diff to verify parser parity.
  emitted.push(
    `${LIVE_SUBSTEP_PREFIX}${JSON.stringify({
      source: 'model',
      tag: 'model',
      took_ms: 420,
      tokens: { input: 2400, output: 110 },
      cache_read_tokens: 1800,
      cache_write_tokens: 200,
      screen_diff: '/pricing: + "Pro $149/mo"',
      live_activity: 'action',
      reasoning: 'Verified Pro plan card appeared',
      decision: 'allowed',
      label: 'Model call 2',
    })}`,
  );

  // Write canonical report.json with both run.explore and run.results[0].attempts[0].steps.
  const reportJson = {
    schemaVersion: 'report-1',
    run: {
      id: 'run_1',
      status: 'passed',
      exitCode: 0,
      explore: {
        goal: 'Explore pricing',
        ended: 'finished',
        summary: 'Pricing renders cleanly',
        steps: [
          { index: 1, title: 'Open /pricing', instruction: 'Navigate to /pricing', status: 'passed', summary: 'Pricing loaded' },
        ],
        findings: [],
      },
      results: [
        {
          testId: 'explore',
          kind: 'test',
          titlePath: ['Explore pricing'],
          file: 'explore',
          selected: true,
          status: 'passed',
          attempts: [
            {
              index: 1,
              status: 'passed',
              startedAt: '2026-12-09T05:00:00.000Z',
              durationMs: 1200,
              artifacts: [],
              steps: [
                { id: 's0', index: 1, kind: 'app', api: 'app.open', label: '', status: 'passed', startedAt: '2026-12-09T05:00:00.000Z', durationMs: 100, artifacts: [] },
                {
                  id: 's1',
                  index: 2,
                  kind: 'agent',
                  api: 'agent.act',
                  label: 'Navigate to /pricing',
                  status: 'passed',
                  startedAt: '2026-12-09T05:00:00.100Z',
                  durationMs: 1100,
                  artifacts: [],
                  model: {
                    provider: 'amazon-bedrock',
                    model: 'claude-sonnet',
                    calls: 1,
                    inputTokens: 1200,
                    outputTokens: 85,
                    cacheReadTokens: 900,
                    cacheWriteTokens: 150,
                  },
                  screen: {
                    location: 'https://preview.example.com/pricing',
                    nodes: 42,
                    since: 1,
                    changes: ['added heading "Pricing"', 'added button "Start Pro"'],
                    more: 2,
                  },
                  events: [
                    {
                      kind: 'model',
                      startedAt: '2026-12-09T05:00:00.200Z',
                      durationMs: 600,
                      status: 'passed',
                      inputTokens: 1200,
                      outputTokens: 85,
                      reasoning: 'Inspecting pricing tiers',
                    },
                    {
                      kind: 'engine',
                      startedAt: '2026-12-09T05:00:00.850Z',
                      durationMs: 120,
                      status: 'passed',
                      name: 'click',
                      detail: 'click link "Pricing"',
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      errors: [],
    },
  };
  await writeFile(join(outDir, 'report.json'), JSON.stringify(reportJson), 'utf8');

  try {
    const receivedSubsteps = [];
    let seenLiveEnv = false;
    const activities = createExploreActivities({
      e2eRoot,
      workDir: join(work, 'work'),
      onSubstep: (ev) => {
        receivedSubsteps.push(ev);
      },
      spawn: async (_cmd, _args, opts) => {
        seenLiveEnv = opts.env.QAARMY_LIVE_SUBSTEPS === '1';
        for (const line of emitted) opts.onLine?.(line);
        return 0;
      },
    });

    const res = await activities.executeExploreOrScout({
      run: {
        exploreRunId: 'exp_live_1',
        runId: 'run_live_1',
        workspaceId: 'ws_1',
        projectId: 'prj_1',
        targetUrl: 'https://preview.example.com',
        surface: 'web',
        goal: 'Explore pricing',
        mode: 'read-only',
        maxSteps: 6,
        timeoutMs: 180_000,
        reconSeed: { provider: 'firecrawl', routes: ['/pricing', '/signup'], summary: 'Marketing site' },
      },
      lease: { leaseId: 'local-chromium:exp_live_1', provider: 'local-chromium', poolId: 'prcheck' },
    });

    assert.equal(seenLiveEnv, true);
    assert.equal(receivedSubsteps.length, 6);
    assert.equal(receivedSubsteps[1].payload.live_activity, 'observe');
    assert.equal(LIVE_ACTIVITY_LABELS[receivedSubsteps[1].payload.live_activity], 'Reading screen…');
    assert.equal(receivedSubsteps[2].payload.live_activity, 'model');
    assert.equal(LIVE_ACTIVITY_LABELS[receivedSubsteps[2].payload.live_activity], 'Thinking…');
    assert.equal(receivedSubsteps[3].payload.reasoning, 'Clicking pricing link for ••• with •••');
    assert.equal(receivedSubsteps[4].payload.live_activity, 'replay');
    assert.equal(LIVE_ACTIVITY_LABELS[receivedSubsteps[4].payload.live_activity], 'Replaying cached step…');
    assert.equal(receivedSubsteps[5].payload.live_activity, 'action');
    assert.equal(receivedSubsteps[5].payload.cache_read_tokens, 1800);
    assert.equal(receivedSubsteps[5].payload.cache_write_tokens, 200);
    assert.equal(receivedSubsteps[5].payload.screen_diff, '/pricing: + "Pro $149/mo"');
    assert.equal(receivedSubsteps[5].payload.decision, 'allowed');

    // Verify post-run extraction attached full #39 substeps + observedUrl onto observedSteps.
    assert.equal(res.observedSteps?.length, 1);
    assert.equal(res.observedSteps[0].observedUrl, 'https://preview.example.com/pricing');
    const postSubsteps = res.observedSteps[0].substeps;
    assert.ok(postSubsteps && postSubsteps.length === 2);
    assert.equal(postSubsteps[0].cache_read_tokens, 900);
    assert.equal(postSubsteps[0].cache_write_tokens, 150);
    assert.equal(postSubsteps[0].reasoning, 'Inspecting pricing tiers');
    assert.deepEqual(postSubsteps[0].tokens, { input: 1200, output: 85 });
    assert.match(String(postSubsteps[1].screen_diff), /https:\/\/preview\.example\.com\/pricing: added heading "Pricing"; added button "Start Pro" \(\+2 more\)/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('substepsOf + toSubstepPayload preserve #39 telemetry on check assertions and handle parseLiveSubstepLine edge cases', () => {
  const activities = substepsOf({
    id: 'chk_1',
    index: 1,
    kind: 'assertion',
    api: 'agent.assert',
    label: 'Pricing heading is visible',
    status: 'passed',
    startedAt: '2026-12-09T05:00:00.000Z',
    durationMs: 320,
    explanation: 'Heading "Pricing" is visible',
    artifacts: [],
    screen: { location: '/pricing', nodes: 18, changes: ['added heading "Pricing"'] },
    events: [
      { kind: 'policy', startedAt: '2026-12-09T05:00:00.010Z', durationMs: 0, status: 'passed', name: 'vision.pixels', decision: 'allowed' },
      { kind: 'model', startedAt: '2026-12-09T05:00:00.050Z', durationMs: 250, status: 'passed', inputTokens: 500, outputTokens: 20, cacheReadTokens: 400, reasoning: 'Saw Pricing heading' },
    ],
  });
  const payloads = activities.map(toSubstepPayload);
  assert.equal(payloads[0].source, 'policy');
  assert.equal(payloads[0].decision, 'allowed');
  assert.equal(payloads[1].cache_read_tokens, 400);
  assert.equal(payloads[2].source, 'check');
  assert.equal(payloads[2].screen_diff, '/pricing: added heading "Pricing"');

  assert.equal(parseLiveSubstepLine('not-prefixed', { exploreRunId: 'e1' }), null);
  assert.equal(parseLiveSubstepLine(`${LIVE_SUBSTEP_PREFIX}{bad json`, { exploreRunId: 'e1' }), null);
});

test('compileExploreTests compiles multi-route tests, single-route fallback, severity<=2 repro_* only, and appMap', () => {
  // 1. Multi-route trace + mixed severities (<=2 included, >=3 excluded) + redirect extraction
  const multi = compileExploreTests({
    targetUrl: 'https://app.example.com/',
    goal: 'Explore onboarding journeys',
    updatedAt: '2026-12-09T05:30:00.000Z',
    reconSeed: { provider: 'firecrawl', routes: ['/', '/pricing', '/signup', '/docs'] },
    result: {
      ended: 'finished',
      summary: 'Explored 4 routes',
      stepsCompleted: 4,
      screensPlaced: 4,
      newScreens: 0,
      observedSteps: [
        { title: 'Open /', instruction: 'Open /', status: 'passed', summary: 'Hero visible', observedUrl: 'https://app.example.com/' },
        { title: 'Check /pricing', instruction: 'Open /old-pricing and check plans', status: 'passed', summary: 'Plans visible', observedUrl: 'https://app.example.com/pricing' },
        { title: 'Submit /signup', instruction: 'Open /signup and submit form', status: 'failed', summary: '500 on submit', observedUrl: 'https://app.example.com/signup' },
        { title: 'Read /docs', instruction: 'Navigate to /docs', status: 'passed', summary: 'Docs loaded', observedUrl: 'https://app.example.com/docs' },
      ],
      findings: [
        {
          id: 'f_crit',
          kind: 'issue',
          severity: 1,
          title: 'Signup crashes on submit',
          expected: 'Account created',
          actual: 'HTTP 500 banner shown',
          reproduction: ['Fill email', 'Click Create Account'],
          path: '/signup',
        },
        {
          id: 'f_high',
          kind: 'issue',
          severity: 2,
          title: 'Pro CTA unresponsive',
          expected: 'Navigates to checkout',
          actual: 'Button does nothing',
          reproduction: ['Click Start Pro'],
          path: '/pricing',
        },
        {
          id: 'f_med',
          kind: 'issue',
          severity: 3,
          title: 'Footer link wraps awkwardly',
          expected: 'Single line',
          actual: 'Wraps onto two lines',
          reproduction: ['Scroll to footer'],
          path: '/pricing',
        },
        {
          id: 'f_low',
          kind: 'warning',
          severity: 4,
          title: 'Minor spacing',
          expected: '8px gap',
          actual: '4px gap',
          reproduction: ['Inspect header'],
          path: '/',
        },
      ],
    },
  });

  assert.equal(multi.tests.length, 3);
  assert.ok(multi.tests.every((t) => t.startRoute !== '/signup'), 'Failed explore steps must not be compiled into Saved Tests');
  assert.ok(multi.tests.every((t) => t.steps.length >= 2 && t.steps.some((s) => s.type === 'act') && t.steps.some((s) => s.type === 'assert')));
  assert.ok(multi.tests.every((t) => t.steps.every((s) => s.replayHint?.observedUrl && s.replayHint.stepIndex >= 1 && s.replayHint.cacheHint.startsWith('e2e-explore:'))));
  assert.equal(multi.confirmedReproCandidates.length, 2);
  assert.deepEqual(
    multi.confirmedReproCandidates.map((c) => c.findingId),
    ['f_crit', 'f_high'],
  );
  assert.ok(multi.confirmedReproCandidates.every((c) => c.testId.startsWith('repro_') && c.severity <= 2));
  assert.ok(multi.appMap.routes.includes('/pricing'));
  assert.ok(multi.appMap.routes.includes('/signup'));
  assert.deepEqual(multi.appMap.redirects, [{ from: '/old-pricing', to: '/pricing' }]);
  assert.equal(multi.appMap.verifiedFlows.length, 3);
  assert.equal(multi.appMap.updatedAt, '2026-12-09T05:30:00.000Z');

  // 2. Single-route / empty-steps fallback -> 1 deterministic test
  const single = compileExploreTests({
    targetUrl: 'https://app.example.com/',
    updatedAt: '2026-12-09T05:30:00.000Z',
    result: toDiscoveryResult({ ended: 'finished', summary: 'Empty explore', steps: [], findings: [] }),
  });
  assert.equal(single.tests.length, 1);
  assert.equal(single.tests[0].startRoute, '/');
  assert.equal(single.confirmedReproCandidates.length, 0);
  assert.deepEqual(single.appMap.routes, ['/']);

  // 3. Rejects inconclusive explore summaries and avoids unbalanced trailing quotes
  const inconclusive = compileExploreTests({
    targetUrl: 'https://example.com/',
    updatedAt: '2026-12-15T00:00:00.000Z',
    result: {
      ended: 'finished',
      summary: 'Explored /',
      stepsCompleted: 2,
      screensPlaced: 1,
      newScreens: 0,
      observedSteps: [
        {
          title: 'Check paragraphs',
          instruction: 'Inspect /',
          status: 'passed',
          summary: 'The Arabic and Chinese paragraphs show as blank space with only stray dots, so I could not confirm display.',
          observedUrl: 'https://example.com/',
        },
        {
          title: 'Open Learn more',
          instruction: 'Click Learn more',
          status: 'passed',
          summary:
            'The English, French, Russian and Spanish paragraphs render cleanly on the landing page with clear spacing and all navigation controls visible, and clicking Learn more opened the IANA "Example Domains" documentation page.',
          observedUrl: 'https://example.com/',
        },
      ],
      findings: [],
    },
  });
  assert.equal(inconclusive.tests.length, 1);
  const firstAssert = inconclusive.tests[0].steps.find((s) => s.type === 'assert');
  assert.ok(firstAssert);
  assert.equal((firstAssert.instruction.match(/"/g) ?? []).length % 2, 0);
  assert.doesNotMatch(firstAssert.instruction, /blank space|could not confirm/i);

  // 4. Rejects "missing from the/this/a page|screen" summaries as inconclusive
  for (const phrase of [
    'Save button is missing from the page',
    'Menu item is missing from the screen',
    'Checkout CTA is missing from this page',
    'Banner is missing from a screen',
    'Badge is missing from page',
  ]) {
    const missing = compileExploreTests({
      targetUrl: 'https://example.com/',
      updatedAt: '2026-12-15T00:00:00.000Z',
      result: {
        ended: 'finished',
        summary: 'Explored /cart',
        stepsCompleted: 1,
        screensPlaced: 1,
        newScreens: 0,
        observedSteps: [
          {
            title: 'Open the cart',
            instruction: 'Open the cart',
            status: 'PASSED',
            summary: phrase,
            observedUrl: 'https://example.com/cart',
          },
        ],
        findings: [],
      },
    });
    const assertStep = missing.tests[0]?.steps.find((s) => s.type === 'assert');
    assert.ok(assertStep, `expected assert step for "${phrase}"`);
    assert.match(assertStep.title, /^Verify \/cart displays its Cart heading, primary content, and navigation with no error banner$/);
  }
});
