// Runs the generic Web test (e2e/web/tests/workspace/plain-language.e2e.ts) as e2e would, with a judge and a page the
// test makes up. Import it before anything that loads @e2e-dev/web.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PlainStep } from '../../../e2e/web/lib/agent.ts';
import { setActiveWebSurface } from '../../../e2e/web/lib/live-frame-capture.ts';

const fake = `data:text/javascript,${encodeURIComponent(`
  const given = () => globalThis.qaRegistered;
  export const test = Object.assign((name, options, body) => { given().push(body); }, { extend: () => test, step: (name, body) => body() });
`)}`;
registerHooks({ resolve: (specifier, context, next) => (specifier === '@e2e-dev/web' ? { url: fake, shortCircuit: true } : next(specifier, context)) });

export interface Judged { condition: string; options: { vision?: unknown; agent?: string; timeout?: number; params?: unknown } }
export interface Fixtures {
  app: { open(path?: string): Promise<void>; screenshot(name: string): Promise<void> };
  agent: {
    act(title: string, options?: { params?: Record<string, unknown> }): Promise<void>;
    waitFor(condition: string, options: Judged['options']): Promise<void>;
    assert(condition: string, options: Judged['options']): Promise<void>;
  };
  browser: Record<string, unknown>;
}

export interface Played {
  /** What the test ended on; null when it passed. */
  error: { code?: string; message: string } | null;
  /** How each check settled, as the worker reads it. */
  checks: { check: string; verdict: string; reason: string | null }[];
  output(name: string): string | null;
}

const root = mkdtempSync(join(tmpdir(), 'qa-plain-properties-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
let cases = 0;

const nothing = async () => {};
export const fixtures = (over: { app?: Partial<Fixtures['app']>; agent?: Partial<Fixtures['agent']>; browser?: Fixtures['browser'] } = {}): Fixtures => ({
  app: { open: nothing, screenshot: nothing, ...over.app },
  agent: { act: nothing, waitFor: nothing, assert: nothing, ...over.agent },
  browser: { locator: () => ({ tap: nothing }), ...over.browser },
});

/** Loads the test for this plan and environment. `run` plays it once. */
export async function load(plan: { steps: PlainStep[]; continueOnAssertionFailure?: boolean } | null, env: Record<string, string> = {}, surface?: unknown): Promise<{ dir: string; run(with_: Fixtures): Promise<Played> }> {
  const dir = mkdtempSync(join(root, 'case-'));
  const all: Record<string, string> = { E2E_OUTPUT: dir, QAARMY_PIXEL_RETRY_DELAY_MS: '0', QAARMY_LIVE_VIEW: 'off', QAARMY_AGENT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'none', ...env };
  if (plan) {
    all.QAARMY_PLAN_FILE = join(dir, 'plan.json');
    writeFileSync(all.QAARMY_PLAN_FILE, JSON.stringify({ key: 't', context: null, ...plan }));
  }
  const before = Object.keys(process.env).filter((k) => /^(QAARMY_|E2E_)/.test(k));
  for (const k of before) delete process.env[k];
  Object.assign(process.env, all);
  setActiveWebSurface(surface ? () => surface as never : undefined);
  const g = globalThis as { qaRegistered?: ((f: Fixtures) => Promise<void>)[] };
  g.qaRegistered = [];
  await import(`../../../e2e/web/tests/workspace/plain-language.e2e.ts?case=${++cases}`);
  const [body] = g.qaRegistered;
  const read = (name: string) => {
    try {
      return readFileSync(join(dir, name), 'utf8');
    } catch {
      return null;
    }
  };
  return {
    dir,
    async run(with_) {
      const error = await body!(with_).then(() => null, (e: Error & { code?: string }) => ({ ...(e.code ? { code: e.code } : {}), message: e.message }));
      const checks = (read('judged/checks.jsonl') ?? '').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Played['checks'][number]);
      return { error, checks, output: read };
    },
  };
}

export const play = async (steps: PlainStep[], with_: Fixtures, env?: Record<string, string>, surface?: unknown): Promise<Played> => (await load({ steps }, env, surface)).run(with_);
