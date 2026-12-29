// SPDX-License-Identifier: MIT
import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import {
  NativeAgentCredentialStore,
  type AgentCredential,
  type AgentCredentialStore,
} from "./agent-auth-store.js";
import {
  WorkosAgentRegistrationClient,
  type AgentRegistration,
  type AgentRegistrationProtocol,
} from "./workos-agent-registration.js";
import { openLinuxDesktopPortal } from "./linux-desktop-portal.js";
import { PRODUCTION_AGENT_ENDPOINTS, type AgentEndpoints } from "./agent-endpoints.js";
import { NativePendingAgentClaimStore, type PendingAgentClaimStore } from "./agent-pending-claim.js";

const userCodePattern = /^[A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8})?$/;
const qaUserIdPattern = /^usr_[a-f0-9]{32}$/;

export interface AgentAuthAwaitingUserCode {
  readonly status: "AWAITING_USER_CODE";
  readonly registration_id: string;
  readonly verification_uri_origin: string;
  readonly verification_uri_path: "/auth/agent/claim";
  readonly expires_at: string;
}

/** Relayable form: the full claim link for a remote, CI or sandboxed agent to send to the
 * claiming person. The person signs in at the link and reads back a one-time code. */
export interface AgentAuthClaimLink {
  readonly status: "AWAITING_USER_CODE";
  readonly registration_id: string;
  readonly verification_uri: string;
  readonly expires_at: string;
  readonly claim_expires_at: string;
  readonly next: string;
}

export interface AgentAuthReceipt {
  readonly status: "AUTHENTICATED";
  readonly registration_id: string;
  readonly qa_user_id: string;
  readonly access_token_expires_in: number;
  readonly allowed_operation: "getSessionBootstrap";
  readonly credential_store: AgentCredentialStore["location"];
}

export interface AgentAuthCommand {
  registerAndClaim(input: {
    readonly loginHint: string;
    readonly productApiBaseUrl: string;
    readonly onAwaitingUserCode: (receipt: AgentAuthAwaitingUserCode) => void;
  }): Promise<AgentAuthReceipt>;
}

export interface PendingClaimStatus {
  readonly registration_id: string;
  readonly expires_at: string;
  readonly claim_expires_at: string;
  readonly link_expired: boolean;
  readonly registration_expired: boolean;
}

export interface PendingClaimCommand {
  start(input: { readonly loginHint: string }): Promise<AgentAuthClaimLink>;
  pendingStatus?(): Promise<PendingClaimStatus | undefined>;
  discardPending?(): Promise<boolean>;
  newLink(): Promise<AgentAuthClaimLink>;
  complete(input: { readonly productApiBaseUrl: string }): Promise<AgentAuthReceipt>;
}

export interface SecretUserCodeReader {
  read(): Promise<string>;
}

export interface VerificationUriOpener {
  open(uri: string): Promise<void>;
}

export interface StdinOnlyChildProcess {
  readonly stdin: { end(value: string): void };
  once(event: "error", listener: () => void): this;
  once(event: "exit", listener: (code: number | null) => void): this;
  kill(): boolean;
}

export type StdinOnlyProcessLauncher = (
  command: string,
  args: readonly string[],
) => StdinOnlyChildProcess;

export type LinuxPortalOpenUri = (uri: string) => Promise<void>;

export class WorkosAgentAuthCommand implements AgentAuthCommand {
  constructor(
    private readonly workos: AgentRegistrationProtocol = new WorkosAgentRegistrationClient(),
    private readonly store: AgentCredentialStore = new NativeAgentCredentialStore(),
    private readonly codeReader: SecretUserCodeReader = new HiddenStdinUserCodeReader(),
    private readonly opener: VerificationUriOpener = new SystemVerificationUriOpener(),
    private readonly request: typeof fetch = fetch,
    private readonly pending: PendingAgentClaimStore = new NativePendingAgentClaimStore(),
    private readonly endpoints: AgentEndpoints = PRODUCTION_AGENT_ENDPOINTS,
  ) {}

  /** Register, keep the claim token only in the native keyring, and return the full link. */
  async start(input: { readonly loginHint: string }): Promise<AgentAuthClaimLink> {
    await this.assertSlotFree();
    // A link may already have been sent: never orphan it. Reuse the live link, require
    // --new-link once its attempt expired, and only register again after the registration ended.
    const current = await this.pending.get();
    // An interrupted completion spent the one-use claim: its link can never be finished,
    // so never hand it out again; start a fresh registration instead.
    if (current && !current.completionStarted && Date.parse(current.registration.claimExpiresAt) > Date.now()) {
      if (current.loginHint !== input.loginHint.trim().toLowerCase()) {
        throw new Error("Another agent claim is pending for a different email; finish it with qa-army auth agent-claim or run qa-army auth logout first");
      }
      if (Date.parse(current.registration.verificationExpiresAt) > Date.now()) return claimLink(current.registration, this.endpoints.appOrigin);
      throw new Error("The pending claim link expired; run qa-army auth agent-claim --new-link true for a fresh link to the same registration");
    }
    if (current) await this.dropPending(current.registration.registrationId);
    const registration = await this.workos.register(input.loginHint);
    await this.pending.set({ registration, loginHint: input.loginHint.trim().toLowerCase() });
    return claimLink(registration, this.endpoints.appOrigin);
  }

  async pendingStatus(): Promise<PendingClaimStatus | undefined> {
    const current = await this.pending.get();
    if (!current) return undefined;
    return {
      registration_id: current.registration.registrationId,
      expires_at: current.registration.verificationExpiresAt,
      claim_expires_at: current.registration.claimExpiresAt,
      link_expired: Date.parse(current.registration.verificationExpiresAt) <= Date.now(),
      registration_expired: Date.parse(current.registration.claimExpiresAt) <= Date.now(),
    };
  }

  discardPending(): Promise<boolean> { return this.pending.delete(); }

  /** A fresh link for the same registration after the short claim attempt expired. */
  async newLink(): Promise<AgentAuthClaimLink> {
    const current = await this.pending.get();
    if (!current) throw new Error("No pending agent claim; run qa-army auth agent-register --print-link first");
    if (Date.parse(current.registration.claimExpiresAt) <= Date.now()) {
      await this.pending.delete();
      throw new Error("The agent registration expired; run qa-army auth agent-register --print-link again");
    }
    if (!this.workos.restartClaim) throw new Error("A new claim link is unavailable");
    const registration = await this.workos.restartClaim(current.registration, current.loginHint);
    await this.pending.set({ registration, loginHint: current.loginHint });
    return claimLink(registration, this.endpoints.appOrigin);
  }

  /** Read the relayed code once and finish the pending claim. Never replays completion. */
  async complete(input: { readonly productApiBaseUrl: string }): Promise<AgentAuthReceipt> {
    const productApiBaseUrl = validatedProductApiBaseUrl(input.productApiBaseUrl, this.endpoints.apiOrigin);
    const current = await this.pending.get();
    if (!current) throw new Error("No pending agent claim; run qa-army auth agent-register --print-link first");
    const registrationId = current.registration.registrationId;
    // Never remove a saved identity on a retry. If this claim already saved its identity
    // (a later step failed), finish verification without completing again.
    const existing = await this.store.get();
    if (existing) {
      if (existing.registrationId !== registrationId) {
        // The pending claim lives in this slot and cannot move to another profile. Its token is
        // unspent, so drop it and tell the user to start a fresh claim under another profile.
        await this.dropPending(registrationId);
        throw new Error(`Keyring slot ${this.store.location.account} already holds another agent identity, so this pending claim cannot finish here and was discarded; run QA_ARMY_PROFILE=<name> qa-army auth agent-register --print-link to claim a separate identity`);
      }
      await this.dropPending(registrationId);
      return this.verifySaved(existing, productApiBaseUrl);
    }
    // The claim token is one-use: an interrupted completion is never replayed.
    if (current.completionStarted) {
      await this.dropPending(registrationId);
      throw new Error("An earlier claim completion was interrupted and cannot be replayed; run qa-army auth agent-register --print-link for a new link");
    }
    const userCode = await this.codeReader.read();
    if (!userCodePattern.test(userCode)) throw new Error("The one-time user code is invalid or expired");
    await this.pending.set({ ...current, completionStarted: true });
    const receipt = await this.finish(current.registration, userCode, productApiBaseUrl);
    await this.dropPending(registrationId);
    return receipt;
  }

  async registerAndClaim(input: {
    readonly loginHint: string;
    readonly productApiBaseUrl: string;
    readonly onAwaitingUserCode: (receipt: AgentAuthAwaitingUserCode) => void;
  }): Promise<AgentAuthReceipt> {
    const productApiBaseUrl = validatedProductApiBaseUrl(input.productApiBaseUrl, this.endpoints.apiOrigin);
    await this.assertSlotFree();
    const inFlight = await this.pending.get();
    if (inFlight && !inFlight.completionStarted && Date.parse(inFlight.registration.claimExpiresAt) > Date.now()) {
      throw new Error("A printed agent claim link is still pending for this profile; finish it with qa-army auth agent-claim, or use QA_ARMY_PROFILE=<name> for another identity");
    }
    const registration = await this.workos.register(input.loginHint);
    await this.opener.open(registration.verificationUri);
    input.onAwaitingUserCode(awaitingReceipt(registration, this.endpoints.appOrigin));
    const userCode = await this.codeReader.read();
    if (!userCodePattern.test(userCode)) throw new Error("The one-time user code is invalid or expired");

    return this.finish(registration, userCode, productApiBaseUrl);
  }

  /** Never register over an identity already held in this keyring slot (AO-3). */
  private async assertSlotFree(): Promise<void> {
    if (await this.store.get()) {
      throw new Error(`Keyring slot ${this.store.location.account} already holds an agent identity; set QA_ARMY_PROFILE=<name> for a separate identity or run qa-army auth logout first`);
    }
  }

  /** Deletes only the pending-claim slot, and only when it still holds this registration. */
  private async dropPending(registrationId: string): Promise<void> {
    const current = await this.pending.get();
    if (current?.registration.registrationId === registrationId) await this.pending.delete();
  }

  private async finish(registration: AgentRegistration, userCode: string, productApiBaseUrl: string): Promise<AgentAuthReceipt> {
    // Claim completion is deliberately called exactly once. A transport failure
    // is ambiguous and requires a fresh registration instead of an automatic replay.
    const credential = await this.workos.completeClaim(registration, userCode);
    if (this.store.withCredentialLock) await this.store.withCredentialLock(() => this.store.set(credential));
    else await this.store.set(credential);
    return this.verifySaved(credential, productApiBaseUrl);
  }

  private async verifySaved(credential: AgentCredential, productApiBaseUrl: string): Promise<AgentAuthReceipt> {
    const registration = { registrationId: credential.registrationId };
    const exchanged = await this.workos.exchangeAssertion(credential.assertion);
    const qaUserId = await verifyAllowedProductCall(productApiBaseUrl, exchanged.accessToken, this.request);
    return {
      status: "AUTHENTICATED",
      registration_id: registration.registrationId,
      qa_user_id: qaUserId,
      access_token_expires_in: exchanged.expiresIn,
      allowed_operation: "getSessionBootstrap",
      credential_store: this.store.location,
    };
  }
}

function validatedProductApiBaseUrl(value: string, apiOrigin: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The QA.army Product API origin is invalid");
  }
  if (
    url.origin !== apiOrigin || (url.pathname !== "/" && url.pathname !== "") ||
    url.search || url.hash || url.username || url.password
  ) throw new Error("The QA.army Product API origin is invalid");
  return apiOrigin;
}

export class HiddenStdinUserCodeReader implements SecretUserCodeReader {
  constructor(private readonly input: Readable & { isTTY?: boolean; isRaw?: boolean; setRawMode?: (mode: boolean) => unknown } = process.stdin) {}

  async read(): Promise<string> {
    const rawMode = Boolean(this.input.isTTY && this.input.setRawMode);
    const priorRaw = Boolean(this.input.isRaw);
    if (rawMode) this.input.setRawMode?.(true);
    this.input.resume();
    try {
      return await new Promise<string>((resolve, reject) => {
        let value = "";
        const finish = (error?: Error) => {
          this.input.off("data", onData);
          this.input.off("end", onEnd);
          this.input.off("error", onError);
          if (error) reject(error);
          else resolve(value.trim().toUpperCase());
        };
        const onEnd = () => finish();
        const onError = () => finish(new Error("The one-time user code could not be read securely"));
        const onData = (chunk: Buffer | string) => {
          for (const character of String(chunk)) {
            if (character === "\u0003") return finish(new Error("Agent authentication was cancelled"));
            if (character === "\r" || character === "\n") return finish();
            if (character === "\u007f" || character === "\b") value = value.slice(0, -1);
            else if (value.length < 32 && /[A-Za-z0-9-]/.test(character)) value += character;
          }
        };
        this.input.on("data", onData);
        this.input.once("end", onEnd);
        this.input.once("error", onError);
      });
    } finally {
      if (rawMode) this.input.setRawMode?.(priorRaw);
      this.input.pause();
    }
  }
}

export class SystemVerificationUriOpener implements VerificationUriOpener {
  constructor(
    private readonly platform = process.platform,
    private readonly launcher: StdinOnlyProcessLauncher = launchStdinOnly,
    private readonly linuxPortal: LinuxPortalOpenUri = openLinuxDesktopPortal,
    private readonly appOrigin: string = PRODUCTION_AGENT_ENDPOINTS.appOrigin,
  ) {}

  async open(uri: string): Promise<void> {
    const target = validatedVerificationUri(uri, this.appOrigin);
    if (this.platform === "linux") {
      try {
        await this.linuxPortal(target.toString());
        return;
      } catch {
        throw new Error("The agent claim link could not be opened through the Linux desktop portal");
      }
    }
    if (this.platform === "darwin") {
      const escaped = target.toString().replaceAll("\\", "\\\\").replaceAll('"', '\\"');
      return runStdinScript(this.launcher, "/usr/bin/osascript", [], `open location "${escaped}"\n`);
    }
    if (this.platform === "win32") {
      const escaped = target.toString().replaceAll("'", "''");
      const script = `$target = '${escaped}'\n$start = New-Object System.Diagnostics.ProcessStartInfo\n$start.FileName = $target\n$start.UseShellExecute = $true\n[System.Diagnostics.Process]::Start($start) | Out-Null\n`;
      return runStdinScript(
        this.launcher,
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
        script,
      );
    }
    throw new Error("A secret-safe browser opener is unavailable on this operating system");
  }
}

export class MacOsStdinVerificationUriOpener implements VerificationUriOpener {
  constructor(
    private readonly platform = process.platform,
    private readonly launcher: StdinOnlyProcessLauncher = launchStdinOnly,
  ) {}

  open(uri: string): Promise<void> {
    if (this.platform !== "darwin") {
      return Promise.reject(new Error("A secret-safe browser opener is unavailable on this operating system"));
    }
    return new SystemVerificationUriOpener(this.platform, this.launcher).open(uri);
  }
}

async function runStdinScript(
  launcher: StdinOnlyProcessLauncher,
  command: string,
  args: readonly string[],
  script: string,
): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const child = launcher(command, args);
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error("The agent claim link could not be opened"));
      }, 5_000);
      child.once("error", () => {
        clearTimeout(timeout);
        reject(new Error("The agent claim link could not be opened"));
      });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        if (code === 0) resolve();
        else reject(new Error("The agent claim link could not be opened"));
      });
      child.stdin.end(script);
    });
}

function launchStdinOnly(command: string, args: readonly string[]): StdinOnlyChildProcess {
  return spawn(command, [...args], { stdio: ["pipe", "ignore", "ignore"] }) as unknown as StdinOnlyChildProcess;
}

function claimLink(registration: AgentRegistration, appOrigin: string): AgentAuthClaimLink {
  const uri = validatedVerificationUri(registration.verificationUri, appOrigin);
  return {
    status: "AWAITING_USER_CODE",
    registration_id: registration.registrationId,
    verification_uri: uri.toString(),
    expires_at: registration.verificationExpiresAt,
    claim_expires_at: registration.claimExpiresAt,
    next: "Send verification_uri to the claiming person, then run: qa-army auth agent-claim (reads the code they relay from stdin). If expires_at passes first, run: qa-army auth agent-claim --new-link true",
  };
}

function awaitingReceipt(registration: AgentRegistration, appOrigin: string): AgentAuthAwaitingUserCode {
  const uri = validatedVerificationUri(registration.verificationUri, appOrigin);
  return {
    status: "AWAITING_USER_CODE",
    registration_id: registration.registrationId,
    verification_uri_origin: uri.origin,
    verification_uri_path: uri.pathname as "/auth/agent/claim",
    expires_at: registration.verificationExpiresAt,
  };
}

function validatedVerificationUri(value: string, appOrigin: string = PRODUCTION_AGENT_ENDPOINTS.appOrigin): URL {
  let uri: URL;
  try {
    uri = new URL(value);
  } catch {
    throw new Error("WorkOS returned an invalid verification link");
  }
  if (
    uri.origin !== appOrigin || uri.pathname !== "/auth/agent/claim" || uri.hash ||
    uri.searchParams.size !== 1 || !/^(?:cat_|att_|cla_tkn_)[A-Za-z0-9_-]{20,128}$/.test(uri.searchParams.get("token") ?? "")
  ) throw new Error("WorkOS returned an invalid verification link");
  return uri;
}

async function verifyAllowedProductCall(baseUrl: string, accessToken: string, request: typeof fetch): Promise<string> {
  let response: Response;
  try {
    response = await request(`${baseUrl.replace(/\/$/, "")}/v1/session`, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
  } catch {
    throw new Error("The QA.army agent session could not be verified");
  }
  if (!response.ok) throw new Error("The QA.army agent session could not be verified");
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error("The QA.army agent session could not be verified");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("The QA.army agent session could not be verified");
  }
  const user = (body as Readonly<Record<string, unknown>>).user;
  if (!user || typeof user !== "object" || Array.isArray(user)) {
    throw new Error("The QA.army agent session could not be verified");
  }
  const userId = (user as Readonly<Record<string, unknown>>).id;
  if (typeof userId !== "string" || !qaUserIdPattern.test(userId)) {
    throw new Error("The QA.army agent session could not be verified");
  }
  return userId;
}
