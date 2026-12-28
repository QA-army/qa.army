// SPDX-License-Identifier: MIT
import {
  NativeAgentCredentialStore,
  type AgentCredential,
  type AgentCredentialStore,
} from "./agent-auth-store.js";
import {
  AgentRegistrationError,
  WorkosAgentRegistrationClient,
  type AgentRegistrationProtocol,
} from "./workos-agent-registration.js";

export interface ApiAccessTokenProvider {
  accessToken(): Promise<string>;
  reexchangeAfterUnauthorized(rejectedToken?: string): Promise<string>;
}

const expirySkewMs = 30_000;

export class WorkosAgentAccessTokenProvider implements ApiAccessTokenProvider {
  private inFlight: Promise<string> | undefined;
  private cached: { readonly value: string; readonly expiresAt: number } | undefined;

  constructor(
    private readonly store: AgentCredentialStore = new NativeAgentCredentialStore(),
    private readonly workos: AgentRegistrationProtocol = new WorkosAgentRegistrationClient(),
    private readonly now: () => number = Date.now,
    private initialCredential?: AgentCredential,
  ) {}

  async accessToken(): Promise<string> {
    if (this.inFlight) return this.inFlight;
    if (this.cached && this.cached.expiresAt > this.now() + expirySkewMs) return this.cached.value;
    return this.singleFlight(false);
  }

  async reexchangeAfterUnauthorized(rejectedToken?: string): Promise<string> {
    // A late 401 must not invalidate a token already replaced by another request.
    if (rejectedToken && this.cached && this.cached.value !== rejectedToken && this.cached.expiresAt > this.now()+expirySkewMs) return this.cached.value;
    return this.singleFlight(true);
  }

  private singleFlight(forceRefresh: boolean): Promise<string> {
    if (this.inFlight) return this.inFlight;
    const pending = forceRefresh ? this.lockedExchange(true) : this.exchangeValidAssertion();
    this.inFlight = pending;
    void pending.finally(() => { if (this.inFlight === pending) this.inFlight = undefined; }).catch(() => undefined);
    return pending;
  }

  /** Exchanging a valid assertion never changes the stored credential, so parallel processes
   * do it without the process lock. Only paths that may rotate the credential take the lock. */
  private async exchangeValidAssertion(): Promise<string> {
    const credential = this.initialCredential ?? await this.store.get();
    if (!credential || this.assertionExpired(credential)) return this.lockedExchange(false);
    this.initialCredential = undefined;
    try {
      return await this.exchangeAndCache(credential);
    } catch (error) {
      if (!isDenied(error)) throw error;
      return this.lockedExchange(false, credential.assertion);
    }
  }

  private lockedExchange(forceRefresh: boolean, deniedAssertion?: string): Promise<string> {
    const work = () => this.exchange(forceRefresh, deniedAssertion);
    return this.store.withCredentialLock ? this.store.withCredentialLock(work) : work();
  }

  private async exchange(forceRefresh: boolean, deniedAssertion?: string): Promise<string> {
    // Native clients re-read after acquiring the process lock: another process
    // may have rotated the persisted refresh credential while we waited.
    let credential = this.store.withCredentialLock ? await this.store.get() : this.initialCredential ?? await this.store.get();
    this.initialCredential = undefined;
    if (!credential) throw new Error("No QA.army credential is available");

    // An assertion this process already saw denied is not worth a second attempt; one that
    // another process rotated in the meantime is, before spending the refresh token again.
    if (this.assertionExpired(credential) || credential.assertion === deniedAssertion) {
      credential = await this.refresh(credential);
      // The pre-lock attempt already used this call's one denial, so do not rotate twice.
      if (deniedAssertion !== undefined) return this.exchangeAndCache(credential);
    }
    try {
      return await this.exchangeAndCache(credential);
    } catch (error) {
      if (forceRefresh || !isDenied(error)) throw error;
      return this.exchangeAndCache(await this.refresh(credential));
    }
  }

  private async exchangeAndCache(credential: AgentCredential): Promise<string> {
    const exchanged = await this.workos.exchangeAssertion(credential.assertion);
    this.cached = { value: exchanged.accessToken, expiresAt: this.now() + exchanged.expiresIn * 1_000 };
    return exchanged.accessToken;
  }

  private assertionExpired(credential: AgentCredential): boolean {
    return Date.parse(credential.assertionExpiresAt) <= this.now() + expirySkewMs;
  }

  private async refresh(credential: AgentCredential): Promise<AgentCredential> {
    if (Date.parse(credential.refreshExpiresAt) <= this.now() + expirySkewMs) {
      throw new Error("The QA.army agent identity has expired; start a new claim-link ceremony");
    }
    const refreshed = await this.workos.refresh(credential.refreshToken);
    if (refreshed.registrationId !== credential.registrationId) {
      throw new Error("WorkOS returned an invalid agent credential");
    }
    await this.store.set(refreshed);
    return refreshed;
  }
}

function isDenied(error: unknown): boolean {
  return error instanceof AgentRegistrationError && error.code === "DENIED";
}
