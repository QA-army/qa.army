// Model provider fallback: when the primary provider can't serve a call because QA.army's own account is
// out of credit, throttled, refusing the key or down, the same call goes to a second provider (Bedrock when
// Anthropic fails, Anthropic when Bedrock fails). A Run then keeps its verdict instead of ending ERROR, and
// the app under test is never blamed for our outage.
//
// An exhausted or refused account opens a breaker: for QAARMY_FALLBACK_COOLDOWN_MS (10 minutes by default)
// every call goes straight to the fallback, then the primary is tried again, so the Run moves back on its own
// once credits are added. A throttle or a 5xx falls back for that call only.
//
// A request the primary rejected as invalid (a 400 that is not about credit) is not retried elsewhere: the
// same request would fail there too. When the fallback also fails, the primary's error is thrown, so its
// classification (MODEL_CREDITS_EXHAUSTED, MODEL_THROTTLED, ...) is what the Run records.
import type { LanguageModelMiddleware } from 'ai';

export type FallbackReason = 'credits' | 'auth' | 'throttled' | 'unavailable';

const CREDITS_RE = /credit balance is too low|purchase credits|insufficient[_ ]quota|exceeded your current quota|billing hard limit|payment required/i;
const THROTTLED_RE = /throttl|rate[ -]?limit|too many requests|too many tokens|please wait before trying again|quota exceeded|overloaded/i;
const AUTH_RE = /invalid x-api-key|invalid api key|authentication_error|unrecognizedclient|security token included in the request is invalid|not authorized to perform|accessdenied/i;
const NETWORK_RE = /fetch failed|econnreset|econnrefused|etimedout|enotfound|socket hang up|network error/i;

function statusOf(error: unknown): number | undefined {
  for (let e = error as { statusCode?: unknown; status?: unknown; $metadata?: { httpStatusCode?: unknown }; cause?: unknown } | undefined, i = 0; e && i < 5; e = e.cause as typeof e, i++) {
    const code = e.statusCode ?? e.status ?? e.$metadata?.httpStatusCode;
    if (typeof code === 'number') return code;
  }
  return undefined;
}

function textOf(error: unknown): string {
  const parts: string[] = [];
  for (let e = error as { message?: unknown; name?: unknown; responseBody?: unknown; cause?: unknown } | undefined, i = 0; e && i < 5; e = e.cause as typeof e, i++) {
    for (const v of [e.name, e.message, e.responseBody]) if (typeof v === 'string') parts.push(v);
  }
  return parts.join(' ');
}

/** Why a provider error should move the call to the fallback provider, or null when it should not. */
export function fallbackReason(error: unknown): FallbackReason | null {
  if (error instanceof Error && error.name === 'AbortError') return null;
  const status = statusOf(error);
  const text = textOf(error);
  if (status === 402 || CREDITS_RE.test(text)) return 'credits';
  if (status === 401 || status === 403 || AUTH_RE.test(text)) return 'auth';
  if (status === 429 || status === 529 || THROTTLED_RE.test(text)) return 'throttled';
  if ((status !== undefined && status >= 500) || status === 408 || (status === undefined && NETWORK_RE.test(text))) return 'unavailable';
  return null;
}

/** Process-wide memory of which providers are out of action, so later calls skip them until the cooldown ends. */
export class ProviderBreaker {
  private readonly openUntil = new Map<string, number>();
  private readonly cooldownMs: number;
  private readonly now: () => number;
  constructor(cooldownMs: number, now: () => number = Date.now) {
    this.cooldownMs = cooldownMs;
    this.now = now;
  }
  isOpen(provider: string): boolean {
    const until = this.openUntil.get(provider);
    if (until === undefined) return false;
    if (this.now() >= until) { this.openUntil.delete(provider); return false; }
    return true;
  }
  trip(provider: string): void { this.openUntil.set(provider, this.now() + this.cooldownMs); }
  reset(provider: string): void { this.openUntil.delete(provider); }
}

export function fallbackCooldownMs(env: Readonly<Record<string, string | undefined>>): number {
  const raw = Number(env.QAARMY_FALLBACK_COOLDOWN_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 10 * 60_000;
}

let sharedBreaker: ProviderBreaker | undefined;
export function processBreaker(env: Readonly<Record<string, string | undefined>>): ProviderBreaker {
  return (sharedBreaker ??= new ProviderBreaker(fallbackCooldownMs(env)));
}

type FallbackModel = {
  doGenerate(params: never): PromiseLike<unknown>;
  doStream(params: never): PromiseLike<unknown>;
};

export interface FallbackOptions {
  primaryProvider: string;
  fallbackProvider: string;
  fallback: FallbackModel;
  breaker: ProviderBreaker;
  log?: (line: string) => void;
}

/** Middleware for the primary model that sends a call to `fallback` when the primary provider can't serve it. */
export function providerFallbackMiddleware(options: FallbackOptions): LanguageModelMiddleware {
  const { primaryProvider, fallbackProvider, fallback, breaker } = options;
  const log = options.log ?? ((line: string) => console.error(line));
  async function run<T>(kind: 'doGenerate' | 'doStream', primary: () => PromiseLike<T>, params: unknown): Promise<T> {
    const viaFallback = () => fallback[kind](params as never) as PromiseLike<T>;
    if (breaker.isOpen(primaryProvider)) return await viaFallback();
    try {
      return await primary();
    } catch (error) {
      const reason = fallbackReason(error);
      if (!reason) throw error;
      if (reason === 'credits' || reason === 'auth') breaker.trip(primaryProvider);
      log(`qa-army e2e agent: ${primaryProvider} unavailable (${reason}); using ${fallbackProvider} for this call`);
      try {
        return await viaFallback();
      } catch (fallbackError) {
        log(`qa-army e2e agent: ${fallbackProvider} fallback failed too: ${textOf(fallbackError).slice(0, 200)}`);
        throw error;
      }
    }
  }
  return {
    specificationVersion: 'v3',
    wrapGenerate: async ({ doGenerate, params }) => run('doGenerate', doGenerate, params),
    wrapStream: async ({ doStream, params }) => run('doStream', doStream, params),
  };
}
