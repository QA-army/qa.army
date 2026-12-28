import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runGracefulShutoff } from "../graceful-shutoff.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const INFRA_MACOS = resolve(HERE, "..");

test("launchd plists pass schema/lint validation, define 24h StartInterval, and contain zero secrets", () => {
  const runnerPlist = join(INFRA_MACOS, "com.qa-army.macos-runner.plist");
  const shutoffPlist = join(INFRA_MACOS, "com.qa-army.macos-auto-shutoff.plist");

  for (const file of [runnerPlist, shutoffPlist]) {
    const xml = readFileSync(file, "utf8");
    assert.match(xml, /<plist version="1\.0">/);
    assert.doesNotMatch(xml, /SECRET|PASSWORD|API_KEY|ACCESS_TOKEN|\.p8/i);
    if (process.platform === "darwin") {
      execFileSync("plutil", ["-lint", file], { stdio: "pipe" });
    }
  }

  const runnerXml = readFileSync(runnerPlist, "utf8");
  assert.doesNotMatch(runnerXml, /<key>SuccessfulExit<\/key>/);
  assert.match(runnerXml, /<key>PathState<\/key>/);
  assert.match(runnerXml, /drain\.requested<\/key>\s*<false\/>/);
  assert.match(runnerXml, /<key>DATABASE_URL<\/key>/);
  assert.match(runnerXml, /<key>TEMPORAL_ADDRESS<\/key>\s*<string>127\.0\.0\.1:7233<\/string>/);
  assert.match(runnerXml, /<key>QA_ARMY_MACOS_ENV_FILE<\/key>/);
  assert.match(runnerXml, /start-runner\.sh/);

  const shutoffXml = readFileSync(shutoffPlist, "utf8");
  assert.match(shutoffXml, /<key>StartInterval<\/key>\s*<integer>86400<\/integer>/);
  assert.match(shutoffXml, /graceful-shutoff\.sh/);
});

test("start-runner.sh loads DATABASE_URL and TEMPORAL_ADDRESS from QA_ARMY_MACOS_ENV_FILE and fails clearly when missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-macos-runner-env-"));
  const startScript = join(INFRA_MACOS, "start-runner.sh");
  try {
    const envFile = join(dir, "macos-runner.env");
    writeFileSync(
      envFile,
      "DATABASE_URL=postgres://runner@127.0.0.1:5432/qa_army\nTEMPORAL_ADDRESS=10.0.0.2:7233\n",
      "utf8",
    );
    const fakeNode = join(dir, "fake-node.sh");
    writeFileSync(fakeNode, "#!/usr/bin/env bash\nprintf '%s|%s\\n' \"$DATABASE_URL\" \"$TEMPORAL_ADDRESS\"\n", { mode: 0o755 });

    const out = execFileSync(startScript, [], {
      env: {
        PATH: process.env.PATH,
        QA_ARMY_MACOS_ENV_FILE: envFile,
        QA_ARMY_NODE_BIN: fakeNode,
        QA_ARMY_WORKER_ENTRY: "/opt/qa-army/source/apps/worker/main.js",
      },
      encoding: "utf8",
    });
    assert.equal(out.trim(), "postgres://runner@127.0.0.1:5432/qa_army|10.0.0.2:7233");

    assert.throws(
      () =>
        execFileSync(startScript, [], {
          env: {
            PATH: process.env.PATH,
            QA_ARMY_MACOS_ENV_FILE: join(dir, "missing.env"),
            QA_ARMY_MACOS_STATE_DIR: dir,
            TEMPORAL_ADDRESS: "127.0.0.1:7233",
            QA_ARMY_NODE_BIN: fakeNode,
          },
          stdio: "pipe",
        }),
      /DATABASE_URL is required/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("graceful 24h shutoff stops Temporal polling, waits for in-flight Runs, runs odr sweep, then invokes pmset sleepnow", async () => {
  const order = [];
  let inFlightCount = 2;
  const powerCalls = [];
  let currentMs = 1_000;

  const { receipt, events } = await runGracefulShutoff({
    action: "sleep",
    graceMs: 30_000,
    pollIntervalMs: 50,
    dryRun: false,
    stopPolling: async () => {
      order.push("stop_polling");
    },
    listInFlightRuns: async () => {
      order.push(`check_in_flight:${inFlightCount}`);
      const items = Array.from({ length: inFlightCount }, (_, i) => `run_${i}.json`);
      if (inFlightCount > 0) inFlightCount -= 1;
      return items;
    },
    sweepFn: async () => {
      order.push("odr_sweep");
      return { closureStatus: "verified", swept: 1, unverified: 0 };
    },
    executePowerCommand: async (action) => {
      order.push(`power:${action}`);
      powerCalls.push(action);
    },
    sleepFn: async (ms) => {
      currentMs += ms;
    },
    nowMs: () => currentMs,
  });

  assert.equal(receipt.schemaVersion, "macos-shutoff-receipt.v1");
  assert.equal(receipt.pollingStopped, true);
  assert.equal(receipt.drainedInFlightRuns, 2);
  assert.equal(receipt.timedOut, false);
  assert.equal(receipt.odrSweepStatus, "verified");
  assert.equal(receipt.action, "sleep");
  assert.equal(receipt.executed, true);
  assert.deepEqual(powerCalls, ["sleep"]);
  assert.equal(order[0], "stop_polling");
  assert.equal(order.at(-2), "odr_sweep");
  assert.equal(order.at(-1), "power:sleep");
  assert.equal(events.some((e) => e.phase === "drained"), true);
});

test("graceful shutoff enforces bounded graceMs timeout, force-stops stalled worker, runs odr sweep, and writes receipt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-macos-shutoff-"));
  try {
    const activeDir = join(dir, "active-runs");
    mkdirSync(activeDir, { recursive: true });
    writeFileSync(join(activeDir, "hung-run.json"), JSON.stringify({ runId: "run_hung" }), "utf8");
    const receiptFile = join(dir, "shutoff-receipt.json");

    let currentMs = 10_000;
    let forced = 0;
    let swept = 0;
    let powerCalled = 0;

    const { receipt } = await runGracefulShutoff({
      action: "shutdown",
      graceMs: 250,
      pollIntervalMs: 100,
      dryRun: false,
      stateDir: dir,
      receiptFile,
      forceStop: async () => {
        forced += 1;
      },
      sweepFn: async () => {
        swept += 1;
        return { closureStatus: "verified", swept: 1, unverified: 0 };
      },
      executePowerCommand: async (action) => {
        assert.equal(action, "shutdown");
        powerCalled += 1;
      },
      sleepFn: async (ms) => {
        currentMs += ms;
      },
      nowMs: () => currentMs,
    });

    assert.equal(forced, 1);
    assert.equal(swept, 1);
    assert.equal(powerCalled, 1);
    assert.equal(receipt.timedOut, true);
    assert.equal(receipt.odrSweepStatus, "verified");
    assert.equal(receipt.action, "shutdown");
    assert.equal(readFileSync(join(dir, "drain.requested"), "utf8").length > 0, true);
    const saved = JSON.parse(readFileSync(receiptFile, "utf8"));
    assert.equal(saved.receipt.timedOut, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dry-run mode completes full drain + odr sweep without invoking pmset/shutdown", async () => {
  let powerCalled = 0;
  const { receipt } = await runGracefulShutoff({
    action: "sleep",
    graceMs: 1000,
    dryRun: true,
    stopPolling: async () => {},
    listInFlightRuns: async () => [],
    sweepFn: async () => ({ closureStatus: "verified", swept: 0, unverified: 0 }),
    executePowerCommand: async () => {
      powerCalled += 1;
    },
  });
  assert.equal(powerCalled, 0);
  assert.equal(receipt.executed, false);
  assert.equal(receipt.odrSweepStatus, "verified");
});
