// Bugs in what the model is told and which model is asked.
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import fc from 'fast-check';
import {
  applyAnthropicPromptCacheControl, applyBedrockAdaptiveReasoning, applyBedrockPromptCachePoints, classifyStepComplexity, normalizeAnthropicModelId, parseRelativeNavigationStep,
  qaArmyAgent, qaArmyArbiterAgent, qaArmyFastAgent, supportsBedrockAdaptiveReasoning, visionFor,
} from '../../e2e/web/lib/agent.ts';
import { plainLanguagePlan } from '../../src/runs/plain-language.ts';
import { webJob } from './support/session.ts';

mock.method(console, 'error', () => {});

test('bd06bd7: the model is told about a website, and about nothing else that the Project did not say', () => {
  const about = fc.option(fc.stringMatching(/^[A-Za-z0-9 .]{1,60}$/).filter((s) => s.trim() !== ''));
  fc.assert(
    fc.property(about, fc.constantFrom(qaArmyAgent, qaArmyFastAgent, qaArmyArbiterAgent), (context, agentOf) => {
      const { system, context: told } = agentOf({ QAARMY_AGENT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k' }, { key: 't', context, steps: [] });
      const own = context === null ? told : told.replace(context, '');
      assert.equal(told.includes('This project:'), context !== null);
      assert.match(system, /website/);
      assert.doesNotMatch(`${system}\n${own}`, /\b(?:android|ios|iphone|phones?|debug menu|storefront|arcade|lobby|gaming|background_app)\b/i);
    }),
  );
});

const family = fc.constantFrom('claude-sonnet-5-5', 'claude-opus-4-6', 'claude-haiku-4-5-20251001', 'claude-sonnet-5-6-20261015');
const region = fc.constantFrom('', 'us.anthropic.', 'global.anthropic.', 'eu.anthropic.', 'apac.anthropic.', 'au.anthropic.', 'ca.anthropic.', 'jp.anthropic.');
const version = fc.constantFrom('', '-v1:0', '-v2:0', '-v10:12');

test("8db940f: a model's Bedrock name and its own name are the same model to Anthropic", () => {
  fc.assert(
    fc.property(region, family, version, (r, name, v) => {
      assert.equal(normalizeAnthropicModelId(`${r}${name}${v}`), name);
    }),
  );
});

test('99e2ff4: a Haiku model is never asked for adaptive reasoning, and nothing else in its options changes', () => {
  const options = fc.option(fc.record({
    bedrock: fc.record({ reasoningConfig: fc.constant({ type: 'adaptive' }), serviceTier: fc.constant('priority') }, { requiredKeys: [] }),
    anthropic: fc.constant({ effort: 'low' }),
  }, { requiredKeys: [] }), { nil: undefined });
  type Options = { bedrock?: Record<string, unknown>; anthropic?: unknown } | undefined;
  const without = (o: Options) => {
    const { reasoningConfig: _, ...bedrock } = o?.bedrock ?? {};
    return { bedrock, anthropic: o?.anthropic };
  };
  fc.assert(
    fc.property(options, region.filter((r) => r !== ''), family, version, (given, r, name, v) => {
      const id = `${r}${name}${v}`;
      const supported = supportsBedrockAdaptiveReasoning(id);
      if (/haiku/.test(name)) assert.equal(supported, false);
      const sent = applyBedrockAdaptiveReasoning(given, supported) as Options;
      assert.equal(Boolean(sent?.bedrock && 'reasoningConfig' in sent.bedrock), supported);
      assert.deepEqual(without(sent), without(given));
    }),
  );
});

test('99e2ff4: reasoning is set for the whole agent only when its judge can do it too', () => {
  const model = fc.constantFrom('us.anthropic.claude-sonnet-5-5', 'us.anthropic.claude-opus-4-6-v1:0', 'us.anthropic.claude-haiku-4-5-20251001-v1:0');
  fc.assert(
    fc.property(model, model, (own, judge) => {
      const agent = qaArmyAgent({ QAARMY_AGENT_PROVIDER: 'bedrock', QAARMY_AGENT_MODEL: own, QAARMY_JUDGE_MODEL: judge, AWS_REGION: 'us-west-2' }, null) as { providerOptions?: unknown };
      assert.equal(agent.providerOptions !== undefined, !/haiku/.test(own) && !/haiku/.test(judge));
    }),
  );
});

test('099bdaa: a prompt is cached at four places at most, and says the same as before', () => {
  const message = fc.record({ role: fc.constantFrom('system', 'user', 'assistant'), content: fc.string(), marked: fc.boolean() })
    .map(({ role, content, marked }) => ({ role, content, ...(marked ? { providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } } : {}) }));
  fc.assert(
    fc.property(fc.array(message, { maxLength: 12 }), (prompt) => {
      const points = (list: { providerOptions?: Record<string, unknown> }[], provider: string, key: string) => list.filter((m) => key in ((m.providerOptions?.[provider] ?? {}) as object)).length;
      const bedrock = applyBedrockPromptCachePoints(prompt);
      assert.ok(points(bedrock, 'bedrock', 'cachePoint') <= 4);
      const anthropic = applyAnthropicPromptCacheControl(prompt);
      assert.ok(points(anthropic, 'anthropic', 'cacheControl') <= Math.max(4, points(prompt, 'anthropic', 'cacheControl')));
      for (const sent of [bedrock, anthropic]) assert.deepEqual(sent.map((m) => [m.role, m.content]), prompt.map((m) => [m.role, m.content]));
    }),
  );
});

test('8464f65: a check about the origin gets the address, and a step that scrolls or goes on until something shows gets the full agent', () => {
  const claim = fc.constantFrom('The page stays on the same origin', 'The link opens on the target origin', 'The URL ends in /done', 'The address bar shows the new domain', 'It is the same target origin');
  const cased = (s: string) => fc.constantFrom(s, s.toUpperCase(), s.toLowerCase());
  fc.assert(
    fc.property(claim.chain(cased), (title) => {
      assert.equal(visionFor({ type: 'assert', title }), true);
    }),
  );
  const step = fc.constantFrom('Scroll to the footer', 'Press Next until the last page shows', 'Click More until it is gone', 'scroll down the list');
  fc.assert(
    fc.property(step.chain(cased), (title) => {
      assert.equal(classifyStepComplexity({ type: 'act', title }), 'complex');
    }),
  );
});

test("dcb27f4: only an address on the site itself opens without the agent, and opens exactly that address", () => {
  const host = fc.constantFrom('https://app.example', 'http://app.example', 'https://app.example:8443', 'https://app.example.evil', 'https://other.example');
  const path = fc.constantFrom('', '/', '/a/b', '/a?x=1&y=2', '/a#part');
  fc.assert(
    fc.property(host, host, path, fc.constantFrom('Open ', 'open ', 'Go to ', 'Navigate to '), fc.constantFrom('', '.', ' on the current origin.'), (site, to, at, verb, end) => {
      const got = parseRelativeNavigationStep(`${verb}${to}${at}${end}`, site);
      assert.equal(got === null ? null : new URL(got, site).href, to === site ? new URL(`${to}${at}`).href : null);
      assert.equal(parseRelativeNavigationStep(`${verb}//evil.example/x`, site), null);
    }),
  );
});

test('0b43f72: a check about where a link goes is handed the links of the page, whatever the Test said to judge it from', () => {
  const claim = fc.constantFrom(
    (w: string) => `The "${w}" button links to /pricing`, (w: string) => `The link target of "${w}" is the docs`, (w: string) => `"${w}" is an email link (mailto)`,
    (w: string) => `The ${w} logo goes to the home page`, (w: string) => `The href of ${w} is /docs`, (w: string) => `The address of the ${w} link is right`,
  );
  const verify = fc.option(fc.record({ dom: fc.boolean(), explore: fc.boolean() }));
  fc.assert(
    fc.property(claim, fc.stringMatching(/^[A-Z][a-z]{2,8}$/), verify, (say, word, entry) => {
      const plan = plainLanguagePlan(webJob({ steps: [{ type: 'assert', title: say(word) }], ...(entry ? { verify: [{ position: 1, ...entry }] } : {}) }));
      const step = plan.steps[0]!;
      assert.equal(step.evidence?.links, true);
      assert.equal(visionFor(step), true);
    }),
  );
});
