// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAgentDevice } from "agent-device";
import { withDeviceSession, withNativeDeviceEngine } from "@qa-army/runner/devices";

const [id, name, mode] = process.argv.slice(2);
assert.ok(id && name && process.env.ODR_HOME, "Supply the owned simulator UDID, exact name and isolated ODR_HOME.");
assert.ok(mode === undefined || mode === "--engine", "Use --engine to verify the e2e native engine on the same ODR lease.");
const stateDir = await mkdtemp(join(tmpdir(), "qa-army-device-verification-"));

async function assertIsolatedAndStopped() {
  const host = await startAgentDevice({ stateDir });
  try {
    const inventory = await host.client.devices.list({ platform: "ios" });
    assert.equal(inventory.length, 1, "The driver must see only the disposable test simulator.");
    const [device] = inventory;
    assert.equal(device.kind, "simulator");
    assert.equal(device.id, id);
    assert.equal(device.name, name);
    assert.equal(device.booted, false);
  } finally { await host.close(); }
}

try {
  await assertIsolatedAndStopped();
  const selection = { platform: "ios", model: name, minutes: 3, home: process.env.ODR_HOME };
  const app = "com.apple.Preferences";
  const { result, receipt } = mode === "--engine"
    ? await withNativeDeviceEngine({ ...selection, app, artifactsDir: join(stateDir, "evidence") }, async session => {
      await session.app.open();
      await session.screen.getByText("General", { exact: true }).first().waitFor({ state: "visible" });
      return { observed: "General", ...describePng(await readFile(await session.app.screenshot())) };
    })
    : await withDeviceSession({ ...selection, provider: "local", launch: app }, async session => {
      assert.equal(session.device.device_id, id);
      return describePng((await session.screenshot()).png);
    });
  assert.equal(receipt.route.provider, "local");
  assert.equal(receipt.device.device_id, id);
  assert.equal(receipt.request.model, name);
  assert.equal(receipt.request.spend.mode, "free-only");
  assert.ok(Number.isFinite(receipt.timings_ms.launch), "The SDK must record the requested app launch.");
  assert.equal(receipt.route.usd_reserved, 0);
  assert.equal(receipt.outcome, "ok");
  assert.equal(receipt.closure.status, "verified");
  await assertIsolatedAndStopped();
  console.log(JSON.stringify({ result, receipt }, null, 2));
} finally { await rm(stateDir, { recursive: true, force: true }); }

function describePng(bytes) {
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  assert.ok(width > 0 && height > 0);
  return { width, height, sha256: createHash("sha256").update(bytes).digest("hex") };
}
