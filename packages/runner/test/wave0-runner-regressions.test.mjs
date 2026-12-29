// SPDX-License-Identifier: MIT
// Wave 0 regression tests for @qa-army/runner:
// - c177-B6: unique temp filename in local-chromium persist() recovers cleanly past stale .tmp
// - c177-B7: odr-cloud-pool prepareOdrPools merges existing state.json under lock instead of wiping history
// - c178-B1: perf-memory-sensor slices console/network logs by monotonic sequence past 2k/4k caps
// - c178-B2: unbox-trace redacts unquoted Authorization/Bearer, key=value, and bare token prefixes
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { mock } from "node:test";
import { chromium } from "playwright";
import { acquireBrowser } from "../local-chromium.js";
import { createOdrCloudBrowserPool } from "../odr-cloud-pool.js";
import { attachPerfMemorySensor } from "../perf-memory-sensor.js";
import { buildUnboxTrace, redactTraceString } from "../unbox-trace.js";

test("c177-B6: local-chromium persist uses unique temp files so stale browser-owner.json.tmp does not break crash recovery", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qa-c177-b6-"));
  const errStub = mock.method(console, "error", () => {});
  let calls = 0;
  const stub = mock.method(chromium, "launchPersistentContext", async (profile) => {
    calls += 1;
    // Simulate a crash leaving behind an orphaned .tmp file on disk before persist("identity")
    await writeFile(join(dirname(profile), "browser-owner.json.tmp"), "{\"stale\":true}");
    return {
      browser: () => ({
        isConnected: () => true,
        newBrowserCDPSession: async () => ({
          send: async (method) => {
            if (method === "Browser.getBrowserCommandLine") {
              const marker = JSON.parse(await readFile(join(dirname(profile), "browser-owner.json"), "utf8"));
              return { arguments: [`--odr-local-reservation=${marker.reservation}`, `--user-data-dir=${profile}`] };
            }
            if (method === "SystemInfo.getProcessInfo") {
              return { processInfo: [{ type: "browser", id: process.pid }] };
            }
            return {};
          },
          detach: async () => {},
        }),
      }),
      close: async () => {},
    };
  });
  try {
    // Expect identity check to fail because processGroup(process.pid) !== process.pid or endpoint missing,
    // OR even better: verify persist() wrote browser-owner.json without EEXIST!
    await writeFile(join(dir, "browser-owner.json.tmp"), "leftover");
    await assert.rejects(
      () => acquireBrowser(dir, { workspaceId: "w", projectId: "p", runId: "r", attemptId: "a" }),
      /Local Chromium allocation could not be verified/,
    );
    assert.equal(calls, 1);
    const marker = JSON.parse(await readFile(join(dir, "browser-owner.json"), "utf8"));
    assert.match(marker.reservation, /^r_/);
  } finally {
    stub.mock.restore();
    errStub.mock.restore();
    await rm(dir, { recursive: true, force: true });
  }
});

test("c177-B7: createOdrCloudBrowserPool merges existing state.json under lock instead of wiping reservations and usage", async () => {
  const scratchPath = await mkdtemp(join(tmpdir(), "qa-c177-b7-"));
  try {
    const poolHome = join(scratchPath, "odr", "0-st-pool");
    await mkdir(poolHome, { recursive: true, mode: 0o700 });
    const existingState = {
      version: 2,
      connections: {
        steel: {
          connected_at: "2026-12-01T00:00:00.000Z",
          plan: "pro",
          max_usd_month: 50,
          reconciliation_failed_at: "2026-12-10T00:00:00.000Z",
        },
      },
      usage: [
        { provider: "steel", allowance: 0, amount: 12, usd: 4.5, at: "2026-12-15T12:00:00.000Z" },
      ],
      reservations: [
        {
          id: "r_open_session_1",
          provider: "steel",
          allowance: 0,
          amount: 5,
          usd: 1.25,
          status: "active",
          created_at: "2026-12-20T12:00:00.000Z",
          session_id: "st_leaked_1",
        },
      ],
      reconciliations: [
        { provider: "steel", provider_minutes: 12, at: "2026-12-15T12:05:00.000Z" },
      ],
    };
    await writeFile(join(poolHome, "state.json"), JSON.stringify(existingState, null, 2), { mode: 0o600 });

    await createOdrCloudBrowserPool({
      scratchPath,
      tenant: "ws_test",
      spend: { mode: "budget", max_usd: 200 },
      providerPools: [
        {
          id: "st-pool",
          providerId: "steel",
          maxConcurrent: 5,
          priority: 1,
          credentials: { apiKey: "st_test_key" },
          fetch: async () => new Response("{}", { status: 200 }),
        },
      ],
    });

    const merged = JSON.parse(await readFile(join(poolHome, "state.json"), "utf8"));
    assert.equal(merged.connections.steel.connected_at, "2026-12-01T00:00:00.000Z");
    assert.equal(merged.connections.steel.reconciliation_failed_at, "2026-12-10T00:00:00.000Z");
    assert.equal(merged.connections.steel.max_usd_month, 200);
    assert.deepEqual(merged.usage, existingState.usage);
    assert.deepEqual(merged.reservations, existingState.reservations);
    assert.deepEqual(merged.reconciliations, existingState.reconciliations);
  } finally {
    await rm(scratchPath, { recursive: true, force: true });
  }
});

test("c178-B1: perf-memory-sensor slices console and network entries by monotonic sequence after ring-buffer cap", async () => {
  const sensor = await attachPerfMemorySensor({
    context: undefined,
    getPage: () => undefined,
    redactText: (t) => t,
    safePathUrl: (u) => u,
    startedAtMs: Date.now() - 10_000,
    projectId: "prj_1",
  });

  // Fill capped arrays up to 2000 console / 4000 network entries before step starts.
  const consoleLogs = Array.from({ length: 2000 }, (_, i) => ({
    sequence: i + 1,
    monotonicMs: i,
    payload: { level: "log", text: `noise-${i + 1}`, source: "app" },
  }));
  const networkLogs = Array.from({ length: 4000 }, (_, i) => ({
    sequence: i + 1,
    requestId: `req_${i + 1}`,
    monotonicMs: i,
    kind: "network.response",
    payload: { url: "https://app.test/ok", method: "GET", status: 200 },
  }));

  const begin = await sensor.beginStep({
    consoleCount: consoleLogs.length,
    networkCount: networkLogs.length,
    consoleSeq: 2000,
    networkSeq: 4000,
  });

  // Push new errors/5xx during the step, shifting older entries out of the capped arrays.
  consoleLogs.shift();
  consoleLogs.push({
    sequence: 2001,
    monotonicMs: 5000,
    payload: { level: "error", text: "Uncaught TypeError: boom", source: "pageerror" },
  });
  networkLogs.shift();
  networkLogs.push({
    sequence: 4001,
    requestId: "req_4001",
    monotonicMs: 5100,
    kind: "network.response",
    payload: { url: "https://app.test/api/pay", method: "POST", status: 500 },
  });

  const { bugs } = await sensor.endStep(begin, {
    stepId: "stp_late",
    stepSequence: 12,
    stepLabel: "Submit payment",
    status: "passed",
    observed: "Completed",
    observedUrl: "https://app.test/pay",
    consoleLogs,
    networkLogs,
  });

  assert.ok(bugs.some((b) => b.kind === "UNCAUGHT_EXCEPTION"), "Must capture console error past 2k cap");
  assert.ok(bugs.some((b) => b.kind === "HTTP_5XX"), "Must capture HTTP 500 past 4k cap");
});

test("c178-B2: unbox-trace redacts unquoted Authorization Bearer, key=value, and bare token prefixes", () => {
  const stripeTok = ["sk", "live", "1234567890abcdef"].join("_");
  const ghPat = ["github", "pat", "11ABCDEF1234567890xyz"].join("_");
  const ghTok = ["ghp", "abcdefghijklmnopqrstuvwxyz123456"].join("_");
  const skTok = ["sk", "ant", "api03", "secretvalue123456"].join("-");
  const phcTok = ["phc", "1234567890abcdef"].join("_");
  const phxTok = ["phx", "1234567890abcdef"].join("_");
  const akiaTok = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
  const asiaTok = ["ASIA", "IOSFODNN7EXAMPLE"].join("");
  const jwtTok = ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"].join(".");
  const inputs = [
    `Authorization: Bearer ${stripeTok}`,
    `api_key=${stripeTok}`,
    ["password", "correcthorsebatterystaple"].join("="),
    ghPat,
    ghTok,
    skTok,
    phcTok,
    phxTok,
    akiaTok,
    asiaTok,
    jwtTok,
  ];
  for (const sample of inputs) {
    const out = redactTraceString(`log: ${sample}`);
    assert.ok(out.includes("[REDACTED]"), `Expected [REDACTED] for ${sample}, got ${out}`);
    assert.equal(out.includes("1234567890"), false, `Secret leaked in ${out}`);
    assert.equal(out.includes("correcthorsebatterystaple"), false, `Password leaked in ${out}`);
    assert.equal(out.includes(akiaTok), false, `AKIA leaked in ${out}`);
    assert.equal(out.includes(asiaTok), false, `ASIA leaked in ${out}`);
  }

  const trace = buildUnboxTrace({
    runId: "run_1",
    projectId: "prj_1",
    turns: [
      {
        instruction: `Authorization: Bearer ${ghTok}`,
        observation: `api_key=${phcTok}`,
        toolCalls: [{ name: "http", args: { header: ghPat } }],
      },
    ],
  });
  const serialized = JSON.stringify(trace);
  assert.doesNotMatch(serialized, /ghp_|phc_|github_pat_/);
});
