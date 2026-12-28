import assert from 'node:assert/strict';
import test from 'node:test';
import { modelTierFor, withModelTier } from '../src/runs/e2e/model-tier.ts';

const env = {
  QAARMY_INTERNAL_WORKSPACE_IDS: 'wsp_ours, wsp_bench',
  QAARMY_AGENT_PROVIDER: 'anthropic',
  QAARMY_ANTHROPIC_MODEL: 'claude-sonnet-5-6',
  QAARMY_JUDGE_MODEL: 'global.anthropic.claude-sonnet-4-6',
  QAARMY_INTERNAL_ANTHROPIC_MODEL: 'claude-haiku-4-5-20251001',
  QAARMY_INTERNAL_JUDGE_MODEL: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  QAARMY_INTERNAL_FAST_MODEL: ' ',
};

test('a customer Workspace keeps every customer model setting', () => {
  const out = withModelTier({ ...env }, 'wsp_customer');
  assert.equal(out.QAARMY_MODEL_TIER, 'customer');
  assert.equal(out.QAARMY_ANTHROPIC_MODEL, 'claude-sonnet-5-6');
  assert.equal(out.QAARMY_JUDGE_MODEL, 'global.anthropic.claude-sonnet-4-6');
});

test('a Run with no Workspace, or no internal list, is a customer Run', () => {
  assert.equal(modelTierFor(undefined, env), 'customer');
  assert.equal(modelTierFor('wsp_ours', {}), 'customer');
  assert.equal(modelTierFor('wsp_our', env), 'customer');
});

test('an internal Workspace takes each internal model that is set, and keeps the rest', () => {
  const input = { ...env };
  const out = withModelTier(input, 'wsp_bench');
  assert.equal(out.QAARMY_MODEL_TIER, 'internal');
  assert.equal(out.QAARMY_ANTHROPIC_MODEL, 'claude-haiku-4-5-20251001');
  assert.equal(out.QAARMY_JUDGE_MODEL, 'us.anthropic.claude-haiku-4-5-20251001-v1:0');
  assert.equal(out.QAARMY_AGENT_PROVIDER, 'anthropic');
  assert.equal(out.QAARMY_FAST_MODEL, undefined, 'a blank internal value changes nothing');
  assert.equal(input.QAARMY_ANTHROPIC_MODEL, 'claude-sonnet-5-6', 'the input env is not mutated');
});
