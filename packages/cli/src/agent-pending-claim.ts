// SPDX-License-Identifier: MIT
import { QA_ARMY_CREDENTIAL_SERVICE, type NativeKeyringEntry } from "./auth-store.js";
import { QA_ARMY_AGENT_IDENTITY_ACCOUNT } from "./agent-auth-store.js";
import type { AgentRegistration } from "./workos-agent-registration.js";

/** A registration awaiting its one-time user code, kept between `agent-register --print-link`
 * and `agent-claim` so a remote, CI or sandboxed agent can relay the link and exit. The claim
 * token is a bearer for completion, so it lives only in the native keyring, never stdout. */
export interface PendingAgentClaim {
  readonly registration: AgentRegistration;
  readonly loginHint: string;
  /** Set just before the one-use completion request; a later retry must not replay it. */
  readonly completionStarted?: true;
}

export interface PendingAgentClaimStore {
  get(): Promise<PendingAgentClaim | undefined>;
  set(pending: PendingAgentClaim): Promise<void>;
  delete(): Promise<boolean>;
}

export type PendingEntryFactory = (account: string) => Promise<NativeKeyringEntry>;

export class NativePendingAgentClaimStore implements PendingAgentClaimStore {
  readonly account: string;

  constructor(identityAccount: string = QA_ARMY_AGENT_IDENTITY_ACCOUNT, private readonly entry: PendingEntryFactory = nativeEntry) {
    this.account = `${identityAccount}.pending-claim`;
  }

  async get(): Promise<PendingAgentClaim | undefined> {
    let value: string | null | undefined;
    try {
      value = await (await this.entry(this.account)).getPassword(AbortSignal.timeout(5_000));
    } catch {
      throw new Error("The native operating-system credential store is unavailable");
    }
    if (!value) return undefined;
    try {
      const parsed = JSON.parse(value) as unknown;
      return validPendingClaim(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  async set(pending: PendingAgentClaim): Promise<void> {
    if (!validPendingClaim(pending)) throw new Error("WorkOS returned an invalid agent registration");
    try {
      await (await this.entry(this.account)).setPassword(JSON.stringify(pending), AbortSignal.timeout(5_000));
    } catch {
      throw new Error("The native operating-system credential store is unavailable");
    }
  }

  async delete(): Promise<boolean> {
    try {
      return await (await this.entry(this.account)).deleteCredential(AbortSignal.timeout(5_000));
    } catch {
      throw new Error("The native operating-system credential store is unavailable");
    }
  }
}

export function validPendingClaim(value: unknown): value is PendingAgentClaim {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Readonly<Record<string, unknown>>;
  const keys = Object.keys(record).sort().join();
  if (keys !== "loginHint,registration" && !(keys === "completionStarted,loginHint,registration" && record.completionStarted === true)) return false;
  const registration = record.registration as Readonly<Record<string, unknown>> | null;
  if (!registration || typeof registration !== "object" || Array.isArray(registration)) return false;
  if (Object.keys(registration).sort().join() !== "claimExpiresAt,claimToken,registrationId,verificationExpiresAt,verificationUri") return false;
  return typeof record.loginHint === "string" && /^[^\s@]{1,128}@[^\s@]+\.[^\s@]+$/.test(record.loginHint)
    && typeof registration.registrationId === "string" && /^agent_reg_[A-Za-z0-9]{20,64}$/.test(registration.registrationId)
    && typeof registration.claimToken === "string" && /^clm_[A-Za-z0-9_-]{20,128}$/.test(registration.claimToken)
    && typeof registration.verificationUri === "string" && /^https:\/\/[a-z0-9.-]+\/auth\/agent\/claim\?token=[A-Za-z0-9_-]{20,140}$/.test(registration.verificationUri)
    && validTimestamp(registration.claimExpiresAt) && validTimestamp(registration.verificationExpiresAt);
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && !Number.isNaN(Date.parse(value));
}

async function nativeEntry(account: string): Promise<NativeKeyringEntry> {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry(QA_ARMY_CREDENTIAL_SERVICE, account);
}
