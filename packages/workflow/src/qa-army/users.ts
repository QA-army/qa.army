// The TEST accounts runs log in as. A pool of ETDGE-made TEST accounts (Secrets Manager
// qa-army-platform/test-users, which deploy/host/bootstrap.sh hands the worker as QA_ARMY_TEST_USERS),
// else, with no pool, the one shared TEST user of Phase 0 (QA_ARMY_USER_*; the launcher fills it from
// Keychain, the host from qa-army-platform/test-user). Either way it is a TestUserPool:
// - a run checks out one free account for the whole run (every attempt, every lane) and gives it
//   back when the run ends, however it ends: the workflow's finally releases it, cancel included;
// - two runs never hold one account at once: a run waits (bounded, then TEST_USER_BUSY, retried)
//   only when every account is busy;
// - a lease is renewed by every sign of the run's life (pre-flight, the device attempt's heartbeat,
//   the preview's), and one that goes leaseMs without any is free again, so a run that was
//   terminated, or whose release never came, can't hold an account for good;
// - an account's product is a preference: a run takes a free account of its app's product first, an
//   "any" one next, the other product's last, so a free account never sits idle while a run waits;
// - the run page names the account by its label and number ("TEST account #2"), never by its email
//   or password, which stay in this process: activities pass references only.
// The pool is in memory: a worker restart forgets who held what, and a run that resumes on the new
// worker takes its account back at its next sign of life (renew), if no new run took it first.
import type { RunJob } from '../runs/engine.ts';
import { EngineError } from '../runs/engine.ts';
import { signInOrigins, webOrigin } from '../runs/sign-in-scope.ts';
import type { TestUser } from '../runs/e2e/device-engine.ts';
import type { AccountLabel, UserPool } from '../temporal/activities.ts';

/** The shared user's ref, as Phase 0 named it: a run from before the pool still resolves. */
export const SINGLE_USER_REF = 'qaarmy-user-1';
const POOL_REF_PREFIX = 'qaarmy-pool:';

export type Product = 'arcade' | 'storefront' | 'any';
const PRODUCTS: readonly Product[] = ['arcade', 'storefront', 'any'];
/** An account's label: what the run page shows beside its number. Never an email. */
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._#-]{0,39}$/;
/** The most accounts one pool takes: far more than ETDGE made, and than the host has device slots. */
export const MAX_POOL = 32;

export interface PoolAccount {
  ref: string;
  /** 1-based, in the secret's order: "TEST account #2". */
  number: number;
  label: string;
  product: Product;
  /** pool: one of the ETDGE accounts; shared: Phase 0's one user, every run's. */
  kind: 'pool' | 'shared';
  user: TestUser;
}

export function userFromEnv(env: NodeJS.ProcessEnv): TestUser | undefined {
  const email = env.QA_ARMY_USER_EMAIL;
  const password = env.QA_ARMY_USER_PASSWORD;
  if (!email || !password) return undefined;
  const origins = signInOrigins(null, (env.QA_ARMY_USER_ORIGINS ?? '').split(','));
  return { email, password, ...(env.QA_ARMY_USER_OTP ? { otp: env.QA_ARMY_USER_OTP } : {}), ...(origins.length > 0 ? { origins } : {}) };
}

/**
 * QA_ARMY_TEST_USERS, {"users":[{"email","password","otp"?,"product"?,"label"?,"origins"?}, …]}, as pool
 * accounts. origins lists the addresses the account may sign in on besides the Run's own site. product is arcade, storefront or any, in any case (ETDGE's ARCADE). Other fields
 * (ETDGE's state, accountId) are ignored. An entry without an otp uses
 * `fallbackOtp` (QA_ARMY_USER_OTP): TEST's MFA code is a fixed value. Empty, absent, or no users: [].
 * Anything else throws, naming the entry and the field, never a value.
 */
export function poolAccountsFrom(raw: string | undefined, fallbackOtp?: string): PoolAccount[] {
  if (raw === undefined || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('QA_ARMY_TEST_USERS is not JSON: it is {"users":[{"email","password","otp"?,"product"?,"label"?,"origins"?}]}');
  }
  const users = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as { users?: unknown }).users : undefined;
  if (!Array.isArray(users)) throw new Error('QA_ARMY_TEST_USERS has no "users" list: it is {"users":[{"email","password","otp"?,"product"?,"label"?,"origins"?}]}');
  if (users.length > MAX_POOL) throw new Error(`QA_ARMY_TEST_USERS has ${users.length} users; the most a pool takes is ${MAX_POOL}`);
  const labels = new Set<string>();
  return users.map((entry, i) => {
    const where = `QA_ARMY_TEST_USERS user ${i + 1}`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new Error(`${where} is not an object`);
    const u = entry as Record<string, unknown>;
    for (const field of ['email', 'password'] as const) {
      if (typeof u[field] !== 'string' || (u[field] as string).trim() === '') throw new Error(`${where} has no ${field}`);
    }
    if (u.otp !== undefined && typeof u.otp !== 'string') throw new Error(`${where}'s otp is not a string`);
    // ETDGE writes ARCADE and STOREFRONT: any case.
    const product = u.product === undefined ? 'any' : typeof u.product === 'string' ? u.product.toLowerCase() : u.product;
    if (!PRODUCTS.includes(product as Product)) throw new Error(`${where}'s product is not arcade, storefront or any`);
    const label = u.label === undefined ? `pool-${i + 1}` : u.label;
    if (typeof label !== 'string' || !LABEL.test(label) || label.includes('@')) throw new Error(`${where}'s label must be 1 to 40 letters, digits, spaces or ._#- (it is shown on run pages)`);
    if (labels.has(label)) throw new Error(`${where}'s label is another user's too: each label names one account`);
    labels.add(label);
    if (u.origins !== undefined && !(Array.isArray(u.origins) && u.origins.every((o) => typeof o === 'string' && webOrigin(o)))) throw new Error(`${where}'s origins is not a list of web addresses`);
    const otp = (u.otp as string | undefined) || fallbackOtp;
    return {
      ref: `${POOL_REF_PREFIX}${label}`,
      number: i + 1,
      label,
      product: product as Product,
      kind: 'pool' as const,
      user: { email: u.email as string, password: u.password as string, ...(otp ? { otp } : {}), ...(u.origins ? { origins: signInOrigins(null, u.origins as string[]) } : {}) },
    };
  });
}

/** The pool's accounts from the worker's environment: QA_ARMY_TEST_USERS, else the shared user, else none. */
export function accountsFromEnv(env: NodeJS.ProcessEnv): PoolAccount[] {
  const pool = poolAccountsFrom(env.QA_ARMY_TEST_USERS, env.QA_ARMY_USER_OTP || undefined);
  if (pool.length > 0) return pool;
  const user = userFromEnv(env);
  return user ? [{ ref: SINGLE_USER_REF, number: 1, label: 'shared', product: 'any', kind: 'shared', user }] : [];
}

/** The product a FAD app key is for: "storefront-android-test" → storefront. */
export function productOf(app: string | undefined): Exclude<Product, 'any'> {
  return app?.startsWith('storefront') ? 'storefront' : 'arcade';
}

export interface PoolOptions {
  /** How long a run waits for a free account before TEST_USER_BUSY (provisionUser's timeout is 10 minutes). */
  waitMs?: number;
  pollMs?: number;
  /**
   * A lease with no sign of its run's life for this long is free again. Longer than the longest
   * quiet stretch a live run has: waiting up to 30 minutes for a device slot (runFlow's
   * scheduleToStart), during which nothing renews it.
   */
  leaseMs?: number;
  /** The worker's own app, for a run that names none (QA_ARMY_REAL_APP). */
  defaultApp?: string;
  now?: () => number;
  log?: (line: string) => void;
}

interface Lease {
  runId: string;
  renewedAt: number;
}

export class TestUserPool implements UserPool {
  readonly #accounts: readonly PoolAccount[];
  readonly #byRef: ReadonlyMap<string, PoolAccount>;
  readonly #leases = new Map<string, Lease>();
  /** When each account was last given back, so the least recently used goes next and the pool's wear (and TEST money) spreads. */
  readonly #returnedAt = new Map<string, number>();
  readonly #waitMs: number;
  readonly #pollMs: number;
  readonly #leaseMs: number;
  readonly #defaultApp: string | undefined;
  readonly #now: () => number;
  readonly #log: (line: string) => void;

  constructor(accounts: readonly PoolAccount[], options: PoolOptions = {}) {
    if (accounts.length === 0) throw new Error('A TestUserPool needs at least one account');
    this.#accounts = accounts;
    this.#byRef = new Map(accounts.map((a) => [a.ref, a]));
    this.#waitMs = options.waitMs ?? 9 * 60_000;
    this.#pollMs = options.pollMs ?? 2_000;
    this.#leaseMs = options.leaseMs ?? 45 * 60_000;
    this.#defaultApp = options.defaultApp;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? (() => {});
  }

  get size(): number {
    return this.#accounts.length;
  }

  /** pool: ETDGE's accounts, one per run; shared: Phase 0's one user. */
  get kind(): 'pool' | 'shared' {
    return this.#accounts[0]!.kind;
  }

  /** What the worker says at its start: counts and products, never an email. */
  describe(): string {
    if (this.kind === 'shared') return '1 shared TEST user (no qa-army-platform/test-users pool)';
    const by = (p: Product) => this.#accounts.filter((a) => a.product === p).length;
    const parts = PRODUCTS.map((p) => [p, by(p)] as const).filter(([, n]) => n > 0).map(([p, n]) => `${n} ${p}`);
    return `${this.size} TEST accounts in the pool (${parts.join(', ')})`;
  }

  #live(lease: Lease | undefined): lease is Lease {
    return lease !== undefined && this.#now() - lease.renewedAt < this.#leaseMs;
  }

  #heldBy(runId: string): string | undefined {
    for (const [ref, lease] of this.#leases) if (lease.runId === runId && this.#live(lease)) return ref;
    return undefined;
  }

  /** The free account this job should take, or none: its product first, then "any", then the other; least recently used within each. */
  #pick(job: RunJob): PoolAccount | undefined {
    const wanted = productOf(job.app ?? this.#defaultApp);
    const rank = (a: PoolAccount) => (a.product === wanted ? 0 : a.product === 'any' ? 1 : 2);
    const free = this.#accounts.filter((a) => !this.#live(this.#leases.get(a.ref)));
    free.sort((a, b) => rank(a) - rank(b) || (this.#returnedAt.get(a.ref) ?? 0) - (this.#returnedAt.get(b.ref) ?? 0) || a.number - b.number);
    return free[0];
  }

  #take(account: PoolAccount, runId: string): void {
    const stale = this.#leases.get(account.ref);
    if (stale && stale.runId !== runId) {
      this.#log(`test account ${account.label}: run ${stale.runId}'s lease went ${Math.round(this.#leaseMs / 60_000)} minutes without a sign of life; run ${runId} takes it`);
    }
    this.#leases.set(account.ref, { runId, renewedAt: this.#now() });
  }

  /** Checks out a free account for the run (the same one again if it holds one), waiting up to waitMs, then TEST_USER_BUSY (retryable). */
  async lease(runId: string, job: RunJob): Promise<string> {
    // The wait is real time, whatever clock the leases keep.
    const deadline = Date.now() + this.#waitMs;
    for (;;) {
      const held = this.#heldBy(runId);
      if (held) {
        this.#leases.set(held, { runId, renewedAt: this.#now() });
        return held;
      }
      const account = this.#pick(job);
      if (account) {
        this.#take(account, runId);
        return account.ref;
      }
      if (Date.now() >= deadline) {
        const what = this.size === 1 ? 'The test user is in use by another run' : `All ${this.size} TEST accounts are in use by other runs`;
        throw new EngineError('TEST_USER_BUSY', what, { stage: 'setup', retryable: true });
      }
      await new Promise((done) => setTimeout(done, this.#pollMs));
    }
  }

  /**
   * A sign of the run's life: its lease starts its leaseMs again. With the account's ref, a run whose
   * lease this worker doesn't know (a restart) or let go (expired) takes it back, if no live run holds
   * it. False when another live run holds it: the caller warns, and the run goes on.
   */
  renew(runId: string, ref?: string | null): boolean {
    const held = this.#heldBy(runId);
    if (held && (!ref || held === ref)) {
      this.#leases.set(held, { runId, renewedAt: this.#now() });
      return true;
    }
    const account = ref ? this.#byRef.get(ref) : undefined;
    if (!account) return false;
    const lease = this.#leases.get(account.ref);
    if (this.#live(lease) && lease.runId !== runId) return false;
    this.#take(account, runId);
    return true;
  }

  async release(runId: string): Promise<void> {
    for (const [ref, lease] of this.#leases) {
      if (lease.runId !== runId) continue;
      this.#leases.delete(ref);
      this.#returnedAt.set(ref, this.#now());
    }
  }

  credentials(ref: string): TestUser | undefined {
    return this.#byRef.get(ref)?.user;
  }

  /** The account as the run records it: label, number and kind. Never the email or password. */
  account(ref: string): AccountLabel | undefined {
    const a = this.#byRef.get(ref);
    return a ? { label: a.label, number: a.number, kind: a.kind } : undefined;
  }

  /** How many accounts runs hold now. */
  inUse(): number {
    return this.#accounts.filter((a) => this.#live(this.#leases.get(a.ref))).length;
  }
}
