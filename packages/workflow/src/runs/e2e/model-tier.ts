// Model tiers by who a Run is for. QA.army's own Workspaces (its PR checks, canary, smoke probes and
// internal benchmarks) strictly run on AWS Bedrock, never on customer Anthropic or Gemini API keys.
// Customer Workspaces run on Anthropic and Gemini API keys (with optional per-Run overrides such as
// Claude Opus 5.6 + medium thinking on a user's first-ever Test).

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

export interface WithModelTierOptions {
  readonly explicitTier?: ModelTier;
  readonly targetUrl?: string;
  readonly agentModel?: string;
  readonly agentEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

const INTERNAL_HOSTS = new Set([
  'qa.army',
  'www.qa.army',
  'app.qa.army',
  'api.qa.army',
  'docs.qa.army',
  'staging.qa.army',
  'opendevicerouter.com',
  'www.opendevicerouter.com',
  'example.com',
  'www.example.com',
  'example.org',
  'www.example.org',
  'example.net',
  'www.example.net',
]);

export function isInternalTargetUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (INTERNAL_HOSTS.has(host)) return true;
    return (
      host.endsWith('.qa.army') ||
      host.endsWith('.opendevicerouter.com') ||
      host.endsWith('.example.com') ||
      host.endsWith('.example.org') ||
      host.endsWith('.example.net')
    );
  } catch {
    return false;
  }
}

/** The Workspace ids that run on the internal tier, from a comma or space separated list. */
export function internalWorkspaceIds(env: Readonly<Record<string, string | undefined>>): ReadonlySet<string> {
  return new Set((env.QAARMY_INTERNAL_WORKSPACE_IDS ?? '').split(/[\s,]+/).map((id) => id.trim()).filter(Boolean));
}

export function modelTierFor(
  workspaceId: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  options?: Pick<WithModelTierOptions, 'explicitTier' | 'targetUrl'>,
): ModelTier {
  if (options?.explicitTier === 'internal') return 'internal';
  if (options?.explicitTier === 'customer') {
    return workspaceId && internalWorkspaceIds(env).has(workspaceId) ? 'internal' : 'customer';
  }
  if (workspaceId && internalWorkspaceIds(env).has(workspaceId)) return 'internal';
  if (isInternalTargetUrl(options?.targetUrl)) return 'internal';
  return 'customer';
}

function bedrockOnlyFallbacks(raw: string | undefined, fallbackBedrockModel: string | undefined): string | undefined {
  const entries = (raw ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.toLowerCase().startsWith('bedrock='));
  if (entries.length > 0) return entries.join(',');
  return fallbackBedrockModel ? `bedrock=${fallbackBedrockModel}` : undefined;
}

/** The e2e child's env with the Run's model tier applied. Never mutates `env`. */
export function withModelTier<T extends Record<string, string | undefined>>(
  env: T,
  workspaceId: string | undefined,
  options?: WithModelTierOptions,
): T {
  const tier = modelTierFor(workspaceId, env, options);
  const next: Record<string, string | undefined> = { ...env, QAARMY_MODEL_TIER: tier };

  if (tier === 'internal') {
    for (const name of TIERED_MODEL_SETTINGS) {
      const value = env[`QAARMY_INTERNAL_${name.slice('QAARMY_'.length)}`]?.trim();
      if (value) next[name] = value;
    }
    next.QAARMY_AGENT_PROVIDER = env.QAARMY_INTERNAL_AGENT_PROVIDER?.trim() || 'bedrock';
    next.QAARMY_JUDGE_PROVIDER = env.QAARMY_INTERNAL_JUDGE_PROVIDER?.trim() || 'bedrock';
    const internalBedrockModel =
      next.QAARMY_AGENT_MODEL?.trim() ||
      env.QAARMY_INTERNAL_AGENT_MODEL?.trim() ||
      env.QAARMY_INTERNAL_JUDGE_MODEL?.trim();
    const cleanFallbacks = bedrockOnlyFallbacks(next.QAARMY_AGENT_FALLBACKS, internalBedrockModel);
    if (cleanFallbacks) next.QAARMY_AGENT_FALLBACKS = cleanFallbacks;
    else delete next.QAARMY_AGENT_FALLBACKS;

    if (next.QAARMY_AGENT_PROVIDER === 'bedrock' && next.QAARMY_JUDGE_PROVIDER === 'bedrock') {
      delete next.ANTHROPIC_API_KEY;
      delete next.GEMINI_API_KEY;
      delete next.GOOGLE_API_KEY;
      delete next.GOOGLE_GENERATIVE_AI_API_KEY;
    }
    return next as T;
  }

  // Customer tier: prefer Anthropic & Gemini API keys when configured, plus per-Run overrides (e.g. Opus 5.6 + medium thinking).
  const hasAnthropicKey = Boolean(next.ANTHROPIC_API_KEY?.trim());
  const hasGeminiKey = Boolean(
    next.GEMINI_API_KEY?.trim() || next.GOOGLE_API_KEY?.trim() || next.GOOGLE_GENERATIVE_AI_API_KEY?.trim(),
  );
  if (hasAnthropicKey || hasGeminiKey) {
    if (!next.QAARMY_AGENT_PROVIDER?.trim() || next.QAARMY_AGENT_PROVIDER.trim().toLowerCase() === 'bedrock') {
      next.QAARMY_AGENT_PROVIDER = hasAnthropicKey && hasGeminiKey ? 'rotate' : hasAnthropicKey ? 'anthropic' : 'gemini';
    }
    if (!next.QAARMY_AGENT_FALLBACKS?.trim() && hasAnthropicKey && hasGeminiKey) {
      const anthropicModel = next.QAARMY_ANTHROPIC_MODEL?.trim() || 'claude-sonnet-5-6';
      const geminiModel = next.QAARMY_GEMINI_MODEL?.trim() || 'gemini-3-flash-preview';
      next.QAARMY_AGENT_FALLBACKS = `anthropic=${anthropicModel},gemini=${geminiModel}`;
    }
  }

  if (options?.agentModel?.trim()) {
    if (hasAnthropicKey || !next.QAARMY_AGENT_PROVIDER || next.QAARMY_AGENT_PROVIDER === 'anthropic' || next.QAARMY_AGENT_PROVIDER === 'rotate') {
      next.QAARMY_AGENT_PROVIDER = 'anthropic';
      next.QAARMY_ANTHROPIC_MODEL = options.agentModel.trim();
    } else {
      next.QAARMY_AGENT_MODEL = options.agentModel.trim();
    }
  }
  if (options?.agentEffort) {
    next.QAARMY_AGENT_EFFORT = options.agentEffort;
  }

  return next as T;
}
