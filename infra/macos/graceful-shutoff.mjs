// SPDX-License-Identifier: AGPL-3.0-only
// Graceful 24-hour drain & auto-shutoff controller for the QA.army Mac mini (`desktop-macos-arm64`) runner.
// Sequence:
//   1. Stop polling Temporal task queues cleanly (`stopPolling`).
//   2. Wait up to bounded `graceMs` for active e2e / Midscene / Hermes Runs to finish emitting receipts.
//   3. Run `odr sweep` to guarantee zero leaked browser/device/simulator sessions.
//   4. Trigger macOS `pmset sleepnow` (default) or `shutdown -h now` (skipped in `--dry-run`).

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { validateContract } from "@qa-army/contracts";
import { sweepOdrMacosSessions } from "@qa-army/runner/macos";

const execFileAsync = promisify(execFile);

export const DEFAULT_GRACE_MS = 300_000;
export const DEFAULT_POLL_INTERVAL_MS = 1_000;

async function defaultListInFlightRuns(stateDir) {
  if (!stateDir || !existsSync(stateDir)) return [];
  const activeDir = join(stateDir, "active-runs");
  if (!existsSync(activeDir)) return [];
  const entries = await readdir(activeDir);
  return entries.filter((name) => name.endsWith(".json"));
}

async function defaultStopPolling({ stateDir, runnerPidFile, execFileFn, runnerLabel }) {
  if (stateDir) {
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, "drain.requested"), `${new Date().toISOString()}\n`, "utf8");
  }
  if (runnerPidFile && existsSync(runnerPidFile)) {
    const rawPid = (await readFile(runnerPidFile, "utf8")).trim();
    const pid = Number.parseInt(rawPid, 10);
    if (Number.isInteger(pid) && pid > 1) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Worker already exited.
      }
    }
  }
  if (runnerLabel && process.platform === "darwin") {
    try {
      await execFileFn("launchctl", ["kill", "SIGTERM", runnerLabel], { timeout: 5000 });
    } catch {
      // Domain/service may not be loaded in test/uninstalled hosts.
    }
  }
}

export async function runGracefulShutoff({
  action = "sleep",
  graceMs = DEFAULT_GRACE_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  dryRun = false,
  stateDir,
  runnerPidFile,
  runnerLabel = "system/com.qa-army.macos-runner",
  receiptFile,
  execFileFn = execFileAsync,
  stopPolling = async () => defaultStopPolling({ stateDir, runnerPidFile, execFileFn, runnerLabel }),
  listInFlightRuns = async () => defaultListInFlightRuns(stateDir),
  forceStop = async () => {
    if (runnerLabel && process.platform === "darwin") {
      try {
        await execFileFn("launchctl", ["kill", "SIGKILL", runnerLabel], { timeout: 5000 });
      } catch {
        // Ignore if not running.
      }
    }
  },
  sweepFn = () => sweepOdrMacosSessions(),
  executePowerCommand = async (chosenAction) => {
    if (chosenAction === "shutdown") {
      await execFileFn("shutdown", ["-h", "now"], { timeout: 10_000 });
    } else {
      await execFileFn("pmset", ["sleepnow"], { timeout: 10_000 });
    }
  },
  sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowMs = () => Date.now(),
} = {}) {
  if (!["sleep", "shutdown"].includes(action)) {
    throw new Error(`Unsupported shutoff action "${action}". Expected "sleep" or "shutdown".`);
  }
  if (!Number.isFinite(graceMs) || graceMs < 0) {
    throw new Error(`Invalid graceMs: ${graceMs}`);
  }
  const startedAt = new Date().toISOString();
  const events = [];

  await stopPolling();
  events.push({ phase: "stop_polling", at: new Date().toISOString() });

  const initialActive = await listInFlightRuns();
  let peakInFlight = initialActive.length;
  const deadlineMs = nowMs() + graceMs;
  let remaining = initialActive;

  while (remaining.length > 0 && nowMs() < deadlineMs) {
    const waitMs = Math.min(pollIntervalMs, Math.max(1, deadlineMs - nowMs()));
    await sleepFn(waitMs);
    remaining = await listInFlightRuns();
    peakInFlight = Math.max(peakInFlight, remaining.length);
  }

  const timedOut = remaining.length > 0;
  if (timedOut) {
    await forceStop();
    events.push({ phase: "grace_timeout_force_stop", at: new Date().toISOString(), remaining: remaining.length });
  } else {
    events.push({ phase: "drained", at: new Date().toISOString(), drainedInFlightRuns: peakInFlight });
  }

  if (runnerLabel && process.platform === "darwin" && !dryRun) {
    try {
      await execFileFn("launchctl", ["bootout", runnerLabel], { timeout: 5000 });
    } catch {
      // Domain/service may already be unloaded or absent in test environments.
    }
  }

  const sweepResult = await sweepFn();
  const odrSweepStatus = sweepResult?.closureStatus === "verified" ? "verified" : "failed";
  events.push({ phase: "odr_sweep", at: new Date().toISOString(), odrSweepStatus, swept: sweepResult?.swept ?? 0 });

  let executed = false;
  if (!dryRun) {
    await executePowerCommand(action);
    executed = true;
  }
  events.push({ phase: "power_action", at: new Date().toISOString(), action, executed, dryRun });

  const receipt = validateContract("MacosShutoffReceipt", {
    schemaVersion: "macos-shutoff-receipt.v1",
    pollingStopped: true,
    drainedInFlightRuns: Math.max(0, peakInFlight - remaining.length),
    timedOut,
    odrSweepStatus,
    action,
    executed,
    startedAt,
    completedAt: new Date().toISOString(),
  });

  if (receiptFile) {
    await mkdir(join(receiptFile, ".."), { recursive: true });
    await writeFile(receiptFile, JSON.stringify({ receipt, events }, null, 2) + "\n", "utf8");
  }

  return { receipt, events };
}

async function main() {
  const { values } = parseArgs({
    options: {
      action: { type: "string", default: process.env.QA_ARMY_SHUTOFF_ACTION || "sleep" },
      "grace-ms": { type: "string", default: process.env.QA_ARMY_SHUTOFF_GRACE_MS || String(DEFAULT_GRACE_MS) },
      "poll-ms": { type: "string", default: String(DEFAULT_POLL_INTERVAL_MS) },
      "state-dir": { type: "string", default: process.env.QA_ARMY_MACOS_STATE_DIR || "" },
      "pid-file": { type: "string", default: process.env.QA_ARMY_MACOS_PID_FILE || "" },
      "receipt-file": { type: "string", default: "" },
      "dry-run": { type: "boolean", default: false },
    },
    strict: true,
  });

  const outcome = await runGracefulShutoff({
    action: values.action,
    graceMs: Number.parseInt(values["grace-ms"], 10),
    pollIntervalMs: Number.parseInt(values["poll-ms"], 10),
    dryRun: values["dry-run"],
    stateDir: values["state-dir"] || undefined,
    runnerPidFile: values["pid-file"] || undefined,
    receiptFile: values["receipt-file"] || undefined,
  });
  process.stdout.write(JSON.stringify(outcome, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
