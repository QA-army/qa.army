/**
 * Installs the act-verdict correction into the e2e child before `@e2e-dev/core`
 * loads. The hole is `LoopRun.sameTurnConclusion` in tool-loop.js (0.26.1):
 * a `complete_step` with no earlier call in the turn is executed as sent.
 */
import { fileURLToPath } from 'node:url';

const VERDICT_CALL = 'correctActPassed(this.context.step.kind, input, this.turns)';
const VERDICT_FROM = `if (earlier.length === 0 || this.conclusion.concluded())
                    return execute(input, options);`;
const VERDICT_ANCHOR = `from './loop-guards.js';`;
const HOOK = fileURLToPath(new URL('./register-runner-cause.mjs', import.meta.url));

function verdictSpecifier() {
  return JSON.stringify(new URL('./act-verdict.mjs', import.meta.url).href);
}

function transformVerdict(source) {
  if (source.includes(VERDICT_CALL)) return source;
  if (!source.includes(VERDICT_FROM)) {
    throw new Error(
      '@e2e-dev/core tool-loop.js is not the 0.26.1 LoopRun.sameTurnConclusion that accepts a passed act with no earlier call in the turn. Refusing to run.',
    );
  }
  const imported = source.includes(`import { correctActPassed }`)
    ? source
    : source.replace(VERDICT_ANCHOR, `${VERDICT_ANCHOR}\nimport { correctActPassed } from ${verdictSpecifier()};`);
  return imported.replace(VERDICT_FROM, `if (earlier.length === 0 || this.conclusion.concluded())
                    return execute(${VERDICT_CALL}, options);`);
}

/** Rewrites the two 0.26.1 cause sites. Other modules are returned unchanged. */
export function transformE2eCoreSource(url, source) {
  const path = decodeURIComponent(url);
  if (path.includes('@e2e-dev/core/') && path.endsWith('/agent/tool-loop.js')) return transformVerdict(source);
  return source;
}

/** NODE_OPTIONS for an e2e child so the cause sites are corrected as core loads. */
export function withE2eCauseEnv(env) {
  const current = env.NODE_OPTIONS ?? '';
  if (current.includes(HOOK)) return env;
  return { ...env, NODE_OPTIONS: `${current} --import ${HOOK}`.trim() };
}
