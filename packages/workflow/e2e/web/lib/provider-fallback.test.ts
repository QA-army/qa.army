import assert from 'node:assert/strict';
import test from 'node:test';
import { wrapLanguageModel } from 'ai';
import { resolveAgentSelection, resolveFallbackSelection, toBedrockModelId } from './agent.ts';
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
    middleware: providerFallbackMiddleware({ primaryProvider: 'anthropic', fallbackProvider: 'bedrock', fallback: fallback.model as never, breaker, log: (l) => log.push(l) }),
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
  assert.match(log[0]!, /anthropic unavailable \(credits\); using bedrock/);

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

test('resolveFallbackSelection pairs Anthropic with Bedrock both ways', () => {
  const anthropic = resolveAgentSelection({ ANTHROPIC_API_KEY: 'k' });
  assert.deepEqual(resolveFallbackSelection(anthropic, { ANTHROPIC_API_KEY: 'k' }), { provider: 'bedrock', modelId: 'us.anthropic.claude-sonnet-5-5' });
  assert.equal(toBedrockModelId('claude-haiku-4-5-20251001'), 'us.anthropic.claude-haiku-4-5-20251001-v1:0');
  assert.equal(toBedrockModelId('us.anthropic.claude-sonnet-5-5'), 'us.anthropic.claude-sonnet-5-5');

  const bedrock = resolveAgentSelection({ QAARMY_AGENT_PROVIDER: 'bedrock', ANTHROPIC_API_KEY: 'k' });
  assert.deepEqual(resolveFallbackSelection(bedrock, { QAARMY_AGENT_PROVIDER: 'bedrock', ANTHROPIC_API_KEY: 'k' }), { provider: 'anthropic', modelId: 'claude-sonnet-5-5', apiKey: 'k' });
  assert.equal(resolveFallbackSelection(resolveAgentSelection({}), {}), null, 'Bedrock with no Anthropic key has nothing to fall back to');

  assert.equal(resolveFallbackSelection(anthropic, { ANTHROPIC_API_KEY: 'k', QAARMY_AGENT_FALLBACK_PROVIDER: 'off' }), null);
  assert.deepEqual(resolveFallbackSelection(anthropic, { ANTHROPIC_API_KEY: 'k', QAARMY_FALLBACK_MODEL: 'us.anthropic.claude-sonnet-4-6' }), { provider: 'bedrock', modelId: 'us.anthropic.claude-sonnet-4-6' });
  assert.throws(() => resolveFallbackSelection(anthropic, { QAARMY_AGENT_FALLBACK_PROVIDER: 'openai' }), /Unsupported/);
});
