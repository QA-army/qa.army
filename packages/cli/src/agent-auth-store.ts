// SPDX-License-Identifier: MIT
import { withAgentCredentialLock } from "./agent-credential-lock.js";
import {
  QA_ARMY_CREDENTIAL_SERVICE,
  type NativeKeyringEntry,
  type NativeKeyringEntryFactory,
} from "./auth-store.js";

export const QA_ARMY_AGENT_IDENTITY_ACCOUNT = "agent-identity";

/** One keyring slot per named profile (QA_ARMY_PROFILE), so a second agent identity on the
 * same machine never shares or overwrites another's slot. No profile keeps the legacy slot. */
export function agentIdentityAccount(profile?: string): string {
  if (profile === undefined || profile === "") return QA_ARMY_AGENT_IDENTITY_ACCOUNT;
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(profile)) {
    throw new Error("QA_ARMY_PROFILE must be 1-48 lowercase letters, digits, '-' or '_'");
  }
  // "pending-claim" is reserved: agent-identity.pending-claim is the default slot's pending claim.
  if (profile === "pending-claim") throw new Error("QA_ARMY_PROFILE \"pending-claim\" is reserved; choose another name");
  return `${QA_ARMY_AGENT_IDENTITY_ACCOUNT}.${profile}`;
}

export interface AgentCredentialStoreLocation {
  readonly service: typeof QA_ARMY_CREDENTIAL_SERVICE;
  readonly account: string;
}

export interface AgentCredential {
  readonly registrationId: string;
  readonly assertion: string;
  readonly assertionExpiresAt: string;
  readonly refreshToken: string;
  readonly refreshExpiresAt: string;
}

export interface AgentCredentialStore {
  readonly location: AgentCredentialStoreLocation;
  get(): Promise<AgentCredential | undefined>;
  set(credential: AgentCredential): Promise<void>;
  delete(): Promise<boolean>;
  withCredentialLock?<T>(work: () => Promise<T>): Promise<T>;
}

export class NativeAgentCredentialStore implements AgentCredentialStore {
  readonly location: AgentCredentialStoreLocation;
  private readonly entry: NativeKeyringEntryFactory;

  constructor(entry?: NativeKeyringEntryFactory, account: string = QA_ARMY_AGENT_IDENTITY_ACCOUNT) {
    this.location = { service: QA_ARMY_CREDENTIAL_SERVICE, account };
    this.entry = entry ?? (() => nativeAgentEntry(account));
  }

  withCredentialLock<T>(work: () => Promise<T>): Promise<T> { return withAgentCredentialLock(work); }

  async get(): Promise<AgentCredential | undefined> {
    try {
      const value = await (await this.entry()).getPassword(AbortSignal.timeout(5_000));
      if (!value) return undefined;
      const parsed = JSON.parse(value) as unknown;
      return validAgentCredential(parsed) ? parsed : undefined;
    } catch {
      throw new Error("The native operating-system credential store is unavailable");
    }
  }

  async set(credential: AgentCredential): Promise<void> {
    if (!validAgentCredential(credential)) throw new Error("WorkOS returned an invalid agent credential");
    const existing = await this.get();
    if (existing && existing.registrationId !== credential.registrationId) {
      throw new Error(`Keyring slot ${this.location.account} already holds another agent identity; set QA_ARMY_PROFILE for a separate identity or run qa-army auth logout first`);
    }
    try {
      await (await this.entry()).setPassword(JSON.stringify(credential), AbortSignal.timeout(5_000));
    } catch {
      throw new Error("The native operating-system credential store is unavailable");
    }
  }

  async delete(): Promise<boolean> {
    try {
      return await (await this.entry()).deleteCredential(AbortSignal.timeout(5_000));
    } catch {
      throw new Error("The native operating-system credential store is unavailable");
    }
  }
}

export function validAgentCredential(value: unknown): value is AgentCredential {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Readonly<Record<string, unknown>>;
  if (Object.keys(record).some((key) => ![
    "registrationId", "assertion", "assertionExpiresAt", "refreshToken", "refreshExpiresAt",
  ].includes(key))) return false;
  return (
    typeof record.registrationId === "string" && /^agent_reg_[A-Za-z0-9]{20,64}$/.test(record.registrationId) &&
    typeof record.assertion === "string" && jwtPattern.test(record.assertion) && record.assertion.length <= 16_384 &&
    validTimestamp(record.assertionExpiresAt) &&
    typeof record.refreshToken === "string" && secretPattern.test(record.refreshToken) && record.refreshToken.length <= 4_096 &&
    validTimestamp(record.refreshExpiresAt)
  );
}

const jwtPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const secretPattern = /^[A-Za-z0-9._~-]{20,4096}$/;

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && !Number.isNaN(Date.parse(value));
}

async function nativeAgentEntry(account: string): Promise<NativeKeyringEntry> {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry(QA_ARMY_CREDENTIAL_SERVICE, account);
}
