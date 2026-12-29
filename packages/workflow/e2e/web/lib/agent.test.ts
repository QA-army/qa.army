import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyAnthropicPromptCacheControl,
  applyBedrockAdaptiveReasoning,
  applyBedrockPromptCachePoints,
  classifyStepComplexity,
  DEFAULT_ANTHROPIC_JUDGE_MODEL,
  DEFAULT_BEDROCK_JUDGE_MODEL,
  DEFAULT_GEMINI_JUDGE_MODEL,
  normalizeAnthropicModelId,
  parseRelativeNavigationStep,
  QA_ARMY_SYSTEM,
  qaArmyAgent,
  qaArmyFastAgent,
  resolveAgentSelection,
  resolveFastSelection,
  resolveJudgeSelection,
  secondLookModel,
  supportsBedrockAdaptiveReasoning,
  visionFor,
} from './agent.ts';

test('defaults to bedrock when no direct API keys or provider are configured', () => {
  const selection = resolveAgentSelection({});
  assert.deepEqual(selection, { provider: 'bedrock', modelId: 'us.anthropic.claude-sonnet-5-5' });
  const agent = qaArmyAgent({});
  assert.ok('providerOptions' in agent);
});

test('selects anthropic with normalized model ID and omits bedrock providerOptions', () => {
  const selection = resolveAgentSelection({
    QAARMY_AGENT_PROVIDER: 'anthropic',
    QAARMY_AGENT_MODEL: 'us.anthropic.claude-sonnet-5-5',
    ANTHROPIC_API_KEY: 'test-anthropic-key',
  });
  assert.deepEqual(selection, { provider: 'anthropic', modelId: 'claude-sonnet-5-5', apiKey: 'test-anthropic-key' });
  assert.equal(normalizeAnthropicModelId('global.anthropic.claude-sonnet-5-5'), 'claude-sonnet-5-5');
  assert.equal(
    normalizeAnthropicModelId('us.anthropic.claude-haiku-4-5-20251001-v1:0'),
    'claude-haiku-4-5-20251001',
  );
  assert.equal(
    normalizeAnthropicModelId('global.anthropic.claude-3-5-sonnet-20241022-v2:0'),
    'claude-3-5-sonnet-20241022',
  );
  const judgeSelection = resolveJudgeSelection({
    QAARMY_AGENT_PROVIDER: 'anthropic',
    ANTHROPIC_API_KEY: 'test-anthropic-key',
    QAARMY_STEP_ROUTING: 'on',
    QAARMY_JUDGE_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  });
  assert.equal(judgeSelection.modelId, 'claude-haiku-4-5-20251001');
  const agent = qaArmyAgent({ ANTHROPIC_API_KEY: 'test-anthropic-key' }, { key: 'run_1', context: null, steps: [] });
  assert.equal('providerOptions' in agent, false);
});

test('selects gemini with gemini-4-neon default and omits bedrock providerOptions', () => {
  const selection = resolveAgentSelection({
    QAARMY_AGENT_PROVIDER: 'google',
    GEMINI_API_KEY: 'test-gemini-key',
  });
  assert.deepEqual(selection, { provider: 'gemini', modelId: 'gemini-4-neon', apiKey: 'test-gemini-key' });
  const agent = qaArmyAgent({ GEMINI_API_KEY: 'test-gemini-key' }, { key: 'run_2', context: null, steps: [] });
  assert.equal('providerOptions' in agent, false);
});

test('rotate balances deterministically across runs when both keys exist and falls back when only one exists', () => {
  const providers = new Set<string>();
  for (let i = 0; i < 20; i++) {
    providers.add(resolveAgentSelection(
      { QAARMY_AGENT_PROVIDER: 'rotate', ANTHROPIC_API_KEY: 'a-key', GEMINI_API_KEY: 'g-key' },
      { key: `run_${i}` },
    ).provider);
  }
  assert.deepEqual(providers, new Set(['anthropic', 'gemini']));
  assert.equal(
    resolveAgentSelection({ QAARMY_AGENT_PROVIDER: 'rotate', GEMINI_API_KEY: 'g-key' }, { key: 'run_x' }).provider,
    'gemini',
  );
});

test('fails closed when direct provider or rotate lacks required API keys', () => {
  assert.throws(() => resolveAgentSelection({ QAARMY_AGENT_PROVIDER: 'anthropic' }), /ANTHROPIC_API_KEY/);
  assert.throws(() => resolveAgentSelection({ QAARMY_AGENT_PROVIDER: 'gemini' }), /GEMINI_API_KEY/);
  assert.throws(() => resolveAgentSelection({ QAARMY_AGENT_PROVIDER: 'rotate' }), /ANTHROPIC_API_KEY or GEMINI_API_KEY/);
});

test('resolveJudgeSelection & resolveFastSelection keep primary by default and route to Haiku/Flash when configured', () => {
  const bedrockDefault = resolveJudgeSelection({});
  assert.deepEqual(bedrockDefault, { provider: 'bedrock', modelId: 'us.anthropic.claude-sonnet-5-5' });

  const bedrockHaiku = resolveJudgeSelection({ QAARMY_STEP_ROUTING: 'on' });
  assert.deepEqual(bedrockHaiku, { provider: 'bedrock', modelId: DEFAULT_BEDROCK_JUDGE_MODEL });

  const bedrockExplicit = resolveJudgeSelection({
    QAARMY_JUDGE_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  });
  assert.deepEqual(bedrockExplicit, { provider: 'bedrock', modelId: 'us.anthropic.claude-haiku-4-5-20251001-v1:0' });

  const anthropicHaiku = resolveJudgeSelection({
    QAARMY_AGENT_PROVIDER: 'anthropic',
    ANTHROPIC_API_KEY: 'a-key',
    QAARMY_STEP_ROUTING: 'on',
  });
  assert.deepEqual(anthropicHaiku, { provider: 'anthropic', modelId: DEFAULT_ANTHROPIC_JUDGE_MODEL, apiKey: 'a-key' });

  const geminiFlash = resolveJudgeSelection({
    QAARMY_AGENT_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'g-key',
    QAARMY_STEP_ROUTING: 'on',
  });
  assert.deepEqual(geminiFlash, { provider: 'gemini', modelId: DEFAULT_GEMINI_JUDGE_MODEL, apiKey: 'g-key' });

  const fastOverride = resolveFastSelection({
    QAARMY_STEP_ROUTING: 'on',
    QAARMY_FAST_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  });
  assert.equal(fastOverride.modelId, 'us.anthropic.claude-haiku-4-5-20251001-v1:0');

  const disabled = resolveJudgeSelection({
    QAARMY_STEP_ROUTING: 'off',
    QAARMY_JUDGE_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  });
  assert.equal(disabled.modelId, 'us.anthropic.claude-sonnet-5-5');

  const fastAgent = qaArmyFastAgent({ QAARMY_STEP_ROUTING: 'on' });
  assert.equal(fastAgent.maxSteps, 20);
  assert.equal('providerOptions' in fastAgent, false);
});

test('secondLookModel returns primary model plus fastModel matching resolveFastSelection', () => {
  const defaultLook = secondLookModel({});
  assert.equal(defaultLook.fastModel, defaultLook.model);

  const routedLook = secondLookModel({ QAARMY_STEP_ROUTING: 'on' });
  assert.notEqual(routedLook.fastModel, routedLook.model);
  assert.equal((routedLook.fastModel as { modelId?: string }).modelId, DEFAULT_BEDROCK_JUDGE_MODEL);
  assert.equal((routedLook.model as { modelId?: string }).modelId, 'us.anthropic.claude-sonnet-5-5');

  const customFastLook = secondLookModel({
    QAARMY_AGENT_PROVIDER: 'anthropic',
    ANTHROPIC_API_KEY: 'a-key',
    QAARMY_STEP_ROUTING: 'on',
    QAARMY_FAST_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  });
  assert.notEqual(customFastLook.fastModel, customFastLook.model);
  assert.equal((customFastLook.fastModel as { modelId?: string }).modelId, 'claude-haiku-4-5-20251001');
  assert.equal((customFastLook.model as { modelId?: string }).modelId, 'claude-sonnet-5-6');

  const disabledLook = secondLookModel({
    QAARMY_STEP_ROUTING: 'off',
    QAARMY_FAST_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  });
  assert.equal(disabledLook.fastModel, disabledLook.model);
});

test('classifyStepComplexity routes simple clicks/asserts to fast tier and multi-step/login/setup to default tier', () => {
  assert.equal(classifyStepComplexity({ type: 'act', title: 'Click Pricing in the header' }), 'simple');
  assert.equal(classifyStepComplexity({ type: 'assert', title: 'The pricing heading is visible' }), 'simple');
  assert.equal(classifyStepComplexity({ type: 'screenshot', title: 'Landing page' }), 'simple');
  assert.equal(classifyStepComplexity({ type: 'login', title: 'Log in' }), 'complex');
  assert.equal(classifyStepComplexity({ type: 'act', title: 'Click Sign in', setup: true }), 'complex');
  assert.equal(classifyStepComplexity({ type: 'act', title: 'Open menu and then click Billing' }), 'complex');
  assert.equal(classifyStepComplexity({ type: 'act', title: 'Fill out the checkout form and submit order' }), 'complex');
  assert.equal(classifyStepComplexity({ type: 'act', title: 'Click the card', evidence: { dom: true, explore: true } }), 'complex');
  assert.equal(classifyStepComplexity({ type: 'act', title: 'Scroll down until Pricing appears' }), 'complex');
  assert.equal(classifyStepComplexity({ type: 'act', title: 'Scroll to the footer' }), 'complex');
  assert.equal(classifyStepComplexity({ type: 'act', title: 'Wait until the modal closes' }), 'complex');
});

test('visionFor includes observation.address (true) for DOM evidence and URL/origin/domain/address-bar assertions', () => {
  assert.equal(visionFor({ type: 'assert', title: 'Pricing heading is visible' }), 'only');
  assert.equal(visionFor({ type: 'assert', title: 'Pricing heading is visible', evidence: { dom: true } }), true);
  assert.equal(visionFor({ type: 'assert', title: 'The page remains on the same target origin' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'The URL path is /pricing' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'The domain matches qa.army' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'The address bar shows /login' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'Matches target origin after redirect' }), true);
});

test('applyBedrockPromptCachePoints injects cachePoint on system and marked turns up to Bedrock 4-point limit', () => {
  const prompt: { role: string; content: unknown; providerOptions?: Record<string, unknown> }[] = [
    { role: 'system', content: 'sys1' },
    { role: 'system', content: 'sys2', providerOptions: { existing: { a: 1 } } },
    { role: 'user', content: [{ type: 'text', text: 'turn 1' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
    { role: 'user', content: [{ type: 'text', text: 'turn 2' }], providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } },
    { role: 'user', content: [{ type: 'text', text: 'turn 3' }], providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } },
    { role: 'user', content: [{ type: 'text', text: 'turn 4' }], providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } },
  ];
  const out = applyBedrockPromptCachePoints(prompt);
  assert.deepEqual(out[0]?.providerOptions?.bedrock, { cachePoint: { type: 'default' } });
  assert.deepEqual(out[1]?.providerOptions?.bedrock, { cachePoint: { type: 'default' } });
  assert.deepEqual(out[1]?.providerOptions?.existing, { a: 1 });
  assert.equal(out[2]?.providerOptions, undefined);
  assert.deepEqual(out[4]?.providerOptions?.bedrock, { cachePoint: { type: 'default' } });
  assert.deepEqual(out[5]?.providerOptions?.bedrock, { cachePoint: { type: 'default' } });
  // 5th breakpoint would exceed Bedrock's 4-point limit, so it is omitted cleanly.
  assert.equal(out[6]?.providerOptions?.bedrock, undefined);
});

test('supportsBedrockAdaptiveReasoning and applyBedrockAdaptiveReasoning exclude Haiku and guard mixed primary+judge agents', () => {
  assert.equal(supportsBedrockAdaptiveReasoning('us.anthropic.claude-sonnet-5-5'), true);
  assert.equal(supportsBedrockAdaptiveReasoning('global.anthropic.claude-opus-4-6-v1'), true);
  assert.equal(supportsBedrockAdaptiveReasoning('us.anthropic.claude-opus-4-6-v1'), true);
  assert.equal(supportsBedrockAdaptiveReasoning('global.anthropic.claude-sonnet-4-6'), true);
  assert.equal(supportsBedrockAdaptiveReasoning('us.anthropic.claude-haiku-4-5-20251001-v1:0'), false);
  assert.equal(supportsBedrockAdaptiveReasoning('global.anthropic.claude-haiku-4-5-20251001-v1:0'), false);
  assert.equal(supportsBedrockAdaptiveReasoning('us.anthropic.claude-sonnet-4-5-20250929-v1:0'), false);
  assert.equal(supportsBedrockAdaptiveReasoning('qwen.qwen3-vl-235b-a22b'), false);

  const added = applyBedrockAdaptiveReasoning({ other: { ok: true } }, true);
  assert.deepEqual(added, {
    other: { ok: true },
    bedrock: { reasoningConfig: { type: 'adaptive', display: 'summarized' } },
  });

  const stripped = applyBedrockAdaptiveReasoning(
    { bedrock: { reasoningConfig: { type: 'adaptive', display: 'summarized' }, extra: 1 }, other: true },
    false,
  );
  assert.deepEqual(stripped, { bedrock: { extra: 1 }, other: true });

  assert.equal(
    applyBedrockAdaptiveReasoning({ bedrock: { reasoningConfig: { type: 'adaptive' } } }, false),
    undefined,
  );

  // Opus 4.6 primary + Opus 4.6 judge keeps top-level providerOptions.
  const opusBoth = qaArmyAgent({
    QAARMY_AGENT_MODEL: 'global.anthropic.claude-opus-4-6-v1',
    QAARMY_JUDGE_MODEL: 'us.anthropic.claude-opus-4-6-v1',
  });
  assert.ok('providerOptions' in opusBoth);

  // Opus 4.6 primary + Haiku 4.5 judge omits top-level providerOptions so e2e never forwards adaptive thinking to Haiku.
  const opusWithHaikuJudge = qaArmyAgent({
    QAARMY_AGENT_MODEL: 'global.anthropic.claude-opus-4-6-v1',
    QAARMY_JUDGE_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  });
  assert.equal('providerOptions' in opusWithHaikuJudge, false);

  // Haiku 4.5 primary also omits top-level providerOptions.
  const haikuPrimary = qaArmyAgent({
    QAARMY_AGENT_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  });
  assert.equal('providerOptions' in haikuPrimary, false);
});

test('parseRelativeNavigationStep handles relative paths and same-origin full URLs only', () => {
  assert.equal(parseRelativeNavigationStep('Navigate to /pricing on the current origin.'), '/pricing');
  assert.equal(parseRelativeNavigationStep('Open //evil.example/foo', 'https://theanshumdev.site'), null);
  assert.equal(parseRelativeNavigationStep('Open https://theanshumdev.site/', 'https://theanshumdev.site'), '/');
  assert.equal(
    parseRelativeNavigationStep('Open https://theanshumdev.site/projects?tab=ai#top.', 'https://theanshumdev.site/'),
    '/projects?tab=ai#top',
  );
  assert.equal(parseRelativeNavigationStep('Open https://other.example/dashboard', 'https://theanshumdev.site'), null);
  assert.equal(parseRelativeNavigationStep('Open https://theanshumdev.site/', undefined), null);
  assert.match(QA_ARMY_SYSTEM, /tap_at/);
  assert.match(QA_ARMY_SYSTEM, /NOT_ACTIONABLE/);
  assert.match(QA_ARMY_SYSTEM, /#n123/);
});

test('applyAnthropicPromptCacheControl caches the system prompt and the last two turns for the direct Anthropic API', () => {
  const prompt: { role: string; content: unknown; providerOptions?: Record<string, unknown> }[] = [
    { role: 'system', content: 'sys1' },
    { role: 'system', content: 'sys2', providerOptions: { existing: { a: 1 } } },
    { role: 'user', content: [{ type: 'text', text: 'turn 1' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
    { role: 'tool', content: [] },
    { role: 'user', content: [{ type: 'text', text: 'turn 2' }] },
  ];
  const out = applyAnthropicPromptCacheControl(prompt);
  const ephemeral = { cacheControl: { type: 'ephemeral' } };
  assert.equal(out[0]?.providerOptions, undefined);
  assert.deepEqual(out[1]?.providerOptions?.anthropic, ephemeral);
  assert.deepEqual(out[1]?.providerOptions?.existing, { a: 1 });
  assert.equal(out[2]?.providerOptions, undefined);
  assert.equal(out[3]?.providerOptions, undefined);
  assert.deepEqual(out[4]?.providerOptions?.anthropic, ephemeral);
  assert.deepEqual(out[5]?.providerOptions?.anthropic, ephemeral);
  assert.equal(prompt[5]?.providerOptions, undefined, 'the input prompt is not mutated');
});

test('applyAnthropicPromptCacheControl never exceeds Anthropic\'s four breakpoints', () => {
  const mark = { anthropic: { cacheControl: { type: 'ephemeral' } } };
  const prompt: { role: string; content: unknown; providerOptions?: Record<string, unknown> }[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'a', providerOptions: mark },
    { role: 'user', content: 'b', providerOptions: mark },
    { role: 'user', content: 'c', providerOptions: mark },
    { role: 'assistant', content: 'd' },
    { role: 'user', content: 'e' },
  ];
  const out = applyAnthropicPromptCacheControl(prompt);
  const count = out.filter((m) => 'cacheControl' in ((m.providerOptions?.anthropic ?? {}) as Record<string, unknown>)).length;
  assert.equal(count, 4);
  const full = applyAnthropicPromptCacheControl([...prompt.slice(0, 4), { role: 'user', content: 'x', providerOptions: mark }]);
  assert.equal(full.filter((m) => 'cacheControl' in ((m.providerOptions?.anthropic ?? {}) as Record<string, unknown>)).length, 4);
});

test('visionFor reads the page for a claim about a whole set, which one screenshot may not hold', () => {
  assert.equal(visionFor({ type: 'assert', title: 'The page lists Free, Hobby, Startup, Boost and Enterprise' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'The page lists Free, Hobby and Startup' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'The page lists Free, Hobby or Startup' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'The page lists Free, Hobby, and Startup' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'All five plans are shown' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'Every pricing plan has a Start button' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'Five plans are listed on the pricing page' }), true);
  assert.equal(visionFor({ type: 'assert', title: 'The Hobby plan shows $39/mo' }), 'only');
  assert.equal(visionFor({ type: 'assert', title: 'The price is $1,000 and includes support' }), 'only');
  assert.equal(visionFor({ type: 'assert', title: 'The heading is visible, and the CTA is visible' }), 'only');
  assert.equal(visionFor({ type: 'assert', title: 'Free and Hobby plans are visible' }), 'only');
  assert.equal(visionFor({ type: 'assert', title: 'Pricing heading is visible' }), 'only');
  assert.equal(visionFor({ type: 'act', title: 'Click Free, Hobby, Startup and Boost tabs' }), 'only');
  assert.equal(visionFor({ type: 'act', title: 'Click Free, Hobby and Startup tabs' }), 'only');
});
