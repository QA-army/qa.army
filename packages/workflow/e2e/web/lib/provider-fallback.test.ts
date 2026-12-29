import assert from 'node:assert/strict';
import test from 'node:test';
import { wrapLanguageModel } from 'ai';
import { BEDROCK_STABLE_MODELS, resolveAgentSelection, resolveFallbackChain, resolveFallbackSelection, toBedrockModelId } from './agent.ts';
import { fallbackReason, ProviderBreaker, providerFallbackMiddleware } from './provider-fallback.ts';

const creditError = Object.assign(new Error('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'), { statusCode: 400 });

function fakeModel(provider: string, behaviour: () => unknown) {
  const calls: unknown[] = [];
  return {
    calls,
    model: {
      specificationVersion: 'v3' as const,
      provider,
      modelId: `${provider}-model`,
      supportedUrls: {},
      async doGenerate(params: unknown) { calls.push(params); return behaviour() as never; },
      async doStream(params: unknown) { calls.push(params); return behaviour() as never; },
    },
  };
}

const ok = (text: string) => () => ({ content: [{ type: 'text', text }], finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, warnings: [] });
const fail = (error: unknown) => () => { throw error; };
const params = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'Is the Sign in button visible?' }] }] };

function wrapped(primary: ReturnType<typeof fakeModel>, fallback: ReturnType<typeof fakeModel>, breaker: ProviderBreaker, log: string[] = []) {
  return wrapLanguageModel({
    model: primary.model as never,
    middleware: providerFallbackMiddleware({ primaryLabel: 'anthropic/claude-sonnet-5-5', fallbacks: [{ label: 'bedrock/global.anthropic.claude-sonnet-4-6', model: fallback.model as never }], breaker, log: (l) => log.push(l) }),
  });
}

test('fallbackReason sorts provider errors and leaves real request errors alone', () => {
  assert.equal(fallbackReason(creditError), 'credits');
  assert.equal(fallbackReason(Object.assign(new Error('insufficient_quota'), { statusCode: 429 })), 'credits');
  assert.equal(fallbackReason(Object.assign(new Error('invalid x-api-key'), { statusCode: 401 })), 'auth');
  assert.equal(fallbackReason(Object.assign(new Error('Too many tokens per day, please wait before trying again.'), { name: 'ThrottlingException' })), 'throttled');
  assert.equal(fallbackReason(Object.assign(new Error('Overloaded'), { statusCode: 529 })), 'throttled');
  assert.equal(fallbackReason(Object.assign(new Error('Internal server error'), { statusCode: 500 })), 'unavailable');
  assert.equal(fallbackReason(new TypeError('fetch failed')), 'unavailable');
  assert.equal(fallbackReason(Object.assign(new Error('prompt is too long: 250000 tokens > 200000 maximum'), { statusCode: 400 })), null);
  assert.equal(fallbackReason(Object.assign(new Error('aborted'), { name: 'AbortError' })), null);
});

test('an empty Anthropic balance moves the call to Bedrock, and later calls skip Anthropic until the cooldown ends', async () => {
  let now = 0;
  const breaker = new ProviderBreaker(60_000, () => now);
  const primary = fakeModel('anthropic', fail(creditError));
  const fallback = fakeModel('bedrock', ok('yes'));
  const log: string[] = [];
  const model = wrapped(primary, fallback, breaker, log);

  const first = await model.doGenerate(params as never);
  assert.deepEqual(first.content, [{ type: 'text', text: 'yes' }]);
  assert.equal(primary.calls.length, 1);
  assert.equal(fallback.calls.length, 1);
  assert.match(log[0]!, /anthropic\/claude-sonnet-5-5 unavailable \(credits\); using bedrock\//);

  await model.doGenerate(params as never);
  assert.equal(primary.calls.length, 1, 'the open breaker skips the empty account');
  assert.equal(fallback.calls.length, 2);

  now = 60_001;
  await model.doGenerate(params as never);
  assert.equal(primary.calls.length, 2, 'after the cooldown the primary is tried again');
});

test('the primary comes back on its own once it works again', async () => {
  let now = 0;
  let healthy = false;
  const breaker = new ProviderBreaker(1_000, () => now);
  const primary = fakeModel('anthropic', () => (healthy ? ok('primary')() : fail(creditError)()));
  const fallback = fakeModel('bedrock', ok('fallback'));
  const model = wrapped(primary, fallback, breaker);
  assert.deepEqual((await model.doGenerate(params as never)).content, [{ type: 'text', text: 'fallback' }]);
  healthy = true;
  now = 1_001;
  assert.deepEqual((await model.doGenerate(params as never)).content, [{ type: 'text', text: 'primary' }]);
});

test('a throttle falls back for that call only, and streams fall back too', async () => {
  const breaker = new ProviderBreaker(60_000);
  const throttled = Object.assign(new Error('rate_limit_error'), { statusCode: 429 });
  const primary = fakeModel('anthropic', fail(throttled));
  const fallback = fakeModel('bedrock', () => ({ stream: new ReadableStream() }));
  const model = wrapped(primary, fallback, breaker);
  await model.doStream(params as never);
  await model.doStream(params as never);
  assert.equal(primary.calls.length, 2, 'no breaker for a throttle');
  assert.equal(fallback.calls.length, 2);
});

test('an invalid request is not retried elsewhere, and a failed fallback surfaces the primary error', async () => {
  const tooLong = Object.assign(new Error('prompt is too long'), { statusCode: 400 });
  const breaker = new ProviderBreaker(60_000);
  const fallback = fakeModel('bedrock', ok('never'));
  await assert.rejects(Promise.resolve(wrapped(fakeModel('anthropic', fail(tooLong)), fallback, breaker).doGenerate(params as never)), /prompt is too long/);
  assert.equal(fallback.calls.length, 0);

  const deadFallback = fakeModel('bedrock', fail(new Error('security token included in the request is invalid')));
  await assert.rejects(Promise.resolve(wrapped(fakeModel('anthropic', fail(creditError)), deadFallback, new ProviderBreaker(60_000)).doGenerate(params as never)), /credit balance is too low/);
});

test('the chain walks every fallback in order until one answers, and skips one whose account is empty', async () => {
  const breaker = new ProviderBreaker(60_000);
  const denied = Object.assign(new Error('User is not authorized to perform: bedrock:InvokeModel'), { name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } });
  const throttled = Object.assign(new Error('Too many tokens per day, please wait before trying again.'), { name: 'ThrottlingException' });
  const primary = fakeModel('anthropic', fail(creditError));
  const b1 = fakeModel('bedrock', fail(denied));
  const b2 = fakeModel('bedrock', fail(throttled));
  const gemini = fakeModel('gemini', ok('gemini'));
  const log: string[] = [];
  const model = wrapLanguageModel({
    model: primary.model as never,
    middleware: providerFallbackMiddleware({
      primaryLabel: 'anthropic/claude-sonnet-5-5',
      fallbacks: [
        { label: 'bedrock/us.anthropic.claude-sonnet-5-5', model: b1.model as never },
        { label: 'bedrock/global.anthropic.claude-sonnet-4-6', model: b2.model as never },
        { label: 'gemini/gemini-4-neon', model: gemini.model as never },
      ],
      breaker,
      log: (l) => log.push(l),
    }),
  });
  assert.deepEqual((await model.doGenerate(params as never)).content, [{ type: 'text', text: 'gemini' }]);
  assert.deepEqual([primary.calls.length, b1.calls.length, b2.calls.length, gemini.calls.length], [1, 1, 1, 1]);
  await model.doGenerate(params as never);
  assert.deepEqual([primary.calls.length, b1.calls.length, b2.calls.length, gemini.calls.length], [1, 1, 2, 2], 'empty and refused accounts are skipped; a throttled one is retried');
  assert.ok(log.some((l) => /unavailable \(credits\)/.test(l)));

  // Every entry failing surfaces the primary's error.
  const allDown = wrapLanguageModel({
    model: fakeModel('anthropic', fail(creditError)).model as never,
    middleware: providerFallbackMiddleware({ primaryLabel: 'anthropic/x', fallbacks: [{ label: 'bedrock/y', model: fakeModel('bedrock', fail(throttled)).model as never }], breaker: new ProviderBreaker(60_000), log: () => {} }),
  });
  await assert.rejects(Promise.resolve(allDown.doGenerate(params as never)), /credit balance is too low/);
});

test('resolveFallbackChain: Gemini then Bedrock after Anthropic; other Bedrock profiles, Anthropic and Gemini after Bedrock', () => {
  const env = { QAARMY_AGENT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g', QAARMY_AGENT_MODEL: 'global.anthropic.claude-sonnet-4-6', QAARMY_ANTHROPIC_MODEL: 'claude-sonnet-5-5' };
  const chain = resolveFallbackChain(resolveAgentSelection(env), env);
  assert.deepEqual(chain.map((c) => `${c.provider}/${c.modelId}`), [
    'gemini/gemini-4-neon',
    'bedrock/global.anthropic.claude-sonnet-4-6',
    'bedrock/us.anthropic.claude-sonnet-4-6',
    'bedrock/global.anthropic.claude-haiku-4-5-20251001-v1:0',
    'bedrock/us.anthropic.claude-sonnet-5-5',
  ], 'Anthropic itself is the primary, so it is not repeated');

  const bedrockEnv = { QAARMY_AGENT_PROVIDER: 'bedrock', QAARMY_AGENT_MODEL: 'global.anthropic.claude-sonnet-4-6', ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g' };
  const fromBedrock = resolveFallbackChain(resolveAgentSelection(bedrockEnv), bedrockEnv);
  assert.deepEqual(fromBedrock.map((c) => `${c.provider}/${c.modelId}`), [
    'bedrock/us.anthropic.claude-sonnet-4-6',
    'bedrock/global.anthropic.claude-haiku-4-5-20251001-v1:0',
    'anthropic/claude-sonnet-4-6',
    'gemini/gemini-4-neon',
  ]);
  assert.equal(fromBedrock.find((c) => c.provider === 'anthropic')!.apiKey, 'a');

  const noKeys = resolveFallbackChain(resolveAgentSelection({}), {});
  assert.deepEqual(noKeys.map((c) => c.modelId), [...BEDROCK_STABLE_MODELS], 'Bedrock alone still has other profiles');

  assert.deepEqual(resolveFallbackChain(resolveAgentSelection(env), { ...env, QAARMY_AGENT_FALLBACK_PROVIDER: 'off' }), []);
  assert.deepEqual(resolveFallbackChain(resolveAgentSelection(env), { ...env, QAARMY_AGENT_FALLBACK_PROVIDER: 'gemini' }).map((c) => c.provider), ['gemini']);
  assert.deepEqual(
    resolveFallbackChain(resolveAgentSelection(env), { ...env, QAARMY_AGENT_FALLBACKS: 'gemini, bedrock=us.anthropic.claude-sonnet-4-6' }).map((c) => `${c.provider}/${c.modelId}`),
    ['gemini/gemini-4-neon', 'bedrock/us.anthropic.claude-sonnet-4-6'],
  );
  assert.deepEqual(resolveFallbackChain(resolveAgentSelection({ ANTHROPIC_API_KEY: 'a' }), { ANTHROPIC_API_KEY: 'a', QAARMY_AGENT_FALLBACKS: 'gemini' }), [], 'an entry without its key is left out');
  assert.equal(toBedrockModelId('claude-haiku-4-5-20251001'), 'us.anthropic.claude-haiku-4-5-20251001-v1:0');
  assert.equal(resolveFallbackSelection(resolveAgentSelection({ ANTHROPIC_API_KEY: 'a' }), { ANTHROPIC_API_KEY: 'a' })!.modelId, 'global.anthropic.claude-sonnet-4-6');
  assert.throws(() => resolveFallbackChain(resolveAgentSelection(env), { QAARMY_AGENT_FALLBACK_PROVIDER: 'openai' }), /Unsupported/);
});
