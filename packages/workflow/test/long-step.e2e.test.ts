// SPDX-License-Identifier: MIT
// A long step on a page with an animated WebGL background: the agent takes a picture, then keeps scrolling. The real
// e2e step server and real Chromium, with a loopback model that does exactly that. The step's record must show what the
// agent did last. It used to stop after the first 20 rows, so a step that ran out of time looked as if it had hung.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalChromiumSessionManager } from '../src/devices/local-chromium/session-manager.ts';
import { E2eStepRunner } from '../src/runs/e2e/step-runner.ts';
import type { RunJob } from '../src/runs/engine.ts';
import { LocalEvidenceStore } from '../src/runs/evidence.ts';
import { MAX_STEP_ATTEMPT_ACTIVITIES } from '../src/runs/session-handle.ts';

const PAGE = `<!doctype html><title>Shop</title><style>canvas{position:fixed;inset:0;width:100vw;height:100vh;z-index:-1}main{height:6000px}</style>
<canvas></canvas><main><h1>Shop</h1></main><footer><a href="/docs">Docs</a></footer><script>
const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2');
canvas.width = innerWidth; canvas.height = innerHeight;
const shader = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s; };
const program = gl.createProgram();
gl.attachShader(program, shader(gl.VERTEX_SHADER, \`#version 300 es
void main(){vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(v*2.-1.,0,1);}\`));
gl.attachShader(program, shader(gl.FRAGMENT_SHADER, \`#version 300 es
precision highp float;uniform float t;out vec4 o;
void main(){vec2 q=gl_FragCoord.xy/300.;float a=0.;for(int i=0;i<30;i++){q+=sin(q.yx*1.3+t+float(i));a+=sin(q.x*q.y);}o=vec4(vec3(fract(a*.1)),1);}\`));
gl.linkProgram(program); gl.useProgram(program); gl.viewport(0, 0, canvas.width, canvas.height);
const time = gl.getUniformLocation(program, 't');
(function draw(now) { gl.uniform1f(time, now / 1000); gl.drawArrays(gl.TRIANGLES, 0, 3); requestAnimationFrame(draw); })(0);
</script>`;

/** The agent's turns: a picture, then five scrolls, then its verdict. */
const TURNS: [string, Record<string, unknown>][] = [
  ['screenshot', {}],
  ...Array.from({ length: 5 }, (_, i): [string, Record<string, unknown>] => ['scroll', { direction: i % 4 < 2 ? 'down' : 'up' }]),
  ['complete_step', { status: 'passed', summary: 'The page was scrolled.' }],
];

test('the record of a long step ends with what the agent did last', { timeout: 180_000 }, async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'qa-long-step-')));
  const site = createServer((_req, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE));
  let pictures = 0;
  const model = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (raw.includes('image/png')) pictures += 1;
    const body = JSON.parse(raw) as { model: string; messages: { content: string | { type: string }[] }[] };
    const done = body.messages.flatMap((m) => (typeof m.content === 'string' ? [] : m.content)).filter((b) => b.type === 'tool_use').length;
    const [name, input] = TURNS[Math.min(done, TURNS.length - 1)]!;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'tool_use', stop_sequence: null,
      content: [{ type: 'tool_use', id: `toolu_${done}`, name, input }], usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });
  for (const server of [site, model]) await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const at = (server: typeof site) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const evidence = new LocalEvidenceStore(join(work, 'evidence'));
  const sessions = new LocalChromiumSessionManager({ workDir: join(work, 'runs'), evidence, workerId: 'long-step' });
  const runner = new E2eStepRunner({
    e2eRoot: new URL('..', import.meta.url).pathname, workDir: join(work, 'runs'), endpointResolver: sessions,
    getLivePage: (id) => sessions.getLivePage(id), evidence, persistentServer: true,
    env: { QAARMY_AGENT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'loopback', ANTHROPIC_BASE_URL: at(model), QAARMY_AGENT_FALLBACK_PROVIDER: 'off', QAARMY_BREAKER_FILE: 'off', QAARMY_LIVE_SUBSTEPS: '1' },
  });
  t.after(async () => {
    await runner.closeAll();
    await sessions.disposeAll();
    for (const server of [site, model]) { server.closeAllConnections(); server.close(); }
    rmSync(work, { recursive: true, force: true });
  });
  const title = 'Look for the Documentation link';
  const job: RunJob = {
    runId: '9c2d7a10-4e5b-4c38-a7d6-1b0f3e8c5a73', teamId: '7d1f4c62-3f0a-4f5e-9a51-0c1f6a2b9d10', projectId: 'prj_local', testId: null, testTitle: 'Shop',
    steps: [{ type: 'act', title }], platform: 'web', deviceModel: null, executionMode: 'fast', targetUrl: `${at(site)}/`, viewport: { width: 1440, height: 900 },
  };
  const session = await sessions.openSession({ job, lane: 'real', attemptId: 'long-step' });
  const live: string[] = [];
  const result = await runner.runStep(
    { session, job, stepOrdinal: 1, stepId: 'turn-1', step: { type: 'act', title }, attempt: 1, runner: 'e2e', userRef: null },
    { timeoutMs: 120_000, checkGoal: false, onEvent: (event) => { if (event.kind === 'action') live.push(String(event.safePayload.summary)); } },
  );
  assert.equal(result.status, 'PASSED', result.reason);
  assert.ok(pictures > 0, 'the animated page gave the model a picture');
  const kept = (result.activities ?? []).map((activity) => activity.summary);
  const distinct = [...new Set(live)].length;
  assert.ok(live.length > MAX_STEP_ATTEMPT_ACTIVITIES, `${live.length} live rows (${distinct} distinct)`);
  assert.equal(kept.length, MAX_STEP_ATTEMPT_ACTIVITIES);
  assert.equal(kept[0], live[0], 'the record still opens with how the step began');
  assert.equal(kept.at(-1), live.at(-1), 'and ends with what came last');
  assert.ok(kept.filter((summary) => /^scroll/i.test(summary)).length >= 3, kept.join(' | '));
});
