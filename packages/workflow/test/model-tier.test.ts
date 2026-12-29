import assert from 'node:assert/strict';
import test from 'node:test';
import { modelTierFor, withModelTier } from '../src/runs/e2e/model-tier.ts';

const env = {
  QAARMY_INTERNAL_WORKSPACE_IDS: 'wsp_ours, wsp_bench',
  QAARMY_AGENT_PROVIDER: 'anthropic',
  QAARMY_ANTHROPIC_MODEL: 'claude-sonnet-5-6',
  QAARMY_GEMINI_MODEL: 'gemini-3-flash-preview',
  QAARMY_JUDGE_MODEL: 'global.anthropic.claude-sonnet-4-6',
  QAARMY_INTERNAL_AGENT_MODEL: 'global.anthropic.claude-haiku-4-5-20251001-v1:0',
  QAARMY_INTERNAL_ANTHROPIC_MODEL: 'claude-haiku-4-5-20251001',
  QAARMY_INTERNAL_JUDGE_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  QAARMY_INTERNAL_FAST_MODEL: ' ',
  ANTHROPIC_API_KEY: 'sk-ant-test',
  GEMINI_API_KEY: 'AIza-test',
};

test('a customer Workspace keeps Anthropic + Gemini API keys and supports Opus 5.6 medium thinking override', () => {
  const out = withModelTier({ ...env }, 'wsp_customer');
  assert.equal(out.QAARMY_MODEL_TIER, 'customer');
  assert.equal(out.QAARMY_AGENT_PROVIDER, 'anthropic');
  assert.equal(out.QAARMY_ANTHROPIC_MODEL, 'claude-sonnet-5-6');
  assert.equal(out.QAARMY_AGENT_FALLBACKS, 'anthropic=claude-sonnet-5-6,gemini=gemini-3-flash-preview');
  assert.equal(out.ANTHROPIC_API_KEY, 'sk-ant-test');
  assert.equal(out.GEMINI_API_KEY, 'AIza-test');

  const firstTestOut = withModelTier({ ...env }, 'wsp_customer', {
    explicitTier: 'customer',
    agentModel: 'claude-opus-5-6',
    agentEffort: 'medium',
  });
  assert.equal(firstTestOut.QAARMY_MODEL_TIER, 'customer');
  assert.equal(firstTestOut.QAARMY_AGENT_PROVIDER, 'anthropic');
  assert.equal(firstTestOut.QAARMY_ANTHROPIC_MODEL, 'claude-opus-5-6');
  assert.equal(firstTestOut.QAARMY_AGENT_EFFORT, 'medium');
});

test('a customer Run upgrades bedrock default to rotate across Anthropic + Gemini keys when keys exist', () => {
  const out = withModelTier({ ...env, QAARMY_AGENT_PROVIDER: 'bedrock' }, 'wsp_customer');
  assert.equal(out.QAARMY_MODEL_TIER, 'customer');
  assert.equal(out.QAARMY_AGENT_PROVIDER, 'rotate');
  assert.equal(out.QAARMY_AGENT_FALLBACKS, 'anthropic=claude-sonnet-5-6,gemini=gemini-3-flash-preview');
});

test('a Run with no Workspace, or no internal list, is a customer Run unless explicitTier or hosted QA.army targetUrl is internal', () => {
  assert.equal(modelTierFor(undefined, env), 'customer');
  assert.equal(modelTierFor('wsp_ours', {}), 'customer');
  assert.equal(modelTierFor('wsp_our', env), 'customer');
  assert.equal(modelTierFor('wsp_ephemeral', env, { explicitTier: 'internal' }), 'internal');
  assert.equal(modelTierFor('wsp_ephemeral', {}, { explicitTier: 'internal' }), 'internal');
  assert.equal(modelTierFor('wsp_ephemeral', env, { targetUrl: 'https://app.qa.army/login' }), 'internal');
  assert.equal(modelTierFor('wsp_ephemeral', env, { targetUrl: 'https://opendevicerouter.com/' }), 'internal');
  assert.equal(modelTierFor('wsp_ephemeral', {}, { targetUrl: 'https://app.qa.army/login' }), 'customer');
  assert.equal(modelTierFor('wsp_ephemeral', env, { targetUrl: 'https://example.com/' }), 'customer');

  const selfHosted = withModelTier(
    { QAARMY_AGENT_PROVIDER: 'bedrock', ANTHROPIC_API_KEY: 'sk-self-hosted' },
    'wsp_local',
    { targetUrl: 'https://example.com/' },
  );
  assert.equal(selfHosted.QAARMY_AGENT_PROVIDER, 'bedrock');
  assert.equal(selfHosted.ANTHROPIC_API_KEY, 'sk-self-hosted');
});

test('every internal Workspace forces AWS Bedrock and strips Anthropic/Gemini API keys', () => {
  const input = {
    ...env,
    QAARMY_INTERNAL_AGENT_FALLBACKS: 'bedrock=global.anthropic.claude-haiku-4-5-20251001-v1:0,anthropic=claude-haiku-4-5-20251001',
  };
  const out = withModelTier(input, 'wsp_bench');
  assert.equal(out.QAARMY_MODEL_TIER, 'internal');
  assert.equal(out.QAARMY_AGENT_PROVIDER, 'bedrock');
  assert.equal(out.QAARMY_JUDGE_PROVIDER, 'bedrock');
  assert.equal(out.QAARMY_AGENT_MODEL, 'global.anthropic.claude-haiku-4-5-20251001-v1:0');
  assert.equal(out.QAARMY_JUDGE_MODEL, 'us.anthropic.claude-haiku-4-5-20251001-v1:0');
  assert.equal(out.QAARMY_AGENT_FALLBACKS, 'bedrock=global.anthropic.claude-haiku-4-5-20251001-v1:0');
  assert.equal(out.ANTHROPIC_API_KEY, undefined);
  assert.equal(out.GEMINI_API_KEY, undefined);
  assert.equal(out.QAARMY_FAST_MODEL, undefined, 'a blank internal value changes nothing');
  assert.equal(input.QAARMY_ANTHROPIC_MODEL, 'claude-sonnet-5-6', 'the input env is not mutated');
});
