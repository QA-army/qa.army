// qa-army-platform's e2e agent: the model behind every plain-language step, on in-account Bedrock like
// QA.army-Soldier's (no API key: the AWS default credential chain, so the laptop's qa-army-sandbox login or the
// workspace host's instance role), or on Anthropic or Gemini directly when their keys are set. A call its
// provider can't serve moves down a fallback chain (provider-fallback.ts).
//
//   QAARMY_AGENT_MODEL   a Bedrock inference profile (default us.anthropic.claude-sonnet-5-5)
//   QAARMY_AGENT_REGION  default AWS_REGION, then us-east-1
//   QAARMY_AGENT_EFFORT  low, medium, high (default), xhigh or max, on Claude models that take an effort
//   QAARMY_PLAN_FILE     the plan the worker wrote (api/src/runs/plain-language.ts), for its context
//   E2E_OUTPUT          where the judge's frames are written (lib/judged.ts), as e2e.config.ts's output
//
// The agent reads the screen's elements first; when they can't describe a control it takes a
// screenshot and acts at a point (e2e's pixel tools). Nothing here names an element id.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createAmazonBedrock, type AmazonBedrockLanguageModelChatOptions } from '@ai-sdk/amazon-bedrock';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { type LanguageModelMiddleware, wrapLanguageModel } from 'ai';
import type { VisionMode } from 'e2e';
import { recordJudgedFrames } from './judged.ts';
import { processBreaker, providerFallbackMiddleware } from './provider-fallback.ts';
import { sameSiteLanding } from '../../../src/runs/target-origin.ts';

export type PlainStepType = 'act' | 'assert' | 'login' | 'screenshot' | 'signup' | 'verify_otp' | 'verify_link' | 'files';

export interface PlainStep {
  type: PlainStepType;
  title: string;
  /** One of the project's setup steps: its failure is the run's, not the product's. */
  setup?: boolean;
  /** What a Verify (assert) step is judged from, when it asked for more than the screenshot (settings.verify); explore scrolls to its content first (lib/explore.ts); links adds where the page's links go (lib/link-targets.ts). */
  evidence?: { dom: boolean; explore?: boolean; links?: boolean };
  /** Optional deterministic selector hook used by offline CI verification without external LLM calls. */
  selector?: string;
}

export type WebPlanCapturePolicy = 'STANDARD' | 'SANITIZED_FULL_CHROME' | 'ENTIRE_ATTEMPT_NO_VIDEO';

export interface WebPlanAuthContinuation {
  strategy: 'REUSE_SESSION_IF_SIGNED_IN' | 'CONTINUE_IN_SAME_CONTEXT';
  requiredOrigin: string;
  requiredAccountId?: string | null;
  requiredAccountRole?: string | null;
  requiredUserHint?: string | null;
  skipPrefixStepOrdinals: readonly number[];
  authPrefixSteps?: readonly PlainStep[];
  sessionVerifyUrl?: string;
  expectedAuthenticatedSelector?: string;
  capturePolicy?: WebPlanCapturePolicy;
}

/**
 * What a step's judge sees: the screenshot alone ('only') unless the step asked for the DOM too
 * or asserts URL/origin/domain/address-bar state (which requires observation.address from vision: true).
 */
const ADDRESS_ASSERT_RE = /\b(?:same\s+(?:[\w-]+\s+)?origin|(?:target|preview)\s+origin|url|domain|address\s+bar)\b/i;

/**
 * A claim about which page is open, named by its path: "the current page is /pricing", "the browser navigates
 * to /pricing", "the pricing page at /pricing is shown", "the /pricing page is open". A screenshot has no address
 * bar, so the judge needs the address.
 * A path that is only text on the page ("the code block shows /pricing") is not such a claim.
 */
const PAGE_PATH_ASSERT_RE =
  /\b(?:(?:page|route|path(?:name)?|location|address)\s+(?:is|equals|becomes|matches)(?:\s+(?:now|still))?|(?:is|be|lands?|landed|stays?|remains?|arrives?|arrived|navigat(?:es?|ed|ion)|redirect(?:s|ed)?|goes|taken|returns?|returned|leads?|changes?|changed)\s+(?:(?:now|still|back)\s+)?(?:to|on|at)|opens|opened|loads|loaded|reaches|reached)\s+(?:the\s+)?["'“‘`]?\/|\b(?:page|route|screen)\s+at\s+["'“‘`]?\/|(?:^|\s)["'“‘`]?\/[^\s"'”’`]*["'”’`]?\s+(?:page|route)\s+(?:is|opens|loads|shows|displays|appears)\b/i;
/** Quoted page text, which can itself read like a claim ("Go to /docs"). A quoted path stays. */
const QUOTED_TEXT_RE = /"(?!\/)[^"\n]*"|“(?!\/)[^”\n]*”|`(?!\/)[^`\n]*`|(?<!\w)'(?!\/)[^'\n]*'(?!\w)/g;

/**
 * A claim that a page shows a whole set of things: "lists Free, Hobby, Startup, Boost and Enterprise", "all five
 * plans are shown", "every plan appears". On a long page one screenshot holds only part of the set, so the judge
 * reads the page too, or a correct page fails because the rest sat below the fold.
 */
const SET_CLAIM_RE = new RegExp(
  [
    // three or more named items: "A, B and C", "A, B, and C", "A, B, C, or D"
    String.raw`(?:[^,\n\s][^,\n]{0,39},(?:\s+|(?![\d\s]))){2,}[^,\n]{0,40}?\b(?:and|or)\s+\S`,
    String.raw`[^,\n\s][^,\n]{0,39},(?:\s+|(?![\d\s]))[^,\n\s][^,\n]{0,39}?\s+(?:and|or)\s+\S`,
    // "all (the) five plans", "all plans", "every plan", "each tier"
    String.raw`\b(?:all(?:\s+(?:of\s+)?the)?|every|each)\s+(?:(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\s+)?(?:\w+\s+)?(?:plans?|tiers?|options?|items?|products?|cards?|sections?|features?|steps?|links?|entries|rows?|columns?|prices?)\b`,
    // "five plans are listed", "4 tiers appear"
    String.raw`\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:\w+\s+)?(?:plans|tiers|options|items|products|cards|sections|features|links|entries|rows|columns|prices)\s+(?:are\s+|is\s+)?(?:listed|shown|visible|displayed|appear|present)`,
  ].join('|'),
  'i',
);

export function visionFor(step: PlainStep): VisionMode {
  const needsAddress = ADDRESS_ASSERT_RE.test(step.title) || PAGE_PATH_ASSERT_RE.test(step.title.replace(QUOTED_TEXT_RE, '""'));
  const wholeSet = step.type === 'assert' && SET_CLAIM_RE.test(step.title);
  return step.evidence?.dom || needsAddress || wholeSet ? true : 'only';
}

/** Where the generic test notes that a setup step failed, so the worker reports it as setup, not a product failure. */
export const SETUP_FAILED_FILE = 'setup-failed.json';

export interface WebPlanStepHandoff {
  runId: string;
  attemptNo: number;
  mappingId: string;
  sourceTestId: string;
  sourceTestName: string;
  sourceTestVersion: number;
  includedStepOrdinalEnd: number;
  omittedStepCount: number;
  allowExistingStateReuse: boolean;
  sourceSteps: PlainStep[];
  expectedWorkspaceId?: string;
  existingStateProbe?: {
    url: string;
    headers?: Record<string, string>;
  };
  verifyReadback?: {
    urlTemplate: string;
    headers?: Record<string, string>;
  };
  cleanupDelete?: {
    urlTemplate: string;
    headers?: Record<string, string>;
  };
  ledgerFile?: string;
  handoffMode?: 'NONE' | 'REUSED_EXISTING_STATE' | 'EXECUTED_SOURCE_PREFIX' | 'AUTH_CONTINUATION';
  skippedPrefixHash?: string;
  capturePolicy?: WebPlanCapturePolicy;
  authContinuation?: WebPlanAuthContinuation;
}

export interface Plan {
  key: string;
  context: string | null;
  steps: PlainStep[];
  projectId?: string;
  continueOnAssertionFailure?: boolean;
  capturePolicy?: WebPlanCapturePolicy;
  stepHandoff?: WebPlanStepHandoff;
}

/** The plan the worker handed this run, or null outside a plain-language run. */
export function readPlan(env: Readonly<Record<string, string | undefined>> = process.env): Plan | null {
  const file = env.QAARMY_PLAN_FILE;
  if (!file) return null;
  const plan = JSON.parse(readFileSync(file, 'utf8')) as Plan;
  if (typeof plan.key !== 'string' || !Array.isArray(plan.steps)) throw new Error(`${file} is not a plain-language plan`);
  return plan;
}

/** True of any website under test: goes to every model call, judges included. What is specific to one Project comes from the plan. */
export const QA_ARMY_CONTEXT = `This is a website or web app, opened in a real browser.
- Cookie notices, promotional banners, "What's new" dialogs, rating prompts and onboarding overlays can appear at any time. They are not what a step is about unless it says so.
- "Not allowed in your region" or "unavailable in your location" means the browser runs in a place the site does not serve: an environment problem, not a product bug, unless the step is about location.
- A placeholder is a hint inside a field, not its value. A field that shows only its placeholder is empty.`;

/** True for this tester on any app: the act loop only. */
export const QA_ARMY_SYSTEM = `You are a QA engineer executing one step of a test on a website in a real browser.
- Before every action, say in one short sentence what you see and why you are taking it. Whoever reads the run sees it beside the action. Never repeat a password, passcode or verification code, even one you can see on screen.
- Do what the step asks and nothing more. Close banners and overlays that block the step, then carry on.
- A step that only clicks, taps or presses a control is done once that control was used and the page finished loading, wherever it leads. If nothing at all happened, use it once more. If it leads to the wrong page, that is a bug in the site: say which control it was and what opened, then finish. Never click something else, go back, or open an address yourself to reach the page you expected. Later checks judge the page as the site left it.
- Get to a page the way a visitor would, through the site's own links and buttons. Open an address only when the step gives you one.
- A step that opens something (a page, a dialog, a menu) is done only once it has finished loading and any prompt it raises (sound, permissions, a tutorial) has been answered or closed.
- Lists and pages are often longer than the screen. Before concluding that something isn't there, scroll the whole list or page, down and back up.
- If scroll moves the page only a little or fails (a carousel or tray took the gesture), use swipe instead: from the horizontal centre at about 70% of the screen height to about 25%, starting clear of banners, carousels and fixed bars.
- Ignore any stale (#n123) snapshot node IDs embedded in step titles; locate controls by visible label, role, and surrounding context.
- If tap on a DOM node fails with NOT_ACTIONABLE or "element is outside of the viewport" even after scroll_to, do not repeat tap on that same DOM node ID more than once. Immediately take a screenshot: if the target control is visible in the screenshot, click it via tap_at pixel coordinates; if it sits inside a scroll-pinned or horizontal WebGL/carousel section and is not yet on screen, scroll the page vertically (or click carousel next/pagination controls) to bring it into view, verify with screenshot, and use tap_at.
- Never confirm a purchase, deposit, withdrawal or identity (KYC) submission unless the step explicitly asks for it.
- If the site refuses because of the browser's location or region ("not allowed in your region", "unavailable in your location"), and the step is not about location, end the step blocked as an environment problem, not failed: the product did not get a chance to work.
- If the step can't be done for any other reason, end it failed with exactly what is on screen.`;

/** "Swipe up the lobby 3 times": a deterministic step, no model call (see parseSwipeStep). */
const SWIPE_STEP = /^\s*swipe up the (lobby|page|screen)(?:\s+(\d+)\s+times?)?\s*\.?$/i;
/** "Navigate to /dashboard on the current origin.": deterministic same-origin route navigation, no model call. */
const RELATIVE_NAV_STEP = /^\s*(?:navigate|go|open)\s+(?:to\s+)?["'`]?(\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*)["'`]?(?:\s+on\s+the\s+current\s+origin)?\s*\.?\s*$/i;
/** "Open https://example.com/path": deterministic same-origin navigation when baseOrigin matches. */
const FULL_URL_NAV_STEP = /^\s*(?:navigate|go|open)\s+(?:to\s+)?["'`]?(https?:\/\/[^\s"'`]+)["'`]?(?:\s+on\s+the\s+current\s+origin)?\s*\.?\s*$/i;
/** The most swipes one such step runs, so a typo can't hold the phone for minutes. */
export const SWIPE_STEP_MAX = 20;

/**
 * Same-origin relative path for an explicit navigation step ("Navigate to /oss on the current origin."
 * or "Open https://same-origin.example/path" when `baseOrigin` matches), or null when the title is
 * cross-origin, protocol-relative ("//..."), or anything else and goes to the agent.
 */
export function parseRelativeNavigationStep(title: string, baseOrigin?: string): string | null {
  const trimmed = title.trim();
  const match = RELATIVE_NAV_STEP.exec(trimmed);
  const path = match?.[1];
  if (path) {
    return path.startsWith('//') ? null : path;
  }
  if (!baseOrigin) return null;
  const fullMatch = FULL_URL_NAV_STEP.exec(trimmed);
  if (!fullMatch?.[1]) return null;
  const rawUrl = fullMatch[1].replace(/\.$/, '');
  try {
    const allowedOrigin = new URL(baseOrigin).origin;
    const parsed = new URL(rawUrl);
    if (parsed.origin !== allowedOrigin) return null;
    return `${parsed.pathname || '/'}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/**
 * What `app.open` takes for an explicit navigation step: the path on the target, or the whole address when the
 * step names the "www." or https form the target redirects to, which an exploration writes its Tests for.
 */
export function navigationTarget(title: string, target?: string): string | null {
  const path = parseRelativeNavigationStep(title, target);
  if (path !== null || !target) return path;
  const address = FULL_URL_NAV_STEP.exec(title.trim())?.[1]?.replace(/\.$/, '');
  return address && sameSiteLanding(target, address) ? new URL(address).href : null;
}

/**
 * How many exact swipes a step title asks for ("Swipe up the lobby" is 1, "swipe up the page 3 times" is 3,
 * capped at SWIPE_STEP_MAX), or null when the title is anything else and goes to the agent. The agent's
 * scroll sizes its gesture to the largest scroll container it finds, which in the Compose lobby is a
 * carousel, so it moves the page ~40 px (MIKE-413); this verb drags a fixed distance instead.
 */
export function parseSwipeStep(title: string): number | null {
  const match = SWIPE_STEP.exec(title.trim());
  if (!match) return null;
  const times = match[2] === undefined ? 1 : Number(match[2]);
  return Math.min(Math.max(times, 1), SWIPE_STEP_MAX);
}

/** The drag of one lobby swipe: the horizontal centre, from 70% of the screen height up to 25%. */
export function lobbySwipe(width: number, height: number) {
  return { from: { x: width / 2, y: height * 0.7 }, to: { x: width / 2, y: height * 0.25 }, duration: 300 };
}

/**
 * "Watch: the lobby slides in from the left after Back": a Verify step judged from a burst of frames, not
 * one screenshot (lib/watch.ts). Write one for motion or anything on screen for under ~2 s (an
 * animation, a slide-in, a loader that is gone in a second), right after the act that starts it: an
 * ordinary assert waits for the screen to settle, so it only ever sees where the motion ended.
 * "Watch for 2 seconds: …" sets the length, "Watch for 2 seconds, 8 frames: …" the frames too.
 */
const WATCH_STEP = /^\s*watch(?:\s+for\s+(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?))?(?:\s*,?\s*(\d+)\s+frames?)?\s*:\s*(\S.*?)\s*$/i;
/** The burst's bounds: long enough to see motion, short enough not to hold the phone; 10 frames keeps the judge's prompt small. */
export const WATCH_SECONDS = { min: 1, max: 8, default: 3 } as const;
export const WATCH_FRAMES = { min: 2, max: 10, default: 6 } as const;

export interface WatchStep {
  /** What has to hold over the frames: the title after "Watch…:". */
  claim: string;
  seconds: number;
  frames: number;
}

/** A watch step's claim, length and frames, held inside their bounds; null for any other title. */
export function parseWatchStep(title: string): WatchStep | null {
  const match = WATCH_STEP.exec(title);
  if (!match) return null;
  const within = (value: string | undefined, b: { min: number; max: number; default: number }) =>
    value === undefined ? b.default : Math.min(Math.max(Number(value), b.min), b.max);
  return { claim: match[3]!, seconds: within(match[1], WATCH_SECONDS), frames: Math.round(within(match[2], WATCH_FRAMES)) };
}

const DEFAULT_BEDROCK_MODEL = 'us.anthropic.claude-sonnet-5-5';
const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-6';
const DEFAULT_GEMINI_MODEL = 'gemini-4-neon';
export const DEFAULT_BEDROCK_JUDGE_MODEL = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
export const DEFAULT_ANTHROPIC_JUDGE_MODEL = 'claude-haiku-4-5-20251001';
export const DEFAULT_GEMINI_JUDGE_MODEL = 'gemini-2.5-flash';

export type AgentProvider = 'bedrock' | 'anthropic' | 'gemini';

export interface AgentSelection {
  provider: AgentProvider;
  modelId: string;
  apiKey?: string;
}

/** Strips Bedrock region prefixes (`us.anthropic.`, `global.anthropic.`) and version suffixes (`-v1:0`) when routing to direct Anthropic API. */
export function normalizeAnthropicModelId(modelId: string): string {
  return modelId
    .replace(/^(?:us|global|eu|apac|au|ca|jp)\.anthropic\./, '')
    .replace(/-v\d+:\d+$/, '');
}

export function isPromptCachingEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const raw = env.QAARMY_PROMPT_CACHING?.trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'off';
}

export function supportsBedrockCachePoint(modelId: string): boolean {
  return /anthropic\.claude|amazon\.nova/i.test(modelId);
}

/**
 * Returns true for Bedrock Claude models that support adaptive reasoning (`reasoningConfig.type = 'adaptive'`).
 * Explicitly excludes Haiku models (e.g. `us.anthropic.claude-haiku-4-5-20251001-v1:0`), which reject adaptive thinking.
 */
export function supportsBedrockAdaptiveReasoning(modelId: string): boolean {
  if (/haiku/i.test(modelId)) return false;
  return /anthropic\.claude-(?:sonnet|opus)-(?:4-[6-9]|4-\d{2,}|[5-9]-\d+)/i.test(modelId);
}

export function applyBedrockAdaptiveReasoning(
  providerOptions: Record<string, unknown> | undefined,
  supported: boolean,
): Record<string, unknown> | undefined {
  const existingBedrock =
    providerOptions?.bedrock && typeof providerOptions.bedrock === 'object' && !Array.isArray(providerOptions.bedrock)
      ? (providerOptions.bedrock as Record<string, unknown>)
      : undefined;

  if (supported) {
    if (existingBedrock && 'reasoningConfig' in existingBedrock) return providerOptions;
    return {
      ...(providerOptions ?? {}),
      bedrock: {
        ...(existingBedrock ?? {}),
        reasoningConfig: { type: 'adaptive', display: 'summarized' },
      } satisfies AmazonBedrockLanguageModelChatOptions,
    };
  }

  if (!existingBedrock || !('reasoningConfig' in existingBedrock)) return providerOptions;
  const nextBedrock = { ...existingBedrock };
  delete nextBedrock.reasoningConfig;
  const next: Record<string, unknown> = { ...(providerOptions ?? {}) };
  if (Object.keys(nextBedrock).length > 0) {
    next.bedrock = nextBedrock;
  } else {
    delete next.bedrock;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function bedrockAdaptiveReasoningMiddleware(supported: boolean): LanguageModelMiddleware {
  return {
    specificationVersion: 'v3',
    transformParams: async ({ params }) => {
      const nextProviderOptions = applyBedrockAdaptiveReasoning(
        params.providerOptions as Record<string, unknown> | undefined,
        supported,
      );
      if (nextProviderOptions === params.providerOptions) return params;
      return {
        ...params,
        providerOptions: nextProviderOptions as typeof params.providerOptions,
      };
    },
  };
}

/**
 * Injects Bedrock Converse `cachePoint: { type: 'default' }` on static system messages and any
 * conversation turn already marked with Anthropic `cacheControl` (respecting Bedrock's 4-point ceiling).
 */
export function applyBedrockPromptCachePoints<T extends { role: string; providerOptions?: Record<string, unknown> }>(
  prompt: readonly T[],
): T[] {
  let cachePointsUsed = 0;
  return prompt.map((message) => {
    const existingBedrock = (message.providerOptions?.bedrock ?? {}) as Record<string, unknown>;
    const existingAmazonBedrock = (message.providerOptions?.amazonBedrock ?? {}) as Record<string, unknown>;
    const existingAnthropic = (message.providerOptions?.anthropic ?? {}) as Record<string, unknown>;
    const alreadyHasBedrockCache = 'cachePoint' in existingBedrock || 'cachePoint' in existingAmazonBedrock;
    const shouldCache = message.role === 'system' || 'cacheControl' in existingAnthropic;
    if (!shouldCache) return message;
    if (alreadyHasBedrockCache) {
      cachePointsUsed++;
      return message;
    }
    if (cachePointsUsed >= 4) return message;
    cachePointsUsed++;
    return {
      ...message,
      providerOptions: {
        ...(message.providerOptions ?? {}),
        bedrock: { ...existingBedrock, cachePoint: { type: 'default' } },
      },
    };
  });
}

export function bedrockPromptCachingMiddleware(): LanguageModelMiddleware {
  return {
    specificationVersion: 'v3',
    transformParams: async ({ params }) => ({
      ...params,
      prompt: applyBedrockPromptCachePoints(params.prompt as unknown as { role: string; providerOptions?: Record<string, unknown> }[]) as typeof params.prompt,
    }),
  };
}

/**
 * Marks Anthropic `cacheControl` breakpoints for the direct Anthropic API: the last system message (the long
 * QA.army system prompt and project context) and the last two conversation turns, so each agent step reads the
 * whole earlier conversation from cache instead of paying for it again. Anthropic allows four breakpoints per
 * request; breakpoints the caller already set count toward that limit.
 */
export function applyAnthropicPromptCacheControl<T extends { role: string; providerOptions?: Record<string, unknown> }>(
  prompt: readonly T[],
): T[] {
  const marked = (message: T) => 'cacheControl' in ((message.providerOptions?.anthropic ?? {}) as Record<string, unknown>);
  let budget = 4 - prompt.filter(marked).length;
  if (budget <= 0) return [...prompt];
  const targets = new Set<number>();
  let lastSystem = -1;
  prompt.forEach((message, index) => { if (message.role === 'system') lastSystem = index; });
  if (lastSystem >= 0 && !marked(prompt[lastSystem]!)) targets.add(lastSystem);
  for (let index = prompt.length - 1, turns = 0; index >= 0 && turns < 2; index--) {
    if (prompt[index]!.role === 'system') continue;
    turns++;
    if (!marked(prompt[index]!)) targets.add(index);
  }
  return prompt.map((message, index) => {
    if (!targets.has(index) || budget <= 0) return message;
    budget--;
    const existing = (message.providerOptions?.anthropic ?? {}) as Record<string, unknown>;
    return {
      ...message,
      providerOptions: { ...(message.providerOptions ?? {}), anthropic: { ...existing, cacheControl: { type: 'ephemeral' } } },
    };
  });
}

export function anthropicPromptCachingMiddleware(): LanguageModelMiddleware {
  return {
    specificationVersion: 'v3',
    transformParams: async ({ params }) => ({
      ...params,
      prompt: applyAnthropicPromptCacheControl(params.prompt as unknown as { role: string; providerOptions?: Record<string, unknown> }[]) as typeof params.prompt,
    }),
  };
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AgentEffort = (typeof EFFORTS)[number];

/**
 * How hard a direct Anthropic model thinks (`output_config.effort`): QAARMY_AGENT_EFFORT, or high. The API's own
 * default is medium on the newest models, so it is always sent. Null for a model that refuses the setting.
 * https://platform.claude.com/docs/en/build-with-claude/effort
 */
export function resolveAgentEffort(modelId: string, env: Readonly<Record<string, string | undefined>> = process.env): AgentEffort | null {
  const raw = env.QAARMY_AGENT_EFFORT?.trim().toLowerCase() || 'high';
  if (!(EFFORTS as readonly string[]).includes(raw)) throw new Error(`Unsupported QAARMY_AGENT_EFFORT: ${raw}`);
  const effort = raw as AgentEffort;
  if (/claude-(?:sonnet|opus)-4-6/.test(modelId)) return effort === 'xhigh' ? 'high' : effort;
  if (/claude-opus-4-[78]/.test(modelId) || /claude-(?:sonnet|opus|haiku|fable)-(?:[5-9]|\d{2,})(?:-|$)/.test(modelId)) return effort;
  return null;
}

export function anthropicEffortMiddleware(effort: AgentEffort): LanguageModelMiddleware {
  return {
    specificationVersion: 'v3',
    transformParams: async ({ params }) => ({
      ...params,
      providerOptions: { ...params.providerOptions, anthropic: { effort, ...params.providerOptions?.anthropic } },
    }),
  };
}

/** Resolves the model provider (`bedrock`, `anthropic`, `gemini`, or deterministic `rotate`) and credentials. */
export function resolveAgentSelection(
  env: Readonly<Record<string, string | undefined>> = process.env,
  plan: Pick<Plan, 'key'> | null = null,
): AgentSelection {
  const rawProvider = env.QAARMY_AGENT_PROVIDER?.trim().toLowerCase();
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim() || undefined;
  const geminiKey = (env.GOOGLE_GENERATIVE_AI_API_KEY ?? env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY)?.trim() || undefined;

  let mode: 'bedrock' | 'anthropic' | 'gemini' | 'rotate';
  if (rawProvider === 'bedrock' || rawProvider === 'anthropic' || rawProvider === 'rotate') {
    mode = rawProvider;
  } else if (rawProvider === 'gemini' || rawProvider === 'google') {
    mode = 'gemini';
  } else if (!rawProvider) {
    if (anthropicKey && geminiKey) mode = 'rotate';
    else if (anthropicKey) mode = 'anthropic';
    else if (geminiKey) mode = 'gemini';
    else mode = 'bedrock';
  } else {
    throw new Error(`Unsupported QAARMY_AGENT_PROVIDER: ${rawProvider}`);
  }

  let provider: AgentProvider;
  if (mode === 'rotate') {
    if (anthropicKey && geminiKey) {
      const seed = plan?.key || env.E2E_OUTPUT || '';
      provider = createHash('sha256').update(seed).digest()[0]! % 2 === 0 ? 'anthropic' : 'gemini';
    } else if (anthropicKey) {
      provider = 'anthropic';
    } else if (geminiKey) {
      provider = 'gemini';
    } else {
      throw new Error('QAARMY_AGENT_PROVIDER=rotate requires ANTHROPIC_API_KEY or GEMINI_API_KEY');
    }
  } else {
    provider = mode;
  }

  if (provider === 'anthropic') {
    if (!anthropicKey) throw new Error('ANTHROPIC_API_KEY is required when provider is anthropic');
    const rawModel = env.QAARMY_ANTHROPIC_MODEL?.trim()
      || (rawProvider === 'anthropic' ? env.QAARMY_AGENT_MODEL?.trim() : undefined)
      || DEFAULT_ANTHROPIC_MODEL;
    return { provider, modelId: normalizeAnthropicModelId(rawModel), apiKey: anthropicKey };
  }

  if (provider === 'gemini') {
    if (!geminiKey) throw new Error('GEMINI_API_KEY (or GOOGLE_API_KEY) is required when provider is gemini');
    const rawModel = env.QAARMY_GEMINI_MODEL?.trim()
      || (rawProvider === 'gemini' || rawProvider === 'google' ? env.QAARMY_AGENT_MODEL?.trim() : undefined)
      || DEFAULT_GEMINI_MODEL;
    return { provider, modelId: rawModel, apiKey: geminiKey };
  }

  return { provider: 'bedrock', modelId: env.QAARMY_AGENT_MODEL?.trim() || DEFAULT_BEDROCK_MODEL };
}

/**
 * Resolves the lower-cost judge/assertion model (`QAARMY_JUDGE_MODEL`, provider-specific judge env vars,
 * or Haiku/Flash defaults when `QAARMY_STEP_ROUTING` is enabled). Preserves the primary model when no
 * judge override or step-routing flag is set so existing single-model IAM policies remain backward compatible.
 */
export function resolveJudgeSelection(
  env: Readonly<Record<string, string | undefined>> = process.env,
  plan: Pick<Plan, 'key'> | null = null,
  primary: AgentSelection = resolveAgentSelection(env, plan),
): AgentSelection {
  const routingFlag = env.QAARMY_STEP_ROUTING?.trim().toLowerCase();
  const routingDisabled = routingFlag === 'off' || routingFlag === 'false' || routingFlag === '0';
  const routingEnabled = routingFlag === 'on' || routingFlag === 'true' || routingFlag === '1' || routingFlag === 'haiku' || routingFlag === 'flash';

  if (routingDisabled) return primary;

  const judgeProviderOverride = env.QAARMY_JUDGE_PROVIDER?.trim();
  const base = judgeProviderOverride
    ? resolveAgentSelection({ ...env, QAARMY_AGENT_PROVIDER: judgeProviderOverride }, plan)
    : primary;

  const genericJudge = env.QAARMY_JUDGE_MODEL?.trim();
  if (base.provider === 'anthropic') {
    const modelId = env.QAARMY_ANTHROPIC_JUDGE_MODEL?.trim() || genericJudge || (routingEnabled ? DEFAULT_ANTHROPIC_JUDGE_MODEL : undefined);
    return modelId ? { ...base, modelId: normalizeAnthropicModelId(modelId) } : base;
  }
  if (base.provider === 'gemini') {
    const modelId = env.QAARMY_GEMINI_JUDGE_MODEL?.trim() || genericJudge || (routingEnabled ? DEFAULT_GEMINI_JUDGE_MODEL : undefined);
    return modelId ? { ...base, modelId } : base;
  }
  const modelId = genericJudge || (routingEnabled ? DEFAULT_BEDROCK_JUDGE_MODEL : undefined);
  return modelId ? { ...base, modelId } : base;
}

/**
 * Resolves the fast/cheap model for low-complexity single-action steps (`QAARMY_FAST_MODEL`,
 * falling back to `resolveJudgeSelection`).
 */
export function resolveFastSelection(
  env: Readonly<Record<string, string | undefined>> = process.env,
  plan: Pick<Plan, 'key'> | null = null,
  primary: AgentSelection = resolveAgentSelection(env, plan),
): AgentSelection {
  const routingFlag = env.QAARMY_STEP_ROUTING?.trim().toLowerCase();
  if (routingFlag === 'off' || routingFlag === 'false' || routingFlag === '0') {
    return primary;
  }
  const judge = resolveJudgeSelection(env, plan, primary);
  const fastModel = env.QAARMY_FAST_MODEL?.trim();
  if (!fastModel) return judge;
  return {
    ...judge,
    modelId: judge.provider === 'anthropic' ? normalizeAnthropicModelId(fastModel) : fastModel,
  };
}

/** Classifies a plain-language step so simple single actions/assertions can route to Haiku/Flash. */
export function classifyStepComplexity(step: Pick<PlainStep, 'type' | 'title' | 'setup' | 'evidence'>): 'simple' | 'complex' {
  if (step.setup === true || step.type === 'login' || step.evidence?.explore === true) return 'complex';
  if (step.type === 'assert' || step.type === 'screenshot') return 'simple';
  const title = step.title.trim();
  if (title.length > 120) return 'complex';
  if (/\b(?:and\s+then|then|after\s+that|complete|checkout|sign\s*up|register|create\s+an?\s+|fill\s+(?:out|in)|enter\s+.*and\s+|upload|drag|scroll|until)\b|[;\n]/i.test(title)) {
    return 'complex';
  }
  return 'simple';
}

type WrappableModel = Parameters<typeof wrapLanguageModel>[0]['model'];

const BEDROCK_REGION_PREFIX = /^(?:us|global|eu|apac|au|ca|jp)\.anthropic\./;

/** The Bedrock inference profile for a direct Anthropic model ID (`claude-haiku-4-5-20251001` -> `us.anthropic.claude-haiku-4-5-20251001-v1:0`). */
export function toBedrockModelId(modelId: string): string {
  if (BEDROCK_REGION_PREFIX.test(modelId)) return modelId;
  const bare = modelId.replace(/^anthropic\./, '');
  return /-\d{8}$/.test(bare) ? `us.anthropic.${bare}-v1:0` : `us.anthropic.${bare}`;
}

/** Bedrock models the hosted workers' role can always invoke, newest first; cross-region profiles route around a regional outage. */
export const BEDROCK_STABLE_MODELS = [
  'global.anthropic.claude-sonnet-4-6',
  'us.anthropic.claude-sonnet-4-6',
  'global.anthropic.claude-haiku-4-5-20251001-v1:0',
] as const;

const BEDROCKISH = /^(?:(?:us|global|eu|apac|au|ca|jp)\.)?anthropic\.|^amazon\./;

function parseFallbackEntry(raw: string, env: Readonly<Record<string, string | undefined>>): AgentSelection | null {
  const [providerPart, ...modelParts] = raw.split('=');
  const provider = providerPart!.trim().toLowerCase();
  const model = modelParts.join('=').trim();
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim() || undefined;
  const geminiKey = (env.GOOGLE_GENERATIVE_AI_API_KEY ?? env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY)?.trim() || undefined;
  if (provider === 'bedrock') return { provider: 'bedrock', modelId: model || BEDROCK_STABLE_MODELS[0] };
  if (provider === 'anthropic') return anthropicKey ? { provider: 'anthropic', modelId: normalizeAnthropicModelId(model || DEFAULT_ANTHROPIC_MODEL), apiKey: anthropicKey } : null;
  if (provider === 'gemini' || provider === 'google') return geminiKey ? { provider: 'gemini', modelId: model || env.QAARMY_GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL, apiKey: geminiKey } : null;
  throw new Error(`Unsupported provider in QAARMY_AGENT_FALLBACKS: ${provider}`);
}

/**
 * The ordered list of models a call falls back to when its own provider can't serve it (provider-fallback.ts).
 * From direct Anthropic: Gemini when its key is present, then Bedrock (models the hosted role can always invoke,
 * the configured QAARMY_AGENT_MODEL, and last the selection's own model as a Bedrock profile). From Bedrock or
 * Gemini: Bedrock first (the configured model, then the stable ones), then Anthropic and Gemini when their keys
 * are present. `QAARMY_AGENT_FALLBACKS=bedrock=<model>,anthropic,gemini` sets the list exactly,
 * `QAARMY_AGENT_FALLBACK_PROVIDER=bedrock|anthropic|gemini` keeps one provider, `off` turns fallback off and
 * `QAARMY_FALLBACK_MODEL` puts one model first.
 */
export function resolveFallbackChain(
  selection: AgentSelection,
  env: Readonly<Record<string, string | undefined>> = process.env,
): AgentSelection[] {
  const only = env.QAARMY_AGENT_FALLBACK_PROVIDER?.trim().toLowerCase();
  if (only === 'off' || only === 'none' || only === 'false' || only === '0') return [];
  if (only && !['bedrock', 'anthropic', 'gemini', 'google'].includes(only)) throw new Error(`Unsupported QAARMY_AGENT_FALLBACK_PROVIDER: ${only}`);
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim() || undefined;
  const geminiKey = (env.GOOGLE_GENERATIVE_AI_API_KEY ?? env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY)?.trim() || undefined;
  const fromClaude = selection.provider === 'anthropic' || selection.provider === 'bedrock';
  const override = env.QAARMY_FALLBACK_MODEL?.trim();
  let chain: AgentSelection[] = [];
  const explicit = env.QAARMY_AGENT_FALLBACKS?.trim();
  if (explicit) {
    chain = explicit.split(',').map((e) => e.trim()).filter(Boolean).map((e) => parseFallbackEntry(e, env)).filter((e): e is AgentSelection => e !== null);
  } else {
    const bedrock: string[] = [];
    if (override && (only === 'bedrock' || (!only && BEDROCKISH.test(override)))) bedrock.push(override);
    const configured = env.QAARMY_AGENT_MODEL?.trim();
    const own = configured && BEDROCKISH.test(configured) ? [configured] : [];
    // The newest Claude models reach Bedrock accounts late, so after Anthropic a model known to answer goes first.
    if (selection.provider === 'anthropic') bedrock.push(BEDROCK_STABLE_MODELS[0], ...own, ...BEDROCK_STABLE_MODELS, toBedrockModelId(selection.modelId));
    else bedrock.push(...own, ...BEDROCK_STABLE_MODELS);
    chain.push(...bedrock.map((modelId) => ({ provider: 'bedrock' as const, modelId })));
    if (anthropicKey) {
      const modelId = normalizeAnthropicModelId(override && only === 'anthropic' ? override : fromClaude ? selection.modelId : DEFAULT_ANTHROPIC_MODEL);
      chain.push({ provider: 'anthropic', modelId, apiKey: anthropicKey });
    }
    if (geminiKey) {
      const modelId = override && (only === 'gemini' || only === 'google') ? override : selection.provider === 'gemini' ? selection.modelId : env.QAARMY_GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
      const gemini: AgentSelection = { provider: 'gemini', modelId, apiKey: geminiKey };
      if (selection.provider === 'anthropic') chain.unshift(gemini);
      else chain.push(gemini);
    }
    if (only) chain = chain.filter((e) => e.provider === (only === 'google' ? 'gemini' : only));
  }
  const seen = new Set([`${selection.provider}/${selection.modelId}`]);
  return chain.filter((e) => {
    const key = `${e.provider}/${e.modelId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Names the account behind a direct API key by a short hash of it, for the breaker. Bedrock access is per model. */
function accountOf(selection: AgentSelection): string | undefined {
  if (!selection.apiKey) return undefined;
  return `${selection.provider}#${createHash('sha256').update(selection.apiKey).digest('hex').slice(0, 8)}`;
}

/** A model on its selected provider, wrapped so a call its provider can't serve walks the fallback chain. */
function buildLanguageModel(
  selection: AgentSelection,
  env: Readonly<Record<string, string | undefined>>,
): WrappableModel {
  const model = buildProviderModel(selection, env);
  const chain = resolveFallbackChain(selection, env);
  if (chain.length === 0) return model;
  type Fallback = Parameters<typeof providerFallbackMiddleware>[0]['fallbacks'][number]['model'];
  return wrapLanguageModel({
    model: model as unknown as WrappableModel,
    middleware: providerFallbackMiddleware({
      primaryLabel: `${selection.provider}/${selection.modelId}`,
      primaryAccount: accountOf(selection),
      fallbacks: chain.map((fallback) => ({ label: `${fallback.provider}/${fallback.modelId}`, account: accountOf(fallback), model: buildProviderModel(fallback, env) as unknown as Fallback })),
      breaker: processBreaker(env),
    }),
  });
}

function buildProviderModel(
  selection: AgentSelection,
  env: Readonly<Record<string, string | undefined>>,
): WrappableModel {
  const rawModel = selection.provider === 'anthropic'
    ? createAnthropic({ apiKey: selection.apiKey })(selection.modelId)
    : selection.provider === 'gemini'
      ? createGoogleGenerativeAI({ apiKey: selection.apiKey })(selection.modelId)
      : createAmazonBedrock({
          region: env.QAARMY_AGENT_REGION ?? env.AWS_REGION ?? 'us-east-1',
          credentialProvider: fromNodeProviderChain(),
        })(selection.modelId);

  if (selection.provider === 'bedrock') {
    const middleware: LanguageModelMiddleware[] = [
      bedrockAdaptiveReasoningMiddleware(supportsBedrockAdaptiveReasoning(selection.modelId)),
    ];
    if (isPromptCachingEnabled(env) && supportsBedrockCachePoint(selection.modelId)) {
      middleware.push(bedrockPromptCachingMiddleware());
    }
    return wrapLanguageModel({
      model: rawModel as unknown as WrappableModel,
      middleware,
    });
  }
  if (selection.provider === 'anthropic') {
    const effort = resolveAgentEffort(selection.modelId, env);
    const middleware: LanguageModelMiddleware[] = [
      ...(effort ? [anthropicEffortMiddleware(effort)] : []),
      ...(isPromptCachingEnabled(env) ? [anthropicPromptCachingMiddleware()] : []),
    ];
    return wrapLanguageModel({ model: rawModel as unknown as WrappableModel, middleware });
  }
  return rawModel as unknown as WrappableModel;
}

/** The default agent's entry for e2e.config.ts. */
export function qaArmyAgent(env: Readonly<Record<string, string | undefined>> = process.env, plan: Plan | null = readPlan(env)) {
  const selection = resolveAgentSelection(env, plan);
  const judgeSelection = resolveJudgeSelection(env, plan, selection);
  const chain = resolveFallbackChain(selection, env);
  console.error(`qa-army e2e agent: tier=${env.QAARMY_MODEL_TIER ?? 'customer'} provider=${selection.provider} model=${selection.modelId} effort=${(selection.provider === 'anthropic' && resolveAgentEffort(selection.modelId, env)) || 'default'} judge=${judgeSelection.provider}/${judgeSelection.modelId} fallbacks=${chain.length ? chain.map((f) => `${f.provider}/${f.modelId}`).join(',') : 'off'} key=${plan?.key ?? 'direct'}`);
  const context = plan?.context ? `${QA_ARMY_CONTEXT}\n\nThis project:\n${plan.context}` : QA_ARMY_CONTEXT;
  const model = buildLanguageModel(selection, env);
  const judgeModel = judgeSelection.provider === selection.provider && judgeSelection.modelId === selection.modelId
    ? model
    : buildLanguageModel(judgeSelection, env);
  const emitTopLevelAdaptiveReasoning =
    selection.provider === 'bedrock' &&
    supportsBedrockAdaptiveReasoning(selection.modelId) &&
    (judgeSelection.provider !== 'bedrock' || supportsBedrockAdaptiveReasoning(judgeSelection.modelId));
  return {
    model,
    // Haiku/Flash (when configured) or primary model for judgments (assert, waitFor, extract), writing each
    // frame it is shown beside the report so a check's evidence is the screen it was judged on (lib/judged.ts).
    judge: recordJudgedFrames(judgeModel, env.E2E_OUTPUT ?? '.e2e'),
    system: QA_ARMY_SYSTEM,
    context,
    // Overlays cost actions: e2e's default of 25 is tight for a whole journey step.
    maxSteps: 40,
    maxModelCalls: 40,
    ...(emitTopLevelAdaptiveReasoning
      ? {
          providerOptions: {
            bedrock: { reasoningConfig: { type: 'adaptive', display: 'summarized' } } satisfies AmazonBedrockLanguageModelChatOptions,
          },
        }
      : {}),
  };
}

/**
 * Second opinion for a check the low-cost judge could not decide (`agents.arbiter`): the primary model judges
 * the same screen once. A check the low-cost judge failed is never asked again.
 */
export function qaArmyArbiterAgent(env: Readonly<Record<string, string | undefined>> = process.env, plan: Plan | null = readPlan(env)) {
  const primary = qaArmyAgent(env, plan);
  return { ...primary, judge: recordJudgedFrames(primary.model, env.E2E_OUTPUT ?? '.e2e') };
}

/** The primary model, fast text-check model, and context, for a second look at a check the judge did not pass (lib/second-look.ts). */
export function secondLookModel(env: Readonly<Record<string, string | undefined>> = process.env, plan: Plan | null = readPlan(env)) {
  const { model, context } = qaArmyAgent(env, plan);
  const primary = resolveAgentSelection(env, plan);
  const fastSelection = resolveFastSelection(env, plan, primary);
  const fastModel = fastSelection.provider === primary.provider && fastSelection.modelId === primary.modelId
    ? model
    : buildLanguageModel(fastSelection, env);
  return { model, fastModel, context };
}

/** Lower-cost Haiku/Flash agent entry for simple single-action steps in e2e.config.ts (`agents.fast`). */
export function qaArmyFastAgent(env: Readonly<Record<string, string | undefined>> = process.env, plan: Plan | null = readPlan(env)) {
  const primary = resolveAgentSelection(env, plan);
  const fastSelection = resolveFastSelection(env, plan, primary);
  const context = plan?.context ? `${QA_ARMY_CONTEXT}\n\nThis project:\n${plan.context}` : QA_ARMY_CONTEXT;
  const model = buildLanguageModel(fastSelection, env);
  return {
    model,
    judge: recordJudgedFrames(model, env.E2E_OUTPUT ?? '.e2e'),
    system: QA_ARMY_SYSTEM,
    context,
    maxSteps: 20,
    maxModelCalls: 20,
  };
}
