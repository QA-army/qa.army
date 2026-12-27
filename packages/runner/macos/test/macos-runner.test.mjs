import test from "node:test";
import assert from "node:assert/strict";
import { getAdapter, getAdapterTaskQueue, getConfiguredAdapters } from "../../registry.js";
import {
  MACOS_DESKTOP_PROFILE_ID,
  detectMacosHost,
  resolveDesktopTarget,
  runMacosDesktopRun,
  sweepOdrMacosSessions,
  validateDesktopBuildFilename,
} from "../index.js";

test("registry supports desktop targets and hermes adapter while preserving default adapters", () => {
  assert.deepEqual(getConfiguredAdapters({}).map((a) => a.name), ["e2e"]);
  const configured = getConfiguredAdapters({ QA_ARMY_MACOS_HERMES_ENABLED: "1" });
  assert.ok(configured.some((a) => a.name === "hermes" && a.target === "desktop"));
  assert.ok(configured.some((a) => a.name === "e2e" && a.target === "desktop"));
  assert.equal(getAdapter("hermes", "desktop").version, "0.21.1");
  assert.equal(getAdapterTaskQueue("hermes", "desktop"), "tq-hermes-desktop");
  assert.equal(getAdapterTaskQueue("e2e", "desktop"), "tq-e2e-desktop");
  assert.equal(getAdapterTaskQueue("midscene", "desktop"), "tq-midscene-desktop");
});

test("resolveDesktopTarget and validateDesktopBuildFilename handle macOS .dmg/.pkg/.app.zip and Linux desktop", () => {
  const mac = resolveDesktopTarget({
    profileId: MACOS_DESKTOP_PROFILE_ID,
    bundleId: "army.qa.desktop",
    buildFilename: "QAStudio.dmg",
    buildSource: "apple_testflight",
  });
  assert.equal(mac.os, "macos");
  assert.equal(mac.arch, "arm64");
  assert.equal(mac.buildFormat, ".dmg");
  assert.equal(mac.buildSource, "apple_testflight");

  assert.equal(validateDesktopBuildFilename("QAStudio.pkg").format, ".pkg");
  assert.equal(validateDesktopBuildFilename("QAStudio.app.zip").format, ".app.zip");
  assert.throws(() => validateDesktopBuildFilename("../evil.dmg"));
  assert.throws(() => validateDesktopBuildFilename("bad.exe"));
});

test("runMacosDesktopRun executes e2e/Midscene/Hermes and always runs odr sweep in finally", async () => {
  let swept = 0;
  const okRun = await runMacosDesktopRun({
    runId: "run_macos_ok",
    target: { profileId: MACOS_DESKTOP_PROFILE_ID, bundleId: "army.qa.desktop" },
    runner: "hermes",
    hermesExecutor: async () => ({
      verdict: "PASSED",
      stepResults: [{ status: "passed" }],
      telemetry: { hermesCalls: 1 },
    }),
    sweepFn: async () => {
      swept += 1;
      return { closureStatus: "verified", swept: 1, unverified: 0 };
    },
  });
  assert.equal(okRun.verdict, "PASSED");
  assert.equal(okRun.closureStatus, "verified");
  assert.equal(swept, 1);

  const errRun = await runMacosDesktopRun({
    runId: "run_macos_err",
    runner: "midscene",
    midsceneExecutor: async () => {
      throw new Error("window crashed");
    },
    sweepFn: async () => {
      swept += 1;
      return { closureStatus: "verified", swept: 1, unverified: 0 };
    },
  });
  assert.equal(errRun.verdict, "ERROR");
  assert.equal(errRun.closureStatus, "verified");
  assert.equal(swept, 2);

  for (const runner of ["e2e", "midscene", "hermes"]) {
    const missingVerdict = await runMacosDesktopRun({
      runId: `run_macos_missing_${runner}`,
      runner,
      [`${runner}Executor`]: async () => ({}),
      sweepFn: async () => {
        swept += 1;
        return { closureStatus: "verified", swept: 0, unverified: 0 };
      },
    });
    assert.equal(missingVerdict.verdict, "ERROR");
    assert.match(missingVerdict.error, /no verdict/i);
  }
  assert.equal(swept, 5);
});

test("detectMacosHost and sweepOdrMacosSessions parse real command outputs cleanly", async () => {
  const host = await detectMacosHost({
    platform: "darwin",
    arch: "arm64",
    execFileFn: async (bin) => {
      if (bin === "sw_vers") return { stdout: "15.4\n", stderr: "" };
      if (bin === "hermes") return { stdout: "Hermes Agent v0.21.1\n", stderr: "" };
      return { stdout: "odr help", stderr: "" };
    },
  });
  assert.equal(host.appleSilicon, true);
  assert.equal(host.macosVersion, "15.4");
  assert.equal(host.hermesAvailable, true);
  assert.equal(host.odrAvailable, true);

  const sweep = await sweepOdrMacosSessions({
    runId: "run_1",
    execFileFn: async () => ({ stdout: JSON.stringify({ swept: 2, unverified: 0 }), stderr: "" }),
  });
  assert.deepEqual(sweep, { closureStatus: "verified", swept: 2, unverified: 0 });
});
