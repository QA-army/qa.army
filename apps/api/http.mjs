// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { validateContract } from "@qa-army/contracts";
import { sendEvidence } from "./media.mjs";
import { operations, Problem } from "./service.mjs";

const spec = JSON.parse(readFileSync(new URL(import.meta.resolve("@qa-army/contracts/openapi.json")), "utf8"));
const routes = Object.entries(spec.paths).map(([path, methods]) => {
  const names = [];
  const pattern = path.split("/").map((part) => {
    if (!part.startsWith("{")) return part;
    names.push(part.slice(1, -1));
    return "([^/]+)";
  }).join("/");
  return { names, pattern: new RegExp("^" + pattern + "$"), methods };
});
const contractName = (schema) => schema?.$ref?.split("/").pop();
const maxBodyBytes = 512 * 1024;
const localHosts = new Set(["127.0.0.1", "localhost", "[::1]", "api"]);

function requestBoundary(req, publicOrigin) {
  const host = req.headers.host;
  if (!host || !/^(?:[A-Za-z0-9.-]+|\[[A-Fa-f0-9:]+\])(?::\d+)?$/.test(host)) {
    throw new Problem(400, "invalid_host", "A valid API host is required.");
  }
  let authority;
  try { authority = new URL("http://" + host); } catch { throw new Problem(400, "invalid_host", "Invalid host or port."); }
  if (!localHosts.has(authority.hostname) && authority.host !== publicOrigin?.host) {
    throw new Problem(403, "origin_denied", "Host is outside this deployment.");
  }
  const origin = req.headers.origin;
  if (origin && (publicOrigin ? origin !== publicOrigin.origin : origin !== authority.origin)) {
    throw new Problem(403, "origin_denied", "Origin is outside this deployment.");
  }
  if (req.headers["sec-fetch-site"] === "cross-site") throw new Problem(403, "origin_denied", "Cross-site API access is disabled.");
}

async function readJson(req) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new Problem(415, "json_required", "Send application/json.");
  }
  const tooLarge = () => new Problem(413, "body_too_large", "Request body exceeds the local API limit.");
  if (Number(req.headers["content-length"]) > maxBodyBytes) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) throw tooLarge();
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Problem(400, "invalid_json", "Malformed JSON request body."); }
}

function resolveSchema(schema) {
  if (!schema?.$ref) return schema;
  const name = contractName(schema);
  return spec.components.schemas[name] ?? schema;
}

function readParams(route, match, op, search) {
  const params = {};
  for (const p of op.parameters ?? []) {
    if (p.in !== "query" && p.in !== "path") continue;
    let value;
    if (p.in === "path") {
      try { value = decodeURIComponent(match[route.names.indexOf(p.name) + 1]); }
      catch { throw new Problem(400, "invalid_parameter", "Invalid route encoding."); }
    } else {
      const values = search.getAll(p.name);
      if (values.length === 0) continue;
      if (values.length !== 1) throw new Problem(400, "invalid_parameter", "Supply one value per parameter.");
      value = values[0];
    }
    const schema = resolveSchema(p.schema);
    if (schema.type === "integer") {
      const numeric = Number(value);
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(numeric) ||
          (schema.minimum !== undefined && numeric < schema.minimum) ||
          (schema.maximum !== undefined && numeric > schema.maximum)) {
        throw new Problem(400, "invalid_parameter", "Invalid integer parameter.");
      }
      params[p.name] = numeric;
    } else if (Array.isArray(schema.enum)) {
      if (!schema.enum.includes(value)) throw new Problem(400, "invalid_parameter", "Invalid enum parameter.");
      params[p.name] = value;
    } else {
      if (!new RegExp(schema.pattern).test(value)) throw new Problem(400, "invalid_parameter", "Invalid resource ID.");
      params[p.name] = value;
    }
  }
  return params;
}

const gzipAsync = promisify(gzip);
const gzipMinBytes = 1024;

function parseQuality(params) {
  for (const param of params) {
    const match = /^q\s*=\s*(.+)$/i.exec(param.trim());
    if (!match) continue;
    const raw = match[1].trim();
    if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(raw)) return 0;
    return Number(raw);
  }
  return 1;
}

function acceptsGzip(header) {
  const value = Array.isArray(header) ? header.join(",") : header;
  if (typeof value !== "string" || !value.trim()) return false;
  let gzipQ;
  let starQ;
  for (const part of value.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [rawCoding, ...params] = trimmed.split(";");
    const coding = rawCoding.trim().toLowerCase();
    if (!coding) continue;
    const q = parseQuality(params);
    if (coding === "gzip" || coding === "x-gzip") {
      gzipQ = gzipQ === undefined ? q : Math.max(gzipQ, q);
    } else if (coding === "*") {
      starQ = starQ === undefined ? q : Math.max(starQ, q);
    }
  }
  if (gzipQ !== undefined) return gzipQ > 0;
  return starQ !== undefined && starQ > 0;
}

async function json(req, res, status, value) {
  const raw = Buffer.from(JSON.stringify(value), "utf8");
  const useGzip = raw.length >= gzipMinBytes && acceptsGzip(req.headers["accept-encoding"]);
  const body = useGzip ? await gzipAsync(raw) : raw;
  if (res.writableEnded || res.destroyed) return;
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    vary: "Accept-Encoding",
  };
  if (useGzip) headers["content-encoding"] = "gzip";
  res.writeHead(status, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}

/** @param {{store: Awaited<ReturnType<typeof import("./store.mjs").openStore>>, workspaceId?: string, publicOrigin?: string, env?: NodeJS.ProcessEnv}} options */
export function createApiServer({ store, workspaceId, publicOrigin, env = process.env }) {
  const actions = operations(store, workspaceId, env);
  const origin = publicOrigin ? new URL(publicOrigin) : undefined;
  if (origin && (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash)) {
    throw new Error("QA_ARMY_PUBLIC_ORIGIN must be an HTTP(S) origin.");
  }
  for (const { methods } of routes) {
    for (const op of Object.values(methods)) {
      if (!Object.hasOwn(actions, op.operationId)) throw new Error("Missing API operation " + op.operationId);
    }
  }
  return createServer({ requestTimeout: 30000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    try {
      requestBoundary(req, origin);
      if (!req.url?.startsWith("/") || req.url.startsWith("//")) throw new Problem(400, "invalid_url", "An origin-relative path is required.");
      const url = new URL(req.url, "http://localhost");
      const route = routes.find(({ pattern }) => pattern.test(url.pathname));
      if (!route) throw new Problem(404, "not_found", "Unknown API path.");
      const op = route.methods[req.method.toLowerCase()];
      if (!op) {
        res.setHeader("allow", Object.keys(route.methods).map((m) => m.toUpperCase()).join(", "));
        throw new Problem(405, "method_not_allowed", "Method is unavailable at this path.");
      }
      if (op.operationId === "admitPreparedPrDiff") {
        const host=new URL("http://"+req.headers.host).hostname;
        const peer=req.socket.remoteAddress?.replace(/^::ffff:/,"");
        const bridge=env.QA_ARMY_PR_LOOPBACK_PROXY_IP;
        const approvedBridge=bridge && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(bridge) && bridge===peer;
        if ((!approvedBridge && peer!=="127.0.0.1" && peer!=="::1") || origin && !["127.0.0.1","[::1]","localhost"].includes(origin.hostname) ||
            !["127.0.0.1","[::1]","localhost"].includes(host)) {
          throw new Problem(403,"origin_denied","Prepared diffs require the loopback API.");
        }
      }
      const p = readParams(route, url.pathname.match(route.pattern), op, url.searchParams);
      if (workspaceId && p.workspaceId && workspaceId !== p.workspaceId) throw new Problem(404, "not_found", "The scoped resource does not exist.");
      let body;
      if (op.requestBody) {
        const hasBody = Boolean(req.headers["content-type"]) || Number(req.headers["content-length"] ?? 0) > 0;
        if (op.requestBody.required !== false || hasBody) {
          const name = contractName(op.requestBody.content["application/json"].schema);
          body = await readJson(req);
          try { body = validateContract(name, body); } catch { throw new Problem(422, "invalid_request", "Request does not match the " + name + " contract."); }
        } else {
          body = {};
        }
      }
      const result = await actions[op.operationId](p, body);
      const status = Object.keys(op.responses).find((s) => /^2\d\d$/.test(s));
      const { content } = op.responses[status];
      if (content["application/octet-stream"]) {
        await sendEvidence(req, res, result);
      } else {
        const schema = content["application/json"].schema;
        const name = contractName(schema.type === "array" ? schema.items : schema);
        if (name) {
          if (schema.type === "array") result.forEach((v) => validateContract(name, v));
          else validateContract(name, result);
        }
        await json(req, res, Number(status), result);
      }
    } catch (error) {
      req.resume();
      if (res.headersSent || res.writableEnded || res.destroyed) return;
      if (error instanceof Problem) return await json(req, res, error.status, {
        code: error.code, message: error.message,
        ...(error.admittedRunIds && { admittedRunIds: error.admittedRunIds }),
      });
      // Only record the error class. Query details and customer data stay outside logs.
      console.error("API operation failed", error?.name ?? "Error");
      await json(req, res, 500, { code: "internal_error", message: "The operation could not be completed." });
    }
  });
}
