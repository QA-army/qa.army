import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAnthropicModelId, qaArmyAgent, resolveAgentSelection } from './agent.ts';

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
