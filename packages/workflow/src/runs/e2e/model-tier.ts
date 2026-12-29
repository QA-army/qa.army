// Model tiers by who a Run is for. QA.army's own Workspaces (its PR checks, canary and internal
// benchmarks) can run on much cheaper models than customer Runs. A Run is internal only when its
// Workspace id is listed in QAARMY_INTERNAL_WORKSPACE_IDS, so a customer Run can never land on the
// internal tier by default, by a typo in a model name, or by a missing setting: with no list, or a
// Workspace not on it, every model setting passes through unchanged.
//
// For an internal Run, each QAARMY_INTERNAL_<NAME> that is set replaces <NAME> for the e2e child:
//   QAARMY_INTERNAL_AGENT_PROVIDER, QAARMY_INTERNAL_AGENT_MODEL, QAARMY_INTERNAL_AGENT_EFFORT,
//   QAARMY_INTERNAL_ANTHROPIC_MODEL, QAARMY_INTERNAL_GEMINI_MODEL, QAARMY_INTERNAL_JUDGE_PROVIDER, QAARMY_INTERNAL_JUDGE_MODEL,
//   QAARMY_INTERNAL_ANTHROPIC_JUDGE_MODEL, QAARMY_INTERNAL_GEMINI_JUDGE_MODEL, QAARMY_INTERNAL_FAST_MODEL,
//   QAARMY_INTERNAL_AGENT_FALLBACKS, QAARMY_INTERNAL_AGENT_FALLBACK_PROVIDER, QAARMY_INTERNAL_FALLBACK_MODEL
// An unset internal value leaves the customer value in place. The e2e child is told its tier in
// QAARMY_MODEL_TIER (internal or customer) for its startup log line.

export const TIERED_MODEL_SETTINGS = [
  'QAARMY_AGENT_PROVIDER',
  'QAARMY_AGENT_MODEL',
  'QAARMY_AGENT_EFFORT',
  'QAARMY_ANTHROPIC_MODEL',
  'QAARMY_GEMINI_MODEL',
  'QAARMY_JUDGE_PROVIDER',
  'QAARMY_JUDGE_MODEL',
  'QAARMY_ANTHROPIC_JUDGE_MODEL',
  'QAARMY_GEMINI_JUDGE_MODEL',
  'QAARMY_FAST_MODEL',
  'QAARMY_AGENT_FALLBACKS',
  'QAARMY_AGENT_FALLBACK_PROVIDER',
  'QAARMY_FALLBACK_MODEL',
] as const;

export type ModelTier = 'internal' | 'customer';

/** The Workspace ids that run on the internal tier, from a comma or space separated list. */
export function internalWorkspaceIds(env: Readonly<Record<string, string | undefined>>): ReadonlySet<string> {
  return new Set((env.QAARMY_INTERNAL_WORKSPACE_IDS ?? '').split(/[\s,]+/).map((id) => id.trim()).filter(Boolean));
}

export function modelTierFor(workspaceId: string | undefined, env: Readonly<Record<string, string | undefined>>): ModelTier {
  if (!workspaceId) return 'customer';
  return internalWorkspaceIds(env).has(workspaceId) ? 'internal' : 'customer';
}

/** The e2e child's env with the Run's model tier applied. Never mutates `env`. */
export function withModelTier<T extends Record<string, string | undefined>>(env: T, workspaceId: string | undefined): T {
  const tier = modelTierFor(workspaceId, env);
  const next: Record<string, string | undefined> = { ...env, QAARMY_MODEL_TIER: tier };
  if (tier === 'internal') {
    for (const name of TIERED_MODEL_SETTINGS) {
      const value = env[`QAARMY_INTERNAL_${name.slice('QAARMY_'.length)}`]?.trim();
      if (value) next[name] = value;
    }
  }
  return next as T;
}
