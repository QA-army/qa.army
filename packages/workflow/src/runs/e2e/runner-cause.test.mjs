import assert from 'node:assert/strict';
import test from 'node:test';
import { transformE2eCoreSource, withE2eCauseEnv } from './runner-cause.mjs';

const TOOL_LOOP = `import { checkFailureStreak, checkLoopGuards, DEFAULT_LOOP_GUARD_THRESHOLDS, extractGuardCalls, extractToolResults, waitingToolNames, isFailedResult, } from './loop-guards.js';
                if (earlier.length === 0 || this.conclusion.concluded())
                    return execute(input, options);
`;

test('sameTurnConclusion passes an act verdict through correctActPassed', () => {
  const url = 'file:///app/node_modules/@e2e-dev/core/dist/agent/tool-loop.js';
  const source = transformE2eCoreSource(url, TOOL_LOOP);
  assert.match(source, /return execute\(correctActPassed\(this\.context\.step\.kind, input, this\.turns\), options\);/);
  assert.match(source, /import \{ correctActPassed \} from "file:\/\/.+\/act-verdict\.mjs";/);
  assert.equal(transformE2eCoreSource(url, source), source);
  assert.equal(transformE2eCoreSource('file:///app/node_modules/@e2e-dev/core/dist/agent/other.js', TOOL_LOOP), TOOL_LOOP);
});

test('the e2e child is started with the cause hook', () => {
  const env = withE2eCauseEnv({ PATH: '/usr/bin', NODE_OPTIONS: '--trace-warnings' });
  assert.match(env.NODE_OPTIONS, /--import .+register-runner-cause\.mjs/);
  assert.match(env.NODE_OPTIONS, /--trace-warnings/);
  assert.equal(withE2eCauseEnv(env), env);
});
