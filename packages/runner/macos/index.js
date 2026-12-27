// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// macOS Apple Silicon (`desktop-macos-arm64`) & custom desktop runner primitives.
// Composes `e2e`, `Midscene`, `Hermes`, and `odr sweep` cleanly without holding vendor secrets.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { validateContract } from "@qa-army/contracts";
import { sweep as odrSweep } from "@qa-army/opendevicerouter";
import { RunnerError } from "../registry.js";

const execFileAsync = promisify(execFile);

export const MACOS_DESKTOP_PROFILE_ID = "desktop-macos-arm64";
export const LINUX_DESKTOP_PROFILE_ID = "desktop-linux-1440x900";
export const SUPPORTED_DESKTOP_PROFILES = Object.freeze([
  LINUX_DESKTOP_PROFILE_ID,
  MACOS_DESKTOP_PROFILE_ID,
]);
export const SUPPORTED_DESKTOP_BUILD_FORMATS = Object.freeze([
  ".dmg",
  ".app.zip",
  ".pkg",
  ".html",
  ".zip",
]);

const BUNDLE_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}$/;

/**
 * Validates desktop build extensions (`.dmg`, `.app.zip`, `.pkg`, `.html`, `.zip`),
 * rejecting path traversal or control characters.
 */
export function validateDesktopBuildFilename(filename) {
  const clean = String(filename ?? "").trim();
  if (!clean || clean.includes("/") || clean.includes("\\") || clean.includes("..")) {
    throw new RunnerError("Desktop build filename must be a clean basename without path separators.");
  }
  const lower = clean.toLowerCase();
  const format = SUPPORTED_DESKTOP_BUILD_FORMATS.find((ext) => lower.endsWith(ext));
  if (!format) {
    throw new RunnerError(`Unsupported desktop build format for "${clean}". Expected .dmg, .app.zip, .pkg, .html, or .zip.`);
  }
  return { filename: clean, format };
}

/**
 * Resolves `desktop-macos-arm64`, `desktop-linux-1440x900`, or custom desktop target metadata.
 */
export function resolveDesktopTarget(input = {}) {
  const profileId = input.profileId ?? MACOS_DESKTOP_PROFILE_ID;
  if (!SUPPORTED_DESKTOP_PROFILES.includes(profileId)) {
    throw new RunnerError(`Unsupported desktop profileId: ${String(profileId)}`);
  }
  const isMac = profileId === MACOS_DESKTOP_PROFILE_ID;
  const os = input.os ?? (isMac ? "macos" : "linux");
  const arch = input.arch ?? (isMac ? "arm64" : "x64");
  const osVersion = input.osVersion ?? (isMac ? "15" : "24.04");
  const resolution = input.resolution ?? { width: 1440, height: 900 };
  const displayScale = input.displayScale ?? (isMac ? 2 : 1);
  if (input.bundleId !== undefined && !BUNDLE_ID_RE.test(String(input.bundleId))) {
    throw new RunnerError("Invalid desktop bundleId.");
  }
  let buildFormat = input.buildFormat;
  if (input.buildFilename && !buildFormat) {
    buildFormat = validateDesktopBuildFilename(input.buildFilename).format;
  }
  const resolved = {
    profileId,
    os,
    arch,
    osVersion,
    ...(input.bundleId ? { bundleId: input.bundleId } : {}),
    ...(buildFormat ? { buildFormat } : {}),
    ...(input.buildSource ? { buildSource: input.buildSource } : {}),
    displayScale,
    resolution,
  };
  return validateContract("CustomDesktopTarget", resolved);
}

/**
 * Probes local macOS host capabilities (`darwin`/`arm64`, `sw_vers`, `hermes`, `odr`).
 */
export async function detectMacosHost({
  execFileFn = execFileAsync,
  platform = process.platform,
  arch = process.arch,
  hermesBin = process.env.HERMES_BIN || "hermes",
  odrBin = process.env.ODR_BIN || "npx",
} = {}) {
  const startedAt = performance.now();
  let macosVersion = null;
  if (platform === "darwin") {
    try {
      const { stdout } = await execFileFn("sw_vers", ["-productVersion"], { timeout: 5000 });
      macosVersion = String(stdout ?? "").trim() || null;
    } catch {
      macosVersion = null;
    }
  }
  let hermesVersion = null;
  try {
    const { stdout } = await execFileFn(hermesBin, ["--version"], { timeout: 5000 });
    hermesVersion = String(stdout ?? "").trim().split("\n")[0] || null;
  } catch {
    hermesVersion = null;
  }
  let odrAvailable = false;
  try {
    const args = odrBin === "npx" ? ["odr", "--help"] : ["--help"];
    await execFileFn(odrBin, args, { timeout: 5000 });
    odrAvailable = true;
  } catch {
    odrAvailable = false;
  }
  return {
    platform,
    arch,
    appleSilicon: platform === "darwin" && arch === "arm64",
    macosVersion,
    hermesAvailable: hermesVersion !== null,
    hermesVersion,
    odrAvailable,
    probeDurationMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}

/**
 * Invokes `odr sweep` cleanly to verify no leaked browser/device/simulator sessions remain.
 */
export async function sweepOdrMacosSessions({
  runId: _runId,
  execFileFn,
  odrBin,
  home,
} = {}) {
  try {
    if (!execFileFn && !odrBin) {
      const results = await odrSweep(home ? { home } : {});
      const list = Array.isArray(results) ? results : [];
      const swept = list.filter((item) => item?.closure?.status === "verified").length;
      const unverified = list.filter((item) => item?.closure?.status && item.closure.status !== "verified").length;
      return {
        closureStatus: unverified === 0 ? "verified" : "failed",
        swept,
        unverified,
      };
    }

    const runner = execFileFn ?? execFileAsync;
    const bin = odrBin || process.env.ODR_BIN || "npx";
    const env = { ...process.env };
    if (home) env.ODR_HOME = home;
    const args = bin === "npx" ? ["odr", "sweep"] : ["sweep"];
    const { stdout } = await runner(bin, args, { env, timeout: 15_000 });
    const raw = String(stdout ?? "").trim();
    if (raw.startsWith("{")) {
      const parsed = JSON.parse(raw);
      return {
        closureStatus: Number(parsed?.unverified ?? 0) > 0 ? "failed" : "verified",
        swept: Number(parsed?.swept ?? parsed?.released ?? 0) || 0,
        unverified: Number(parsed?.unverified ?? 0) || 0,
      };
    }
    return { closureStatus: "verified", swept: 0, unverified: 0 };
  } catch (error) {
    return {
      closureStatus: "failed",
      swept: 0,
      unverified: 1,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Coordinates one macOS / custom desktop Run across `e2e`, `Midscene`, and `Hermes`
 * with guaranteed `finally` `odr sweep` cleanup and receipt verification.
 */
export async function runMacosDesktopRun({
  runId,
  target = {},
  runner = "hermes",
  steps = [],
  signal,
  e2eExecutor,
  midsceneExecutor,
  hermesExecutor,
  sweepFn = sweepOdrMacosSessions,
}) {
  if (!runId || typeof runId !== "string") {
    throw new RunnerError("runId is required for macOS desktop execution.");
  }
  const resolvedTarget = resolveDesktopTarget(target);
  if (!["e2e", "midscene", "hermes"].includes(runner)) {
    throw new RunnerError(`Unsupported macOS desktop runner: ${String(runner)}`);
  }
  const startedAt = performance.now();
  let verdict = "ERROR";
  let stepResults = [];
  let executionError = null;
  let telemetry = {};
  let sweepResult = { closureStatus: "failed", swept: 0, unverified: 1 };

  const readExecutorVerdict = (res) => {
    const raw = typeof res?.verdict === "string" ? res.verdict.trim() : "";
    if (!raw) {
      executionError = new RunnerError("macOS desktop executor returned no verdict.");
      return "ERROR";
    }
    return raw;
  };

  try {
    signal?.throwIfAborted();
    if (runner === "e2e") {
      if (typeof e2eExecutor !== "function") {
        throw new RunnerError("e2eExecutor is required for macOS e2e runs.");
      }
      const res = await e2eExecutor({ runId, target: resolvedTarget, steps, signal });
      verdict = readExecutorVerdict(res);
      stepResults = Array.isArray(res?.stepResults) ? res.stepResults : [];
      telemetry = res?.telemetry ?? {};
    } else if (runner === "midscene") {
      if (typeof midsceneExecutor !== "function") {
        throw new RunnerError("midsceneExecutor is required for macOS Midscene runs.");
      }
      const res = await midsceneExecutor({ runId, target: resolvedTarget, steps, signal });
      verdict = readExecutorVerdict(res);
      stepResults = Array.isArray(res?.stepResults) ? res.stepResults : [];
      telemetry = res?.telemetry ?? {};
    } else {
      if (typeof hermesExecutor !== "function") {
        throw new RunnerError("hermesExecutor is required for macOS Hermes runs.");
      }
      const res = await hermesExecutor({ runId, target: resolvedTarget, steps, signal });
      verdict = readExecutorVerdict(res);
      stepResults = Array.isArray(res?.stepResults) ? res.stepResults : [];
      telemetry = res?.telemetry ?? {};
    }
  } catch (error) {
    executionError = error;
    verdict = signal?.aborted ? "CANCELLED" : "ERROR";
  } finally {
    sweepResult = await sweepFn({ runId });
  }

  return {
    runId,
    target: resolvedTarget,
    runner,
    verdict,
    stepResults,
    closureStatus: sweepResult.closureStatus,
    sweptSessions: sweepResult.swept,
    durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
    telemetry,
    ...(executionError ? { error: executionError instanceof Error ? executionError.message : String(executionError) } : {}),
  };
}
