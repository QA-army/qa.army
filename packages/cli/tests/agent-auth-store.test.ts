// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";
import { NativeAgentCredentialStore, agentIdentityAccount, type AgentCredential } from "../src/agent-auth-store.js";
import type { NativeKeyringEntry } from "../src/auth-store.js";

const credential: AgentCredential = {
  registrationId: `agent_reg_${"R".repeat(26)}`,
  assertion: "header.payload.signature",
  assertionExpiresAt: "2026-09-11T12:00:00.000Z",
  refreshToken: `rt_${"A".repeat(30)}`,
  refreshExpiresAt: "2026-10-08T12:00:00.000Z",
};

function entry(overrides: Partial<NativeKeyringEntry> = {}): NativeKeyringEntry {
  return {
    getPassword: vi.fn().mockResolvedValue(undefined),
    setPassword: vi.fn().mockResolvedValue(undefined),
    deleteCredential: vi.fn().mockResolvedValue(false),
    ...overrides,
  };
}

describe("native WorkOS agent credential store", () => {
  it("writes assertion and rotating refresh material directly to one native-vault record", async () => {
    const native = entry({ getPassword: vi.fn().mockResolvedValue(JSON.stringify(credential)) });
    const store = new NativeAgentCredentialStore(async () => native);
    expect(store.location).toEqual({ service: "qa.army.cli", account: "agent-identity" });

    await store.set(credential);
    await expect(store.get()).resolves.toEqual(credential);
    expect(native.setPassword).toHaveBeenCalledWith(JSON.stringify(credential), expect.any(AbortSignal));
  });

  it("rejects malformed records and redacts native-vault failures", async () => {
    const store = new NativeAgentCredentialStore(async () => entry({
      setPassword: vi.fn().mockRejectedValue(new Error(credential.assertion)),
      getPassword: vi.fn().mockRejectedValue(new Error(credential.refreshToken)),
    }));
    await expect(store.set({ ...credential, assertion: "invalid" })).rejects.toThrow("WorkOS returned an invalid agent credential");
    await expect(store.set(credential)).rejects.toThrow("The native operating-system credential store is unavailable");
    await expect(store.get()).rejects.toThrow("The native operating-system credential store is unavailable");
  });

  it("namespaces one slot per QA_ARMY_PROFILE and never overwrites another identity (AO-3)", async () => {
    expect(agentIdentityAccount(undefined)).toBe("agent-identity");
    expect(agentIdentityAccount("landing-dogfood")).toBe("agent-identity.landing-dogfood");
    expect(() => agentIdentityAccount("../other")).toThrow("QA_ARMY_PROFILE");
    expect(() => agentIdentityAccount("pending-claim")).toThrow("reserved");
    const profiled = new NativeAgentCredentialStore(async () => entry(), agentIdentityAccount("ci"));
    expect(profiled.location).toEqual({ service: "qa.army.cli", account: "agent-identity.ci" });

    const native = entry({ getPassword: vi.fn().mockResolvedValue(JSON.stringify(credential)) });
    const store = new NativeAgentCredentialStore(async () => native);
    const other = { ...credential, registrationId: `agent_reg_${"O".repeat(26)}` };
    await expect(store.set(other)).rejects.toThrow("already holds another agent identity");
    expect(native.setPassword).not.toHaveBeenCalled();
    await store.set({ ...credential, refreshToken: `rt_${"B".repeat(30)}` }); // same identity refresh still rotates
    expect(native.setPassword).toHaveBeenCalledOnce();
  });
});
