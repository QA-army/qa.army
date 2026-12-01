// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { loadRegistry, withSession } from "opendevicerouter";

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
