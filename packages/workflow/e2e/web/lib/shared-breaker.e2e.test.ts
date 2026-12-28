// Two e2e processes in a row, as two short Runs on one host are, against loopback model APIs: the first finds the
// Anthropic account empty, and the second does not ask it again.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const ASK = `
import { generateText } from 'ai';
// The Google SDK reads no base URL from the environment, so its calls are pointed at the loopback server here.
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => realFetch(String(url).replace('https://generativelanguage.googleapis.com', process.env.LOOPBACK + '/gemini'), init);
const { qaArmyAgent } = await import('${new URL('./agent.ts', import.meta.url).href}');
const { text } = await generateText({ model: qaArmyAgent(process.env, null).model, prompt: 'Is the button visible?', maxRetries: 0 });
console.log(text);
`;

test('an empty Anthropic account is asked once per host, and every call gets an answer from the next provider', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-breaker-'));
  const asked: { provider: string; body: { output_config?: { effort?: string } } }[] = [];
  let credit = false;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const anthropic = req.url!.startsWith('/anthropic');
      asked.push({ provider: anthropic ? 'anthropic' : 'gemini', body: JSON.parse(raw) });
      res.setHeader('content-type', 'application/json');
      if (anthropic && !credit) {
        res.statusCode = 400;
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }));
      } else if (anthropic) {
        res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: 'from anthropic' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
      } else {
        res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'from gemini' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }));
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const breaker = join(dir, 'breaker.json');
  const run = async (env: Record<string, string> = {}) => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', ASK], {
      cwd: new URL('..', import.meta.url).pathname,
      env: {
        PATH: process.env.PATH, HOME: dir, QAARMY_BREAKER_FILE: breaker, QAARMY_AGENT_PROVIDER: 'anthropic',
        ANTHROPIC_API_KEY: 'loopback-key', ANTHROPIC_BASE_URL: `${origin}/anthropic`,
        GEMINI_API_KEY: 'loopback-key', LOOPBACK: origin, QAARMY_AGENT_FALLBACK_PROVIDER: 'gemini', ...env,
      },
    });
    return stdout.trim();
  };
  const providers = () => asked.splice(0).map((a) => a.provider);

  assert.equal(await run(), 'from gemini');
  assert.deepEqual(providers(), ['anthropic', 'gemini']);
  assert.doesNotMatch(readFileSync(breaker, 'utf8'), /loopback-key/, 'the file holds no key');

  assert.equal(await run({ QAARMY_ANTHROPIC_MODEL: 'claude-opus-5-6' }), 'from gemini');
  assert.deepEqual(providers(), ['gemini'], 'another model of the same empty account is not asked either');

  credit = true;
  assert.equal(await run({ QAARMY_FALLBACK_COOLDOWN_MS: '0' }), 'from anthropic', 'it comes back when the cooldown ends');
  assert.equal(asked.splice(0)[0]!.body.output_config?.effort, 'high', 'effort is sent, high by default');

  // As after the clock was set back: an entry that ends later than any process can have meant.
  writeFileSync(breaker, JSON.stringify({ 'anthropic/claude-sonnet-5-6': Date.now() + 365 * 86_400_000 }));
  assert.equal(await run(), 'from anthropic', 'a far-future entry is dropped, not renewed');
  asked.splice(0);

  writeFileSync(breaker, 'not json');
  assert.equal(await run({ QAARMY_AGENT_EFFORT: 'low' }), 'from anthropic', 'a damaged file never blocks a call');
  assert.equal(asked.splice(0)[0]!.body.output_config?.effort, 'low');
  assert.equal(await run({ QAARMY_ANTHROPIC_MODEL: 'claude-haiku-4-5-20251001' }), 'from anthropic');
  assert.equal(asked.splice(0)[0]!.body.output_config?.effort, undefined, 'a model that refuses the setting is not sent it');
});
