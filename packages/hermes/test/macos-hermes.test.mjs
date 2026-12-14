import test from "node:test";
import assert from "node:assert/strict";
import { buildSessionRunContext, probeHermesMacosHost, runMacosHermesSession } from "../index.js";

test("probeHermesMacosHost scrubs secrets from env and reports runtime readiness", async () => {
  const seenEnvs = [];
  const fakeExec = async (_bin, _args, opts) => {
    seenEnvs.push(opts.env);
    return { stdout: "Hermes Agent v0.21.1\n", stderr: "" };
  };
  const probe = await probeHermesMacosHost({
    execFileFn: fakeExec,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: "/var/empty/hermes",
      OPENAI_API_KEY: ["sk", "example", "0000000000000000"].join("-"),
      APPLE_TESTFLIGHT_P8: "SECRET_P8",
      FIREBASE_TOKEN: "SECRET_FAD",
    },
  });
  assert.equal(probe.cliReady, true);
  assert.equal(probe.pythonReady, true);
  assert.equal(probe.cliVersion, "Hermes Agent v0.21.1");
  for (const env of seenEnvs) {
    assert.equal("OPENAI_API_KEY" in env, false);
    assert.equal("APPLE_TESTFLIGHT_P8" in env, false);
    assert.equal("FIREBASE_TOKEN" in env, false);
  }
});

test("runMacosHermesSession pins desktop-macos-arm64 context, rejects secrets, and emits telemetry", async () => {
  const runContext = buildSessionRunContext({
    workspaceId: "wsp_macos",
    projectId: "prj_macos",
    approvedMemory: [{ id: "mem_mac_1", revision: 1, state: "approved", text: "Launch macOS bundle cleanly." }],
    eligibleSkills: [],
  });
  await assert.rejects(
    runMacosHermesSession({
      sessionId: "mac_secret_reject",
      targetProfile: "desktop-macos-arm64",
      bundleId: "army.qa.desktop",
      desktopGuidance: `Use api_key=supersecretvalue123`,
      runContext,
      memoryReceipt: { schema: "qa.hermes-memory-receipt.v1", mode: "no_new_memory", rationale: "No change needed." },
    }),
    /Refusing credential-like value/,
  );

  const out = await runMacosHermesSession({
    sessionId: "mac_session_1",
    targetProfile: "desktop-macos-arm64",
    bundleId: "army.qa.desktop",
    desktopGuidance: "Verify Settings window opens on macOS Apple Silicon.",
    runContext,
    memoryReceipt: { schema: "qa.hermes-memory-receipt.v1", mode: "no_new_memory", rationale: "Verified desktop target." },
  });
  assert.equal(out.ok, true);
  assert.equal(out.targetProfile, "desktop-macos-arm64");
  assert.equal(out.bundleId, "army.qa.desktop");
  assert.equal(out.memoryReceipt.runContextDigest, runContext.contextDigest);
  assert.equal(typeof out.telemetry.turnDurationMs, "number");
});
