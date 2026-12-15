// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { randomUUID } from "node:crypto";
import { launch as launchEngine } from "@e2e-dev/core";
import { allocate, loadRegistry, OdrSession, withSession } from "@qa-army/opendevicerouter";

export function deviceProviders() {
  const { providers, issues } = loadRegistry();
  if (issues.some(issue => issue.level === "error")) throw new Error("Invalid device registry.");
  return providers;
}

// Session acquisition and closure only. A device receipt carries no Test verdict.
export async function withDeviceSession({ platform, minutes, home, runId, tenant, signal, build, provider, model, launch }, use) {
  if (!["android", "ios"].includes(platform) || !Number.isInteger(minutes) || minutes < 1) {
    throw new TypeError("A native platform and a positive whole-minute budget are required.");
  }
  if (typeof use !== "function") throw new TypeError("A session consumer is required.");
  if (model !== undefined && (typeof model !== "string" || !model.trim())) throw new TypeError("Device selector must be a nonempty name.");
  if (launch !== undefined && typeof launch !== "boolean" && !(typeof launch === "string" && launch.trim())) {
    throw new TypeError("Launch must be an app identifier or a boolean.");
  }
  const request = { platform, minutes, provider, model, spend: { mode: "free-only" } };
  const result = await withSession(request, use, { home, runId, tenant, signal, build, launch });
  if (result.receipt.closure.status !== "verified") {
    throw Object.assign(new Error("Device closure unverified."), { receipt: result.receipt });
  }
  return result;
}

// The programmatic engine host stays in this worker. ODR owns the single device and its final receipt.
export async function withNativeDeviceEngine({ platform, model, minutes, home, runId, tenant, signal, app, artifactsDir }, use) {
  if (!["ios", "android"].includes(platform) || typeof model !== "string" || !model.trim() ||
      !Number.isInteger(minutes) || minutes < 1 || typeof app !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}$/.test(app) || typeof use !== "function") {
    throw new TypeError("Supply an exact local device, an installed app identifier, a positive whole-minute budget and a session consumer.");
  }
  signal?.throwIfAborted();
  if (typeof OdrSession.prototype.localAgentDeviceBinding !== "function") {
    throw nativeError("native_binding_unavailable", "The installed OpenDeviceRouter cannot attach the native engine to an owned local session.");
  }
  const { mobile } = await import("@e2e-dev/mobile/engine").catch(() => {
    throw nativeError("native_engine_unavailable", "Install the supported @e2e-dev/mobile engine to run a native observation.");
  });

  const session = `qa-army-native-${randomUUID()}`;
  let odr, granted, receipt, host, result, failure, acquisition, acquisitionFailure, closeFailure;
  let providerReleased = false;
  let outcome = "failed";
  const release = async () => {
    if (odr && !receipt) {
      const detail = failure && nativeError(failure.code, failure.message);
      receipt = await odr.release(signal?.aborted ? "cancelled" : outcome, detail);
    }
  };
  const provider = {
    name: "opendevicerouter-local",
    async acquire(request) {
      if (request.signal.aborted || signal?.aborted || acquisition || request.platform !== platform || request.slot !== 0 ||
          request.slots !== 1 || request.app !== app || request.appPath !== undefined) {
        throw nativeError("native_binding_mismatch", "The engine request does not match the owned local session.");
      }
      try {
        acquisition = allocate({ platform, model, minutes, provider: "local", spend: { mode: "free-only" } }, {
          home, runId, tenant, signal: request.signal, launch: app, localAgentDeviceSession: `${session}-0`,
        });
        odr = await acquisition;
      } catch (error) {
        receipt = error?.receipt;
        acquisitionFailure = nativeError("native_allocation_failed", "The specified local device could not be allocated.");
        throw acquisitionFailure;
      }
      const binding = odr.localAgentDeviceBinding();
      if (!binding || binding.deviceId !== odr.device.device_id || odr.device.platform !== platform || binding.session !== `${session}-0`) {
        throw nativeError("native_binding_unavailable", "The owned device and its local session could not be confirmed.");
      }
      granted = { id: odr.id, deviceId: binding.deviceId, client: binding.client };
      return granted;
    },
    async release(lease) {
      if (lease !== granted || providerReleased) throw nativeError("native_binding_mismatch", "The engine released an unknown device binding.");
      await release();
      if (receipt?.closure.status !== "verified") throw nativeError("native_close_failed", "Device closure unverified.");
      providerReleased = true;
    },
  };
  try {
    host = await launchEngine(mobile({ platform, session, device: provider }), {
      app: { bundleId: app }, artifactsDir, signal, handleSignals: false,
    });
    const guest = await host.newSession({ signal });
    try {
      result = await use(guest);
      outcome = "ok";
    } catch (error) {
      failure = nativeError("native_callback_failed", "The native Test callback failed.", undefined, error);
    }
  } catch {
    failure = acquisitionFailure ?? nativeError("native_engine_failed", "The native engine could not open the specified app and device.");
  } finally {
    try { await host?.close(); }
    catch { closeFailure = true; }
    // A cancelled engine hook may stop waiting while the local boot is still returning its identity.
    await acquisition?.catch(() => undefined);
    try { await release(); }
    catch { closeFailure = true; }
  }
  if (closeFailure || (odr && receipt?.closure.status !== "verified") ||
      (receipt && !["verified", "not_started"].includes(receipt.closure.status))) {
    throw nativeError("native_close_failed", "Device closure unverified.", receipt, failure);
  }
  if (signal?.aborted || receipt?.outcome === "cancelled") throw nativeError("native_cancelled", "Native Test cancelled.", receipt);
  if (failure) throw nativeError(failure.code, failure.message, receipt, failure.cause);
  if (!providerReleased) throw nativeError("native_close_failed", "The engine did not release its device binding.", receipt);
  if (receipt?.outcome !== "ok") throw nativeError("native_engine_failed", "The owned device session did not finish successfully.", receipt);
  return { result, receipt };
}

function nativeError(code, message, receipt, cause) {
  return Object.assign(new Error(message, { cause }), { code, ...(receipt ? { receipt } : {}) });
}
