/**
 * Installs the two `@e2e-dev/core` 0.26.1 corrections into the e2e child before
 * core loads. `LoopRun.sameTurnConclusion` accepts a passed act when the turn
 * has no earlier call. `ObservationFeed.relocate` captures once and gives up,
 * so a stale tap is retried by id.
 */
import { fileURLToPath } from 'node:url';

const VERDICT_CALL = 'correctActPassed(this.context.step.kind, input, this.turns)';
const VERDICT_FROM = `if (earlier.length === 0 || this.conclusion.concluded())
                    return execute(input, options);`;
const VERDICT_ANCHOR = `from './loop-guards.js';`;
const RELOCATE_FROM = `    async relocate(stale) {
        const descriptor = describeTarget(stale);
        if (descriptor === undefined)
            return undefined;
        this.accounting.checkpoint();
        const observation = await instrumentPhase(this.runtime, { api: this.accounting.api, kind: 'observation', phase: 'agent.observe', name: 'relocate' }, () => this.capture(false), observationDetail);
        this.publish(observation);
        if (observation.kind === 'pixels')
            return undefined;
        const relocated = relocateDescriptor(descriptor, observation.nodes);
        if (relocated.kind !== 'found')
            return undefined;
        const node = observation.nodes.get(relocated.id);
        return node === undefined ? undefined : { node, observation };
    }`;
const RELOCATE_TO = `    async relocate(stale) {
        const descriptor = describeTarget(stale);
        if (descriptor === undefined)
            return undefined;
        const target = { role: descriptor.role, label: descriptor.name ?? descriptor.text };
        const samples = [];
        const maxLooks = 4;
        for (let look = 0; look < maxLooks; look += 1) {
            this.accounting.checkpoint();
            const observation = await instrumentPhase(this.runtime, { api: this.accounting.api, kind: 'observation', phase: 'agent.observe', name: 'relocate' }, () => this.capture(false), observationDetail);
            this.publish(observation);
            if (observation.kind === 'pixels')
                return undefined;
            const nodes = [];
            for (const [id, node] of observation.nodes) {
                const described = describeTarget(node);
                nodes.push({ id, role: described?.role, label: described?.name ?? described?.text });
            }
            samples.push({ nodes });
            const decision = planStaleTap(target, samples);
            if (decision.action === 'tap') {
                const found = observation.nodes.get(decision.id);
                return found === undefined ? undefined : { node: found, observation };
            }
            if (decision.action === 'fail' || look === maxLooks - 1)
                return undefined;
            await new Promise((resolve) => setTimeout(resolve, HELD_STILL_MS));
        }
        return undefined;
    }`;
const RELOCATE_ANCHOR = `import { describeTarget } from './actions.js';`;
const HOOK = fileURLToPath(new URL('./register-runner-cause.mjs', import.meta.url));

function moduleSpecifier(name) {
  return JSON.stringify(new URL(name, import.meta.url).href);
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
    : source.replace(VERDICT_ANCHOR, `${VERDICT_ANCHOR}\nimport { correctActPassed } from ${moduleSpecifier('./act-verdict.mjs')};`);
  return imported.replace(VERDICT_FROM, `if (earlier.length === 0 || this.conclusion.concluded())
                    return execute(${VERDICT_CALL}, options);`);
}

function transformRelocate(source) {
  if (source.includes('planStaleTap(target, samples)')) return source;
  if (!source.includes(RELOCATE_FROM)) {
    throw new Error(
      '@e2e-dev/core observation-feed.js is not the 0.26.1 ObservationFeed.relocate that captures once and gives up. Refusing to run.',
    );
  }
  const imported = source.includes('import { planStaleTap }')
    ? source
    : source.replace(RELOCATE_ANCHOR, `${RELOCATE_ANCHOR}\nimport { planStaleTap } from ${moduleSpecifier('./stale-tap.mjs')};`);
  return imported.replace(RELOCATE_FROM, RELOCATE_TO);
}

/** Rewrites the two 0.26.1 cause sites. Other modules are returned unchanged. */
export function transformE2eCoreSource(url, source) {
  const path = decodeURIComponent(url);
  if (path.includes('@e2e-dev/core/') && path.endsWith('/agent/tool-loop.js')) return transformVerdict(source);
  if (path.includes('@e2e-dev/core/') && path.endsWith('/agent/observation-feed.js')) return transformRelocate(source);
  return source;
}

/** NODE_OPTIONS for an e2e child so the cause sites are corrected as core loads. */
export function withE2eCauseEnv(env) {
  const current = env.NODE_OPTIONS ?? '';
  if (current.includes(HOOK)) return env;
  return { ...env, NODE_OPTIONS: `${current} --import ${HOOK}`.trim() };
}
