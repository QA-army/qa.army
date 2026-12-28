// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  HiddenStdinUserCodeReader,
  MacOsStdinVerificationUriOpener,
  SystemVerificationUriOpener,
  WorkosAgentAuthCommand,
  type StdinOnlyChildProcess,
} from "../src/agent-auth-flow.js";
import type { AgentCredentialStore } from "../src/agent-auth-store.js";
import type { AgentRegistrationProtocol } from "../src/workos-agent-registration.js";

const registrationId = `agent_reg_${"R".repeat(26)}`;
const attemptToken = `cat_${"A".repeat(24)}_-B6G8`;
const claimToken = `clm_${"C".repeat(26)}`;
const userCode = "BCDF-GHJK";
const assertion = "header.payload.signature";
const refreshToken = `rt_${"T".repeat(30)}`;
const accessToken = "access.payload.signature";
const qaUserId = `usr_${"1".repeat(32)}`;

function fixture(overrides: { readonly storeFailure?: boolean } = {}) {
  const order: string[] = [];
  const protocol: AgentRegistrationProtocol = {
    register: vi.fn(async () => {
      order.push("register");
      return {
        registrationId,
        claimToken,
        claimExpiresAt: "2026-09-08T18:00:00.000Z",
        verificationUri: `https://app.qa.army/auth/agent/claim?token=${attemptToken}`,
        verificationExpiresAt: "2026-09-08T17:30:00.000Z",
      };
    }),
    completeClaim: vi.fn(async () => {
      order.push("complete");
      return {
        registrationId,
        assertion,
        assertionExpiresAt: "2026-09-11T17:00:00.000Z",
        refreshToken,
        refreshExpiresAt: "2026-10-08T17:00:00.000Z",
      };
    }),
    exchangeAssertion: vi.fn(async () => {
      order.push("exchange");
      return { accessToken, expiresIn: 300 };
    }),
    refresh: vi.fn(),
  };
  const store: AgentCredentialStore = {
    location: { service: "qa.army.cli", account: "agent-identity" },
    get: vi.fn(),
    set: vi.fn(async () => {
      order.push("vault");
      if (overrides.storeFailure) throw new Error("native store unavailable");
    }),
    delete: vi.fn(),
  };
  const opener = { open: vi.fn(async () => { order.push("open"); }) };
  const codeReader = { read: vi.fn(async () => { order.push("read"); return userCode; }) };
  const request = vi.fn<typeof fetch>(async () => {
    order.push("api");
    return new Response(JSON.stringify({ user: { id: qaUserId }, destination: { kind: "create_workspace", path: "/onboarding/workspace" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { order, protocol, store, opener, codeReader, request };
}

describe("one-link manual-code agent authentication", () => {
  it("opens one link, consumes one hidden code, vaults credentials before exchange, and verifies M2", async () => {
    const f = fixture();
    const awaiting: unknown[] = [];
    const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request);
    const result = await command.registerAndClaim({
      loginHint: "person@example.com",
      productApiBaseUrl: "https://api.qa.army",
      onAwaitingUserCode: (value) => awaiting.push(value),
    });

    expect(f.order).toEqual(["register", "open", "read", "complete", "vault", "exchange", "api"]);
    expect(f.opener.open).toHaveBeenCalledOnce();
    expect(f.codeReader.read).toHaveBeenCalledOnce();
    expect(f.protocol.completeClaim).toHaveBeenCalledOnce();
    expect(f.store.set).toHaveBeenCalledOnce();
    expect(f.request.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: `Bearer ${accessToken}` });
    expect(awaiting).toEqual([{
      status: "AWAITING_USER_CODE",
      registration_id: registrationId,
      verification_uri_origin: "https://app.qa.army",
      verification_uri_path: "/auth/agent/claim",
      expires_at: "2026-09-08T17:30:00.000Z",
    }]);
    expect(result).toEqual({
      status: "AUTHENTICATED",
      registration_id: registrationId,
      qa_user_id: qaUserId,
      access_token_expires_in: 300,
      allowed_operation: "getSessionBootstrap",
      credential_store: f.store.location,
    });
    const visible = JSON.stringify([awaiting, result]);
    for (const secret of [attemptToken, claimToken, userCode, assertion, refreshToken, accessToken]) {
      expect(visible).not.toContain(secret);
    }
  });

  it("does not exchange or call QA.army when the post-claim native-vault write fails", async () => {
    const f = fixture({ storeFailure: true });
    const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request);
    await expect(command.registerAndClaim({
      loginHint: "person@example.com",
      productApiBaseUrl: "https://api.qa.army",
      onAwaitingUserCode: () => undefined,
    })).rejects.toThrow("native store unavailable");
    expect(f.protocol.completeClaim).toHaveBeenCalledOnce();
    expect(f.protocol.exchangeAssertion).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
  });

  it("rejects an attacker-controlled Product API origin before registration or token exchange", async () => {
    const f = fixture();
    const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request);
    await expect(command.registerAndClaim({
      loginHint: "person@example.com",
      productApiBaseUrl: "https://attacker.example/collect",
      onAwaitingUserCode: () => undefined,
    })).rejects.toThrow("The QA.army Product API origin is invalid");
    expect(f.protocol.register).not.toHaveBeenCalled();
    expect(f.protocol.completeClaim).not.toHaveBeenCalled();
    expect(f.protocol.exchangeAssertion).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
  });

  it("reads a TTY user code with echo disabled and restores terminal mode", async () => {
    const modes: boolean[] = [];
    const input = new PassThrough() as PassThrough & {
      isTTY: boolean;
      isRaw: boolean;
      setRawMode(mode: boolean): void;
    };
    input.isTTY = true;
    input.isRaw = false;
    input.setRawMode = (mode) => { modes.push(mode); input.isRaw = mode; };
    const read = new HiddenStdinUserCodeReader(input).read();
    input.end("bcdf-ghjk\n");

    await expect(read).resolves.toBe(userCode);
    expect(modes).toEqual([true, false]);
  });

  it("opens the token-bearing URI through stdin with an empty child-process argument list", async () => {
    const calls: Array<{ readonly command: string; readonly args: readonly string[]; readonly stdin: string }> = [];
    const launcher = (command: string, args: readonly string[]): StdinOnlyChildProcess => {
      const emitter = new EventEmitter();
      const call = { command, args, stdin: "" };
      calls.push(call);
      const child = Object.assign(emitter, {
        stdin: { end: (value: string) => { call.stdin = value; queueMicrotask(() => emitter.emit("exit", 0)); } },
        kill: () => true,
      });
      return child as unknown as StdinOnlyChildProcess;
    };
    const uri = `https://app.qa.army/auth/agent/claim?token=${attemptToken}`;
    await new MacOsStdinVerificationUriOpener("darwin", launcher).open(uri);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("/usr/bin/osascript");
    expect(calls[0]?.args).toEqual([]);
    expect(calls[0]?.stdin).toContain(uri);
    expect(JSON.stringify(calls[0]?.args)).not.toContain(attemptToken);
  });

  it("opens Windows verification through a stdin script with only static process arguments", async () => {
    const calls: Array<{ readonly command: string; readonly args: readonly string[]; readonly stdin: string }> = [];
    const launcher = successfulLauncher(calls);
    const uri = `https://app.qa.army/auth/agent/claim?token=${attemptToken}`;

    await new SystemVerificationUriOpener("win32", launcher).open(uri);

    expect(calls[0]?.command).toBe("powershell.exe");
    expect(calls[0]?.stdin).toContain(uri);
    expect(JSON.stringify(calls[0]?.args)).not.toContain(attemptToken);
  });

  it("opens Linux verification in process through the desktop portal", async () => {
    const portal = vi.fn(async () => undefined);
    const launcher = vi.fn();
    const uri = `https://app.qa.army/auth/agent/claim?token=${attemptToken}`;

    await new SystemVerificationUriOpener("linux", launcher, portal).open(uri);

    expect(portal).toHaveBeenCalledWith(uri);
    expect(launcher).not.toHaveBeenCalled();
  });
});

function successfulLauncher(
  calls: Array<{ readonly command: string; readonly args: readonly string[]; readonly stdin: string }>,
) {
  return (command: string, args: readonly string[]): StdinOnlyChildProcess => {
    const emitter = new EventEmitter();
    const call = { command, args, stdin: "" };
    calls.push(call);
    return Object.assign(emitter, {
      stdin: { end: (value: string) => { call.stdin = value; queueMicrotask(() => emitter.emit("exit", 0)); } },
      kill: () => true,
    }) as unknown as StdinOnlyChildProcess;
  };
}

describe("relayable claim link for remote, CI and sandboxed agents (AO-1, AO-4)", () => {
  function pendingStore() {
    let value: unknown;
    return {
      get: vi.fn(async () => value as never),
      set: vi.fn(async (next: unknown) => { value = next; }),
      delete: vi.fn(async () => { const had = value !== undefined; value = undefined; return had; }),
    };
  }

  it("prints the full link without opening a browser, then completes once from the relayed code", async () => {
    const f = fixture();
    const pending = pendingStore();
    const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request, pending);
    const link = await command.start({ loginHint: "Person@Example.com" });
    expect(link).toMatchObject({
      status: "AWAITING_USER_CODE", registration_id: registrationId,
      verification_uri: `https://app.qa.army/auth/agent/claim?token=${attemptToken}`,
      expires_at: "2026-09-08T17:30:00.000Z", claim_expires_at: "2026-09-08T18:00:00.000Z",
    });
    expect(JSON.stringify(link)).not.toContain(claimToken);
    expect(f.opener.open).not.toHaveBeenCalled();
    expect(pending.set).toHaveBeenCalledWith(expect.objectContaining({ loginHint: "person@example.com" }));

    const receipt = await command.complete({ productApiBaseUrl: "https://api.qa.army" });
    expect(receipt).toMatchObject({ status: "AUTHENTICATED", registration_id: registrationId, qa_user_id: qaUserId });
    expect(f.protocol.completeClaim).toHaveBeenCalledOnce();
    expect(pending.delete).toHaveBeenCalledOnce();
    await expect(command.complete({ productApiBaseUrl: "https://api.qa.army" })).rejects.toThrow("No pending agent claim");
    expect(f.protocol.completeClaim).toHaveBeenCalledOnce();
  });

  it("reuses a live pending link instead of orphaning one already sent", async () => {
    vi.useFakeTimers({ now: new Date("2026-09-08T17:10:00.000Z") });
    try {
      const f = fixture();
      const pending = pendingStore();
      const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request, pending);
      const first = await command.start({ loginHint: "person@example.com" });
      expect(await command.start({ loginHint: "person@example.com" })).toEqual(first);
      expect(f.protocol.register).toHaveBeenCalledOnce();
      await expect(command.start({ loginHint: "other@example.com" })).rejects.toThrow("different email");
      vi.setSystemTime(new Date("2026-09-08T17:31:00.000Z"));
      await expect(command.start({ loginHint: "person@example.com" })).rejects.toThrow("--new-link true");
      expect(await command.pendingStatus()).toMatchObject({ registration_id: registrationId, link_expired: true, registration_expired: false });
      vi.setSystemTime(new Date("2026-09-08T18:01:00.000Z"));
      await command.start({ loginHint: "person@example.com" });
      expect(f.protocol.register).toHaveBeenCalledTimes(2);
      expect(await command.discardPending()).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("issues a fresh link for the same registration after the attempt expires", async () => {
    vi.useFakeTimers({ now: new Date("2026-09-08T17:40:00.000Z") });
    try {
      const f = fixture();
      const fresh = `cat_${"N".repeat(24)}`;
      const restartClaim = vi.fn(async (registration: { claimToken: string }) => ({
        ...(await f.protocol.register("person@example.com")), claimToken: registration.claimToken,
        verificationUri: `https://app.qa.army/auth/agent/claim?token=${fresh}`, verificationExpiresAt: "2026-09-08T17:45:00.000Z",
      }));
      const pending = pendingStore();
      const command = new WorkosAgentAuthCommand({ ...f.protocol, restartClaim }, f.store, f.codeReader, f.opener, f.request, pending);
      await command.start({ loginHint: "person@example.com" });
      const link = await command.newLink();
      expect(restartClaim).toHaveBeenCalledWith(expect.objectContaining({ claimToken }), "person@example.com");
      expect(link.verification_uri).toContain(fresh);
      vi.setSystemTime(new Date("2026-09-08T18:00:01.000Z"));
      await expect(command.newLink()).rejects.toThrow("registration expired");
    } finally { vi.useRealTimers(); }
  });
});

describe("one identity per keyring slot (AO-3)", () => {
  it("refuses to register over an identity the slot already holds", async () => {
    const f = fixture();
    vi.mocked(f.store.get).mockResolvedValue({ registrationId, assertion, assertionExpiresAt: "2099-01-01T00:00:00.000Z",
      refreshToken, refreshExpiresAt: "2099-01-01T00:00:00.000Z" });
    const pending = { get: vi.fn(), set: vi.fn(), delete: vi.fn() };
    const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request, pending);
    await expect(command.start({ loginHint: "person@example.com" })).rejects.toThrow("QA_ARMY_PROFILE");
    await expect(command.registerAndClaim({ loginHint: "person@example.com", productApiBaseUrl: "https://api.qa.army",
      onAwaitingUserCode: vi.fn() })).rejects.toThrow("already holds an agent identity");
    expect(f.protocol.register).not.toHaveBeenCalled();
    vi.mocked(pending.get).mockResolvedValue({ loginHint: "person@example.com", registration: {
      registrationId, claimToken, claimExpiresAt: "2099-01-01T00:00:00.000Z",
      verificationUri: `https://app.qa.army/auth/agent/claim?token=${attemptToken}`, verificationExpiresAt: "2099-01-01T00:00:00.000Z" } } as never);
    vi.mocked(f.store.get).mockResolvedValue({ registrationId: `agent_reg_${"O".repeat(26)}`, assertion, assertionExpiresAt: "2099-01-01T00:00:00.000Z",
      refreshToken, refreshExpiresAt: "2099-01-01T00:00:00.000Z" });
    await expect(command.complete({ productApiBaseUrl: "https://api.qa.army" })).rejects.toThrow(/cannot finish here and was discarded.*QA_ARMY_PROFILE/);
    expect(f.protocol.completeClaim).not.toHaveBeenCalled();
    expect(f.codeReader.read).not.toHaveBeenCalled();
    expect(pending.delete).toHaveBeenCalledOnce();
    expect(f.store.delete).not.toHaveBeenCalled();
  });

  it("a retry after the identity was saved verifies it without completing again or deleting it", async () => {
    const f = fixture();
    vi.mocked(f.store.get).mockResolvedValue({ registrationId, assertion, assertionExpiresAt: "2099-01-01T00:00:00.000Z",
      refreshToken, refreshExpiresAt: "2099-01-01T00:00:00.000Z" });
    let saved: unknown = { loginHint: "person@example.com", registration: { registrationId, claimToken, claimExpiresAt: "2099-01-01T00:00:00.000Z",
      verificationUri: `https://app.qa.army/auth/agent/claim?token=${attemptToken}`, verificationExpiresAt: "2099-01-01T00:00:00.000Z" } };
    const pending = { get: vi.fn(async () => saved as never), set: vi.fn(), delete: vi.fn(async () => { saved = undefined; return true; }) };
    const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request, pending);
    expect(await command.complete({ productApiBaseUrl: "https://api.qa.army" })).toMatchObject({ status: "AUTHENTICATED", registration_id: registrationId });
    expect(f.protocol.completeClaim).not.toHaveBeenCalled();
    expect(f.store.delete).not.toHaveBeenCalled();
    expect(pending.delete).toHaveBeenCalledOnce();
  });

  it("never replays an interrupted completion", async () => {
    const f = fixture();
    vi.mocked(f.protocol.completeClaim).mockRejectedValueOnce(new Error("ambiguous transport failure"));
    let saved: unknown = { loginHint: "person@example.com", registration: { registrationId, claimToken, claimExpiresAt: "2099-01-01T00:00:00.000Z",
      verificationUri: `https://app.qa.army/auth/agent/claim?token=${attemptToken}`, verificationExpiresAt: "2099-01-01T00:00:00.000Z" } };
    const pending = { get: vi.fn(async () => saved as never), set: vi.fn(async (next: unknown) => { saved = next; }), delete: vi.fn(async () => { saved = undefined; return true; }) };
    const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request, pending);
    await expect(command.complete({ productApiBaseUrl: "https://api.qa.army" })).rejects.toThrow("ambiguous");
    expect(saved).toMatchObject({ completionStarted: true });
    await expect(command.complete({ productApiBaseUrl: "https://api.qa.army" })).rejects.toThrow("cannot be replayed");
    expect(f.protocol.completeClaim).toHaveBeenCalledOnce();
    expect(saved).toBeUndefined();
  });
});

describe("pending claims that cannot be finished (cli#38 Bugbot)", () => {
  const live = { loginHint: "person@example.com", registration: { registrationId, claimToken, claimExpiresAt: "2099-01-01T00:00:00.000Z",
    verificationUri: `https://app.qa.army/auth/agent/claim?token=${attemptToken}`, verificationExpiresAt: "2099-01-01T00:00:00.000Z" } };

  it("start never re-issues a link whose completion was interrupted; it registers anew", async () => {
    const f = fixture();
    let saved: unknown = { ...live, completionStarted: true };
    const pending = { get: vi.fn(async () => saved as never), set: vi.fn(async (next: unknown) => { saved = next; }), delete: vi.fn(async () => { saved = undefined; return true; }) };
    const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request, pending);
    const link = await command.start({ loginHint: "person@example.com" });
    expect(f.protocol.register).toHaveBeenCalledOnce();
    expect(pending.delete).toHaveBeenCalledOnce();
    expect(saved).not.toHaveProperty("completionStarted");
    expect(link.registration_id).toBe(registrationId);
  });

  it("interactive registration cannot occupy a slot while a printed link is still pending", async () => {
    const f = fixture();
    const pending = { get: vi.fn(async () => live as never), set: vi.fn(), delete: vi.fn() };
    const command = new WorkosAgentAuthCommand(f.protocol, f.store, f.codeReader, f.opener, f.request, pending);
    await expect(command.registerAndClaim({ loginHint: "person@example.com", productApiBaseUrl: "https://api.qa.army",
      onAwaitingUserCode: vi.fn() })).rejects.toThrow("still pending");
    expect(f.protocol.register).not.toHaveBeenCalled();
    expect(f.store.set).not.toHaveBeenCalled();
  });
});

