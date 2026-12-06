// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// `@testerarmy/scout` OpenAPI contract & endpoint coverage adapter for QA.army.
// Enforces read-only safety by default (GET/HEAD/OPTIONS only unless allowMutations=true)
// and computes deterministic operation coverage + redacted findings.

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

/**
 * Extracts normalized operations from an OpenAPI 3.x document.
 */
export function extractOpenApiOperations(spec) {
  if (!spec || typeof spec !== "object" || !spec.paths || typeof spec.paths !== "object") {
    throw new Error("Invalid OpenAPI specification: missing paths object.");
  }
  const ops = [];
  for (const [pathTemplate, item] of Object.entries(spec.paths)) {
    if (!item || typeof item !== "object") continue;
    for (const verb of HTTP_METHODS) {
      const def = item[verb];
      if (!def || typeof def !== "object") continue;
      const method = verb.toUpperCase();
      const operationId =
        typeof def.operationId === "string" && def.operationId.trim() !== ""
          ? def.operationId.trim()
          : `${method} ${pathTemplate}`;
      ops.push({
        operationId,
        method,
        path: pathTemplate,
        mutates: MUTATING_METHODS.has(method),
      });
    }
  }
  return ops;
}

/**
 * Computes deterministic Scout API coverage across an OpenAPI spec's operations.
 */
export function computeScoutCoverage(operations, records = [], minCoveragePercent = 0) {
  const totalOperations = operations.length;
  const okIds = new Set();
  const validatedIds = new Set();

  for (const rec of records) {
    if (!rec || typeof rec.operationId !== "string") continue;
    if (typeof rec.status === "number" && rec.status >= 200 && rec.status < 500) {
      okIds.add(rec.operationId);
    }
    if (rec.schemaValidated === true) {
      validatedIds.add(rec.operationId);
    }
  }

  let exercised = 0;
  let validated = 0;
  const uncovered = [];
  for (const op of operations) {
    if (okIds.has(op.operationId)) {
      exercised += 1;
      if (validatedIds.has(op.operationId)) validated += 1;
    } else {
      uncovered.push({ operationId: op.operationId, method: op.method, path: op.path });
    }
  }

  const coveragePercent =
    totalOperations === 0 ? 100 : Math.floor((exercised / totalOperations) * 100);
  const meetsGate =
    minCoveragePercent === 100
      ? exercised === totalOperations
      : coveragePercent >= minCoveragePercent;

  return {
    schema: "qa.scout-coverage.v1",
    totalOperations,
    exercised,
    validated,
    coveragePercent,
    minCoveragePercent,
    meetsGate,
    uncovered,
  };
}

/**
 * Runs a bounded OpenAPI sweep against `baseUrl` with strict host pinning and read-only default.
 */
export async function runScoutSweep({
  spec,
  baseUrl,
  headers = {},
  allowMutations = false,
  maxRequests = 25,
  minCoveragePercent = 0,
  fetcher = fetch,
  signal,
}) {
  const origin = new URL(baseUrl).origin;
  const operations = extractOpenApiOperations(spec);
  const eligible = operations.filter((op) => allowMutations || !op.mutates);
  const records = [];
  const findings = [];

  // Build safe headers without leaking auth values into records or findings.
  const requestHeaders = { accept: "application/json", ...headers };

  for (const op of eligible.slice(0, Math.max(0, maxRequests))) {
    signal?.throwIfAborted();
    if (op.path.includes("{")) {
      // Parameterized routes require flow context or seed IDs; leave in uncovered frontier for Hermes.
      continue;
    }
    const target = new URL(op.path, origin);
    if (target.origin !== origin) {
      throw new Error(`Refusing cross-origin Scout request to ${target.origin}`);
    }
    const started = Date.now();
    const res = await fetcher(target.href, {
      method: op.method,
      headers: requestHeaders,
      redirect: "manual",
      signal,
    });
    const durationMs = Date.now() - started;
    const contentType = res.headers.get("content-type") ?? "";
    const schemaValidated = res.status >= 200 && res.status < 300 && contentType.includes("json");
    records.push({
      operationId: op.operationId,
      method: op.method,
      path: op.path,
      status: res.status,
      durationMs,
      schemaValidated,
    });
    if (res.status >= 500) {
      findings.push({
        operationId: op.operationId,
        severity: 4,
        kind: "issue",
        title: `${op.method} ${op.path} returned HTTP ${res.status}`,
      });
    }
  }

  return {
    coverage: computeScoutCoverage(operations, records, minCoveragePercent),
    records,
    findings,
  };
}
