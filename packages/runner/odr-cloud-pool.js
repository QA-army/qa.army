// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  browserbaseCloud,
  hyperbrowserCloud,
  kernelCloud,
  odrMultiCloudBrowserProvider,
  steelCloud,
} from "opendevicerouter";
import { failureReason } from "./failure-reason.js";

const SUPPORTED_CLOUD_PROVIDERS = new Set(["hyperbrowser", "kernel", "browserbase", "steel"]);

function safePoolDirName(id, index) {
  const cleaned = String(id || `pool-${index}`).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
  return `${index}-${cleaned || "pool"}`;
}

function buildCloudAdapter(entry) {
  const providerId = typeof entry?.providerId === "string" ? entry.providerId.trim().toLowerCase() : "";
  if (!SUPPORTED_CLOUD_PROVIDERS.has(providerId)) {
    throw new Error(`Unsupported ODR cloud browser provider: ${providerId || "unknown"}`);
  }
  const credentials = entry?.credentials;
  const apiKey = typeof credentials?.apiKey === "string" ? credentials.apiKey.trim() : "";
  if (!apiKey) {
    throw new Error(`Missing API key for ODR cloud browser provider: ${providerId}`);
  }
  const fetchImpl = typeof entry?.fetch === "function" ? entry.fetch : undefined;
  const baseUrl = typeof entry?.baseUrl === "string" ? entry.baseUrl : undefined;

  if (providerId === "hyperbrowser") {
    return hyperbrowserCloud(apiKey, {
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
      ...(baseUrl ? { baseUrl } : {}),
    });
  }
  if (providerId === "kernel") {
    return kernelCloud(apiKey, {
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
      ...(baseUrl ? { baseUrl } : {}),
    });
  }
  if (providerId === "browserbase") {
    const projectId = typeof credentials?.projectId === "string" && credentials.projectId.trim()
      ? credentials.projectId.trim()
      : undefined;
    return browserbaseCloud(apiKey, {
      ...(projectId ? { projectId } : {}),
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
      ...(baseUrl ? { baseUrl } : {}),
    });
  }
  return steelCloud(apiKey, {
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  });
}

/**
 * Builds an e2e-compatible multi-cloud BrowserProvider backed by ODR's PoolRouter.
 * Credentials remain strictly in-process and are never persisted to the ODR ledger under scratchPath.
 */
export async function createOdrCloudBrowserProvider({
  providerPools,
  scratchPath,
  tenant,
  runId,
  attemptId,
  minutes = 5,
  spend = { mode: "free-only" },
  signal,
  onLiveView,
  onReceipt,
  onLeaseClosed,
  capture,
}) {
  if (!Array.isArray(providerPools) || providerPools.length === 0) {
    throw new Error("At least one cloud browser pool is required.");
  }

  const odrRoot = join(scratchPath, "odr");
  await mkdir(odrRoot, { recursive: true, mode: 0o700 });
  const nowIso = new Date().toISOString();

  const pools = [];
  for (const [idx, entry] of providerPools.entries()) {
    const cloud = buildCloudAdapter(entry);
    const poolId = typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : `${cloud.provider}#${idx}`;
    const poolHome = join(odrRoot, safePoolDirName(poolId, idx));
    await mkdir(poolHome, { recursive: true, mode: 0o700 });

    const connection = {
      connected_at: nowIso,
      ...(entry.plan ? { plan: entry.plan } : cloud.provider === "hyperbrowser" ? { plan: "startup" } : {}),
      ...(typeof entry.maxUsdMonth === "number"
        ? { max_usd_month: entry.maxUsdMonth }
        : entry.spend?.mode === "budget"
          ? { max_usd_month: Math.max(1, entry.spend.max_usd) }
          : spend?.mode === "budget"
            ? { max_usd_month: Math.max(1, spend.max_usd) }
            : {}),
    };

    // Ledger stores only non-secret connection metadata; credentials stay in memory.
    await writeFile(
      join(poolHome, "state.json"),
      `${JSON.stringify({
        version: 2,
        connections: { [cloud.provider]: connection },
        usage: [],
        reservations: [],
        reconciliations: [],
      }, null, 2)}\n`,
      { mode: 0o600 },
    );

    pools.push({
      id: poolId,
      cloud,
      home: poolHome,
      maxConcurrent: Number.isSafeInteger(entry.maxConcurrent) && entry.maxConcurrent >= 1 ? entry.maxConcurrent : 5,
      priority: Number.isSafeInteger(entry.priority) ? entry.priority : idx + 1,
      ...(entry.spend ? { spend: entry.spend } : {}),
    });
  }

  const inner = odrMultiCloudBrowserProvider({
    pools,
    home: odrRoot,
    tenant: tenant || "default",
    minutes,
    spend,
    scope: "worker",
    ...(capture ? { capture } : {}),
    ...(onLiveView ? { onLiveView } : {}),
    onReceipt: (receipt) => {
      onLeaseClosed?.(receipt);
      onReceipt?.(receipt);
    },
  });

  let activeLease;
  let released = false;

  const provider = {
    name: inner.name,
    scope: "worker",
    async acquire(request) {
      request.signal.throwIfAborted();
      if (activeLease) throw new Error("Attempt already requested a cloud browser lease.");
      try {
        const lease = await inner.acquire(request);
        activeLease = { lease, targetName: request.targetName };
        return lease;
      } catch (error) {
        console.error(JSON.stringify({
          event: "odr_cloud_lease_error",
          runId,
          attemptId,
          reason: failureReason(error),
        }));
        throw error;
      }
    },
    async release(lease, context) {
      if (!activeLease || activeLease.lease.id !== lease.id) {
        throw new Error("Cloud browser reservation differs.");
      }
      released = true;
      await inner.release(lease, context);
    },
  };

  async function finish() {
    let forcedRelease = false;
    if (activeLease && !released) {
      forcedRelease = true;
      released = true;
      await inner.release(activeLease.lease, {
        runId,
        targetName: activeLease.targetName,
        signal: signal ?? new AbortController().signal,
        log: () => {},
      });
    }
    await inner.sweep({
      runId,
      targetName: "web",
      signal: signal ?? new AbortController().signal,
      log: () => {},
    });
    if (forcedRelease) {
      throw new Error("Cloud browser required closure outside its engine.");
    }
  }

  return { provider, finish, stats: () => inner.stats() };
}
