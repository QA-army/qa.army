// SPDX-License-Identifier: AGPL-3.0-only
// One model spec, "<provider>/<model id>", for every model call in a hunt: the explorers and repro
// runs (through the generated e2e config) and the planner and repro author (through the AI SDK).
// Keys come from the environment only and are never written to the config, the report or logs.
import { importFrom } from './resolve.mjs';

export const PROVIDERS = /** @type {const} */ (['openai', 'anthropic', 'google', 'bedrock', 'gateway']);
export const EFFORTS = /** @type {const} */ (['minimal', 'low', 'medium', 'high']);

/** The environment variable each provider needs, for a clear error before anything starts. */
const KEY_ENV = {
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  google: ['GEMINI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'],
  bedrock: [],
  gateway: ['AI_GATEWAY_API_KEY'],
};

/**
 * @param {string} spec e.g. "openai/gpt-6.1-sol", "anthropic/claude-opus-5-5", "gateway/openai/gpt-6.1-sol"
 * @returns {{ provider: typeof PROVIDERS[number], modelId: string }}
 */
export function parseModelSpec(spec) {
  const text = String(spec ?? '').trim();
  const slash = text.indexOf('/');
  const provider = slash > 0 ? text.slice(0, slash) : '';
  const modelId = slash > 0 ? text.slice(slash + 1).trim() : '';
  if (!PROVIDERS.includes(/** @type {any} */ (provider)) || !modelId) {
    throw new Error(`--model must be <provider>/<model>, with provider one of ${PROVIDERS.join(', ')} (got "${text}")`);
  }
  if (!/^[A-Za-z0-9._:/@-]+$/.test(modelId)) throw new Error(`Model id has unexpected characters: ${modelId}`);
  return { provider: /** @type {any} */ (provider), modelId };
}

/** Throws when the provider's key is missing, naming the variable. */
export function assertModelCredentials(spec, env = process.env) {
  const { provider } = parseModelSpec(spec);
  const names = KEY_ENV[provider];
  if (names.length > 0 && !names.some((name) => env[name]?.trim())) {
    throw new Error(`Model provider ${provider} needs ${names.join(' or ')} in the environment`);
  }
}

/** Provider options for a reasoning effort, where the provider takes one. */
export function providerOptionsFor(spec, effort) {
  if (!effort) return undefined;
  if (!EFFORTS.includes(effort)) throw new Error(`--effort must be one of ${EFFORTS.join(', ')}`);
  const { provider, modelId } = parseModelSpec(spec);
  if (provider === 'openai' || (provider === 'gateway' && modelId.startsWith('openai/'))) {
    return { openai: { reasoningEffort: effort } };
  }
  return undefined;
}

/**
 * TypeScript source that builds the model inside a generated e2e config. The config lives under
 * the e2e Web project, so these imports resolve to its node_modules.
 * @returns {{ imports: string, expression: string }}
 */
export function modelSourceFor(spec) {
  const { provider, modelId } = parseModelSpec(spec);
  const id = JSON.stringify(modelId);
  switch (provider) {
    case 'openai':
      return {
        imports: "import { createOpenAI } from '@ai-sdk/openai';",
        expression: `createOpenAI({ apiKey: process.env.OPENAI_API_KEY, ...(process.env.OPENAI_BASE_URL ? { baseURL: process.env.OPENAI_BASE_URL } : {}) })(${id})`,
      };
    case 'anthropic':
      return {
        imports: "import { createAnthropic } from '@ai-sdk/anthropic';",
        expression: `createAnthropic({ apiKey: process.env.ANTHROPIC_API_KEY })(${id})`,
      };
    case 'google':
      return {
        imports: "import { createGoogleGenerativeAI } from '@ai-sdk/google';",
        expression: `createGoogleGenerativeAI({ apiKey: process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY })(${id})`,
      };
    case 'bedrock':
      return {
        imports:
          "import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';\nimport { fromNodeProviderChain } from '@aws-sdk/credential-providers';",
        expression: `createAmazonBedrock({ region: process.env.QAARMY_AGENT_REGION ?? process.env.AWS_REGION ?? 'us-east-1', credentialProvider: fromNodeProviderChain() })(${id})`,
      };
    case 'gateway':
      return { imports: "import { gateway } from 'ai';", expression: `gateway(${id})` };
  }
}

/** The same model for in-process calls (planner, repro author), resolved from the e2e Web project. */
export async function createModel(root, spec, env = process.env) {
  const { provider, modelId } = parseModelSpec(spec);
  switch (provider) {
    case 'openai': {
      const { createOpenAI } = await importFrom(root, '@ai-sdk/openai');
      return createOpenAI({ apiKey: env.OPENAI_API_KEY, ...(env.OPENAI_BASE_URL ? { baseURL: env.OPENAI_BASE_URL } : {}) })(modelId);
    }
    case 'anthropic': {
      const { createAnthropic } = await importFrom(root, '@ai-sdk/anthropic');
      return createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(modelId);
    }
    case 'google': {
      const { createGoogleGenerativeAI } = await importFrom(root, '@ai-sdk/google');
      return createGoogleGenerativeAI({ apiKey: env.GEMINI_API_KEY ?? env.GOOGLE_GENERATIVE_AI_API_KEY })(modelId);
    }
    case 'bedrock': {
      const { createAmazonBedrock } = await importFrom(root, '@ai-sdk/amazon-bedrock');
      const { fromNodeProviderChain } = await importFrom(root, '@aws-sdk/credential-providers');
      return createAmazonBedrock({
        region: env.QAARMY_AGENT_REGION ?? env.AWS_REGION ?? 'us-east-1',
        credentialProvider: fromNodeProviderChain(),
      })(modelId);
    }
    case 'gateway': {
      const { gateway } = await importFrom(root, 'ai');
      return gateway(modelId);
    }
  }
}

/**
 * Asks the model for one JSON object. Returns the parsed object and token usage, or throws.
 * @param {{ root: string, spec: string, effort?: string, system: string, prompt: string, env?: NodeJS.ProcessEnv, generate?: Function }} input
 */
export async function generateJson({ root, spec, effort, system, prompt, env = process.env, generate }) {
  const run = generate ?? (await importFrom(root, 'ai')).generateText;
  const model = generate ? null : await createModel(root, spec, env);
  const providerOptions = providerOptionsFor(spec, effort);
  const result = await run({ model, system, prompt, maxRetries: 2, ...(providerOptions ? { providerOptions } : {}) });
  return { value: extractJson(result.text), usage: normalizeUsage(result.usage) };
}

/** The first JSON object in a model's reply, fenced or bare. */
export function extractJson(text) {
  const raw = String(text ?? '');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The model returned no JSON object');
  return JSON.parse(candidate.slice(start, end + 1));
}

export function normalizeUsage(usage) {
  const input = Number(usage?.inputTokens ?? usage?.promptTokens ?? 0) || 0;
  const output = Number(usage?.outputTokens ?? usage?.completionTokens ?? 0) || 0;
  return { inputTokens: input, outputTokens: output };
}
