// Model provider fallback: when the primary provider can't serve a call because QA.army's own account is
// out of credit, throttled, refusing the key or down, the same call goes to a second provider (Bedrock when
// Anthropic fails, Anthropic when Bedrock fails). A Run then keeps its verdict instead of ending ERROR, and
// the app under test is never blamed for our outage.
//
// An exhausted or refused account opens a breaker: for QAARMY_FALLBACK_COOLDOWN_MS (10 minutes by default)
// every call goes straight to the fallback, then the primary is tried again, so the Run moves back on its own
// once credits are added. A throttle or a 5xx falls back for that call only.
//
// Each Run, and each exploration, is its own short-lived process, so the breaker is kept in a small file all
// processes on the host share (QAARMY_BREAKER_FILE, `off` for memory only). It holds provider names and
// times, never a key. Unreadable or damaged, it counts as empty.
//
// A request the primary rejected as invalid (a 400 that is not about credit) is not retried elsewhere: the
// same request would fail there too. When the fallback also fails, the primary's error is thrown, so its
// classification (MODEL_CREDITS_EXHAUSTED, MODEL_THROTTLED, ...) is what the Run records.
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import type { LanguageModelMiddleware } from 'ai';

export type FallbackReason = 'credits' | 'auth' | 'throttled' | 'unavailable';

const CREDITS_RE = /credit balance is too low|purchase credits|insufficient[_ ]quota|exceeded your current quota|billing hard limit|payment required/i;
const THROTTLED_RE = /throttl|rate[ -]?limit|too many requests|too many tokens|please wait before trying again|quota exceeded|overloaded/i;
const AUTH_RE = /invalid x-api-key|invalid api key|api key not valid|could not load credentials|authentication_error|unrecognizedclient|security token included in the request is invalid|not authorized to perform|accessdenied/i;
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

/** Remembers which providers are out of action, so later calls skip them until the cooldown ends. */
export class ProviderBreaker {
  protected openUntil = new Map<string, number>();
  protected readonly cooldownMs: number;
  protected readonly now: () => number;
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

/** A breaker every process on this host reads and writes, through one small JSON file. */
export class HostBreaker extends ProviderBreaker {
  private readonly file: string;
  constructor(file: string, cooldownMs: number, now: () => number = Date.now) {
    super(cooldownMs, now);
    this.file = file;
  }
  override isOpen(provider: string): boolean {
    this.read();
    return super.isOpen(provider);
  }
  override trip(provider: string): void {
    this.read();
    super.trip(provider);
    this.write();
  }
  override reset(provider: string): void {
    this.read();
    super.reset(provider);
    this.write();
  }
  /**
   * Takes in what other processes wrote. No process writes an entry that ends later than one cooldown from now, so one
   * that does (the clock was set back, or the file is damaged) is dropped: shortened, it would be renewed at every read.
   */
  private read(): void {
    let saved: unknown;
    try {
      saved = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (error) {
      // A missing file means nothing is open. After a failed write, this process still has its own memory.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
      saved = {};
    }
    if (!saved || typeof saved !== 'object' || this.unsaved) return;
    const now = this.now();
    this.openUntil = new Map(
      Object.entries(saved)
        .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > now && entry[1] <= now + this.cooldownMs),
    );
  }
  private unsaved = false;
  private write(): void {
    const next = `${this.file}.${randomUUID()}`;
    try {
      writeFileSync(next, JSON.stringify(Object.fromEntries(this.openUntil)), { mode: 0o600 });
      renameSync(next, this.file);
      this.unsaved = false;
    } catch {
      this.unsaved = true;
      rmSync(next, { force: true });
    }
  }
}

/** Where the shared breaker lives: one file per OS user, or null to keep it in memory. */
export function breakerFile(env: Readonly<Record<string, string | undefined>>): string | null {
  const raw = env.QAARMY_BREAKER_FILE?.trim();
  if (raw) return /^(?:off|none|false|0)$/i.test(raw) ? null : raw;
  return join(tmpdir(), `qaarmy-provider-breaker-${userInfo().uid}.json`);
}

let sharedBreaker: ProviderBreaker | undefined;
export function processBreaker(env: Readonly<Record<string, string | undefined>>): ProviderBreaker {
  const file = breakerFile(env);
  return (sharedBreaker ??= file ? new HostBreaker(file, fallbackCooldownMs(env)) : new ProviderBreaker(fallbackCooldownMs(env)));
}

type FallbackModel = {
  doGenerate(params: never): PromiseLike<unknown>;
  doStream(params: never): PromiseLike<unknown>;
};

export interface FallbackEntry {
  /** `provider/model`, used for the breaker and in log lines. */
  label: string;
  model: FallbackModel;
  /** The provider account behind it. No credit or a refused key takes out every model of the account at once. */
  account?: string;
}

export interface FallbackOptions {
  /** `provider/model` of the wrapped model. */
  primaryLabel: string;
  primaryAccount?: string;
  /** Tried in order when the primary can't serve a call. */
  fallbacks: readonly FallbackEntry[];
  breaker: ProviderBreaker;
  log?: (line: string) => void;
}

/**
 * Middleware for the primary model that walks the fallback chain when a provider can't serve a call.
 * Entries whose breaker is open are skipped unless every entry is open, so a call is always attempted.
 */
export function providerFallbackMiddleware(options: FallbackOptions): LanguageModelMiddleware {
  const { primaryLabel, fallbacks, breaker } = options;
  const log = options.log ?? ((line: string) => console.error(line));
  async function run<T>(kind: 'doGenerate' | 'doStream', primary: () => PromiseLike<T>, params: unknown): Promise<T> {
    const all = [
      { label: primaryLabel, account: options.primaryAccount, call: primary },
      ...fallbacks.map((f) => ({ label: f.label, account: f.account, call: () => f.model[kind](params as never) as PromiseLike<T> })),
    ];
    const open = all.filter((c) => !breaker.isOpen(c.label) && !(c.account && breaker.isOpen(c.account)));
    const candidates = open.length > 0 ? open : all;
    let firstError: unknown;
    let lastReason: FallbackReason | 'error' | null = null;
    for (const [i, candidate] of candidates.entries()) {
      if (candidate.label !== primaryLabel || i > 0) {
        log(`qa-army e2e agent: ${primaryLabel} unavailable (${lastReason ?? 'breaker open'}); using ${candidate.label} for this call`);
      }
      try {
        const result = await candidate.call();
        return result;
      } catch (error) {
        const reason = fallbackReason(error);
        if (firstError === undefined) firstError = error;
        // An invalid request on the primary would be invalid everywhere: no point walking the chain.
        if (!reason && candidate.label === primaryLabel) throw error;
        // A 403 can be about one model. No credit, or a refused key, is about the account.
        if (reason === 'credits' || reason === 'auth') breaker.trip(candidate.account && (reason === 'credits' || statusOf(error) === 401) ? candidate.account : candidate.label);
        if (candidate.label !== primaryLabel) log(`qa-army e2e agent: fallback ${candidate.label} failed (${reason ?? 'error'}): ${textOf(error).slice(0, 200)}`);
        lastReason = reason ?? 'error';
      }
    }
    throw firstError;
  }
  return {
    specificationVersion: 'v3',
    wrapGenerate: async ({ doGenerate, params }) => run('doGenerate', doGenerate, params),
    wrapStream: async ({ doStream, params }) => run('doStream', doStream, params),
  };
}
