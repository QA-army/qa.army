// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";
import { WorkosAgentAccessTokenProvider } from "../src/agent-access-token.js";
import type { AgentCredential, AgentCredentialStore } from "../src/agent-auth-store.js";
import { VenkatApi } from "../src/api.js";
import { AgentRegistrationError, type AgentRegistrationProtocol } from "../src/workos-agent-registration.js";

const now = Date.parse("2026-09-09T13:00:00.000Z");

describe("WorkOS agent access tokens", () => {
  it("keeps access tokens memory-only and re-exchanges the stored assertion after a 401", async () => {
    const credential = agentCredential();
    const store = agentStore(credential);
    const exchangeAssertion = vi.fn()
      .mockResolvedValueOnce({ accessToken: "header.first.signature", expiresIn: 300 })
      .mockResolvedValueOnce({ accessToken: "header.second.signature", expiresIn: 300 });
    const provider = new WorkosAgentAccessTokenProvider(
      store, protocol({ exchangeAssertion }), () => now, credential,
    );
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      const authorization = new Headers(init?.headers).get("authorization");
      if (authorization === "Bearer header.first.signature") {
        return new Response(JSON.stringify({ code: "unauthenticated" }), {
          status: 401, headers: { "content-type": "application/problem+json" },
        });
      }
      return new Response(JSON.stringify({ run: runObject() }), {
        status: 201, headers: { "content-type": "application/json" },
      });
    });

    await expect(new VenkatApi("https://app.example.test", provider, request).create(`tst_${"4".repeat(32)}`))
      .resolves.toMatchObject({ status: "READY" });
    expect(exchangeAssertion).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization"))).toEqual([
      "Bearer header.first.signature", "Bearer header.second.signature",
    ]);
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({
      "idempotency-key": request.mock.calls[1]?.[1]?.headers &&
        (request.mock.calls[1]?.[1]?.headers as Record<string, string>)["idempotency-key"],
    });
    expect(store.set).not.toHaveBeenCalled();
  });

  it("rotates an expired assertion through the native store before exchange", async () => {
    const expired = agentCredential({ assertionExpiresAt: "2026-09-09T12:59:59.000Z" });
    const refreshed = agentCredential({ assertion: "fresh.assertion.signature" });
    const store = agentStore(expired);
    const workos = protocol({
      refresh: vi.fn().mockResolvedValue(refreshed),
      exchangeAssertion: vi.fn().mockResolvedValue({ accessToken: "fresh.access.signature", expiresIn: 300 }),
    });
    const provider = new WorkosAgentAccessTokenProvider(store, workos, () => now, expired);

    await expect(provider.accessToken()).resolves.toBe("fresh.access.signature");
    expect(workos.refresh).toHaveBeenCalledWith(expired.refreshToken);
    expect(store.set).toHaveBeenCalledWith(refreshed);
    expect(workos.exchangeAssertion).toHaveBeenCalledWith(refreshed.assertion);
  });

  it("exchanges a valid assertion in parallel processes without the credential lock", async () => {
    const machine = sharedMachine(agentCredential());
    let active = 0;
    let peak = 0;
    const exchangeAssertion = vi.fn(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return { accessToken: "header.access.signature", expiresIn: 300 };
    });
    const refresh = vi.fn();
    const providers = Array.from({ length: 8 }, () => machine.process({ exchangeAssertion, refresh }));

    await expect(Promise.all(providers.map((provider) => provider.accessToken())))
      .resolves.toEqual(Array(8).fill("header.access.signature"));
    expect(peak).toBe(8);
    expect(machine.lock).not.toHaveBeenCalled();
    expect(machine.store.set).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("reads the initial credential once, then coalesces and caches in-process calls", async () => {
    const machine = sharedMachine(agentCredential());
    const exchangeAssertion = vi.fn().mockResolvedValue({ accessToken: "header.access.signature", expiresIn: 300 });
    const provider = new WorkosAgentAccessTokenProvider(
      machine.store, protocol({ exchangeAssertion }), () => now, agentCredential(),
    );

    await Promise.all([provider.accessToken(), provider.accessToken(), provider.reexchangeAfterUnauthorized()]);
    await provider.accessToken();
    expect(exchangeAssertion).toHaveBeenCalledOnce();
    expect(machine.store.get).not.toHaveBeenCalled();
  });

  it("rotates once under the lock when parallel processes are all denied", async () => {
    const machine = sharedMachine(agentCredential());
    const rotated = agentCredential({ assertion: "rotated.assertion.signature" });
    const { exchangeAssertion, refresh } = issuer(rotated);
    const providers = Array.from({ length: 6 }, () => machine.process({ exchangeAssertion, refresh }));

    await expect(Promise.all(providers.map((provider) => provider.accessToken())))
      .resolves.toEqual(Array(6).fill("header.rotated.signature"));
    expect(refresh).toHaveBeenCalledOnce();
    expect(machine.store.set).toHaveBeenCalledOnce();
    expect(machine.lock).toHaveBeenCalledTimes(6);
    expect(machine.peakLockHolders()).toBe(1);
    // Each process tries the denied assertion once and the rotated assertion once.
    expect(exchangeAssertion).toHaveBeenCalledTimes(12);
  });

  it("rotates again when an assertion another process rotated is also denied", async () => {
    const machine = sharedMachine(agentCredential());
    const second = agentCredential({ assertion: "second.assertion.signature" });
    const rotated = agentCredential({ assertion: "rotated.assertion.signature" });
    const { exchangeAssertion, refresh } = issuer(rotated);
    exchangeAssertion.mockImplementationOnce(async () => {
      await machine.store.set(second);
      throw new AgentRegistrationError("DENIED", 401);
    });

    await expect(machine.process({ exchangeAssertion, refresh }).accessToken()).resolves.toBe("header.rotated.signature");
    expect(exchangeAssertion.mock.calls.map(([assertion]) => assertion)).toEqual([
      "stored.assertion.signature", second.assertion, rotated.assertion,
    ]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("never rotates twice when the assertion it just rotated is denied", async () => {
    const machine = sharedMachine(agentCredential());
    const exchangeAssertion = vi.fn().mockRejectedValue(new AgentRegistrationError("DENIED", 401));
    const refresh = vi.fn().mockResolvedValue(agentCredential({ assertion: "rotated.assertion.signature" }));

    await expect(machine.process({ exchangeAssertion, refresh }).accessToken()).rejects.toMatchObject({ code: "DENIED" });
    expect(refresh).toHaveBeenCalledOnce();
    expect(exchangeAssertion).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the credential is removed before the denied fallback", async () => {
    const machine = sharedMachine(agentCredential());
    const refresh = vi.fn();
    const exchangeAssertion = vi.fn(async () => {
      await machine.store.delete();
      throw new AgentRegistrationError("DENIED", 401);
    });

    await expect(machine.process({ exchangeAssertion, refresh }).accessToken())
      .rejects.toThrow("No QA.army credential is available");
    expect(refresh).not.toHaveBeenCalled();
    expect(machine.store.set).not.toHaveBeenCalled();
  });

  it.each(["DEPENDENCY", "INVALID_RESPONSE", "EXPIRED"] as const)("propagates %s without retrying or locking", async (code) => {
    const machine = sharedMachine(agentCredential());
    const failure = new AgentRegistrationError(code, null);
    const exchangeAssertion = vi.fn().mockRejectedValue(failure);
    const refresh = vi.fn();

    await expect(machine.process({ exchangeAssertion, refresh }).accessToken()).rejects.toBe(failure);
    expect(exchangeAssertion).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(machine.lock).not.toHaveBeenCalled();
  });

  it("coalesces parallel processes with an expired assertion into one locked rotation", async () => {
    // Inside the 30 second skew counts as expired.
    const machine = sharedMachine(agentCredential({ assertionExpiresAt: "2026-09-09T13:00:30.000Z" }));
    const rotated = agentCredential({ assertion: "rotated.assertion.signature" });
    const { exchangeAssertion, refresh } = issuer(rotated);
    const providers = Array.from({ length: 6 }, () => machine.process({ exchangeAssertion, refresh }));

    await expect(Promise.all(providers.map((provider) => provider.accessToken())))
      .resolves.toEqual(Array(6).fill("header.rotated.signature"));
    expect(refresh).toHaveBeenCalledOnce();
    expect(machine.lock).toHaveBeenCalledTimes(6);
    expect(machine.peakLockHolders()).toBe(1);
    expect(exchangeAssertion.mock.calls.every(([assertion]) => assertion === rotated.assertion)).toBe(true);
  });

  it("keeps the 401 re-exchange under the lock and never rotates on denial", async () => {
    const machine = sharedMachine(agentCredential());
    const exchangeAssertion = vi.fn()
      .mockResolvedValueOnce({ accessToken: "header.first.signature", expiresIn: 300 })
      .mockImplementationOnce(async () => {
        expect(machine.lockHolders()).toBe(1);
        return { accessToken: "header.second.signature", expiresIn: 300 };
      })
      .mockRejectedValueOnce(new AgentRegistrationError("DENIED", 401));
    const refresh = vi.fn();
    const provider = machine.process({ exchangeAssertion, refresh });

    await provider.accessToken();
    expect(machine.lock).not.toHaveBeenCalled();
    await expect(provider.reexchangeAfterUnauthorized("header.first.signature")).resolves.toBe("header.second.signature");
    await expect(provider.reexchangeAfterUnauthorized("header.second.signature")).rejects.toMatchObject({ code: "DENIED" });
    expect(machine.lock).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("surfaces the machine-actionable 403 code and remediation without retrying", async () => {
    const provider = {
      accessToken: vi.fn().mockResolvedValue("header.access.signature"),
      reexchangeAfterUnauthorized: vi.fn(),
    };
    const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      type: "https://app.qa.army/problems/agent_capability_denied",
      title: "Use an authenticated QA.army user session for this operation.",
      status: 403,
      code: "agent_capability_denied",
    }), { status: 403, headers: { "content-type": "application/problem+json" } }));

    await expect(new VenkatApi("https://app.example.test", provider, request).operation("/v1/api-keys"))
      .rejects.toThrow(
        "QA.army API request forbidden (agent_capability_denied): Use an authenticated QA.army user session for this operation.",
      );
    expect(request).toHaveBeenCalledOnce();
    expect(provider.reexchangeAfterUnauthorized).not.toHaveBeenCalled();
  });
});

function agentCredential(overrides: Partial<AgentCredential> = {}): AgentCredential {
  return {
    registrationId: `agent_reg_${"R".repeat(26)}`,
    assertion: "stored.assertion.signature",
    assertionExpiresAt: "2026-09-09T13:10:00.000Z",
    refreshToken: `refresh_${"r".repeat(32)}`,
    refreshExpiresAt: "2026-10-09T13:00:00.000Z",
    ...overrides,
  };
}

function agentStore(credential: AgentCredential): AgentCredentialStore {
  return {
    location: { service: "qa.army.cli", account: "agent-identity" },
    get: vi.fn().mockResolvedValue(credential),
    set: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(false),
  };
}

/** One persisted credential and one exclusive lock shared by several simulated processes. */
function sharedMachine(initial: AgentCredential) {
  let persisted: AgentCredential | undefined = initial;
  let tail: Promise<unknown> = Promise.resolve();
  let holders = 0;
  let peak = 0;
  const lock = vi.fn();
  const store = {
    location: { service: "qa.army.cli", account: "agent-identity" },
    get: vi.fn(async () => persisted),
    set: vi.fn(async (credential: AgentCredential) => { persisted = credential; }),
    delete: vi.fn(async () => { persisted = undefined; return true; }),
    withCredentialLock<T>(work: () => Promise<T>): Promise<T> {
      lock();
      const run = tail.then(async () => {
        peak = Math.max(peak, ++holders);
        try { return await work(); } finally { holders -= 1; }
      });
      tail = run.catch(() => undefined);
      return run;
    },
  } satisfies AgentCredentialStore;
  return {
    store,
    lock,
    lockHolders: () => holders,
    peakLockHolders: () => peak,
    process: (overrides: Partial<AgentRegistrationProtocol>) =>
      new WorkosAgentAccessTokenProvider(store, protocol(overrides), () => now),
  };
}

/** Accepts only the rotated assertion and denies every other one. */
function issuer(rotated: AgentCredential) {
  return {
    exchangeAssertion: vi.fn(async (assertion: string) => {
      await new Promise((resolve) => setTimeout(resolve, 2));
      if (assertion !== rotated.assertion) throw new AgentRegistrationError("DENIED", 401);
      return { accessToken: "header.rotated.signature", expiresIn: 300 };
    }),
    refresh: vi.fn(async () => rotated),
  };
}

function protocol(overrides: Partial<AgentRegistrationProtocol>): AgentRegistrationProtocol {
  return {
    register: vi.fn(), completeClaim: vi.fn(),
    exchangeAssertion: vi.fn(), refresh: vi.fn(),
    ...overrides,
  } as AgentRegistrationProtocol;
}

function runObject() {
  return {
    id: `run_${"1".repeat(32)}`, status: "READY", workspace_id: `wsp_${"2".repeat(32)}`,
    project_id: `prj_${"3".repeat(32)}`, test_group_id: null, test_id: `tst_${"4".repeat(32)}`,
    run_url: `https://app.qa.army/dashboard/first/projects/prj_${"3".repeat(32)}/tests/tst_${"4".repeat(32)}/runs/run_${"1".repeat(32)}`,
    context_schema_version: 2, context_hash: `sha256:${"a".repeat(64)}`,
    resolved_at: "2026-09-09T13:00:00.000Z", cancellation_requested_at: null,
    completed_at: null, outcome_summary: null,
  };
}
