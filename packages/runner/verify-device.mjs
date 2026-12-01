// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAgentDevice } from "agent-device";
import { withDeviceSession } from "@qa-army/runner/devices";

const [id, name] = process.argv.slice(2);
assert.ok(id && name && process.env.ODR_HOME, "Supply the owned simulator UDID, exact name and isolated ODR_HOME.");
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
  const { result, receipt } = await withDeviceSession({
    platform: "ios", provider: "local", model: name, minutes: 3,
    home: process.env.ODR_HOME, launch: "com.apple.Preferences"
  }, async session => {
    assert.equal(session.device.device_id, id);
    const frame = await session.screenshot();
    assert.equal(frame.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.ok(frame.width > 0 && frame.height > 0);
    return { width: frame.width, height: frame.height, sha256: createHash("sha256").update(frame.png).digest("hex") };
  });
  assert.equal(receipt.route.provider, "local");
  assert.equal(receipt.request.model, name);
  assert.equal(receipt.request.spend.mode, "free-only");
  assert.ok(Number.isFinite(receipt.timings_ms.launch), "The SDK must record the requested app launch.");
  assert.equal(receipt.route.usd_reserved, 0);
  assert.equal(receipt.outcome, "ok");
  assert.equal(receipt.closure.status, "verified");
  await assertIsolatedAndStopped();
  console.log(JSON.stringify({ result, receipt }, null, 2));
} finally { await rm(stateDir, { recursive: true, force: true }); }
