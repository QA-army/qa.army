// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export class PartialDiffAdmission extends Error {
  constructor(runPaths) {
    super("Some previously admitted Runs are available.");
    this.runPaths = runPaths;
  }
}

export function localRequest() {
  const api = new URL(process.env.QA_ARMY_API ?? "http://127.0.0.1:4400");
  if (
    !["127.0.0.1", "[::1]", "localhost"].includes(api.hostname) ||
    !["http:", "https:"].includes(api.protocol) ||
    api.username ||
    api.password ||
    api.pathname !== "/" ||
    api.search ||
    api.hash
  ) {
    throw new Error("QA_ARMY_API must be a loopback HTTP(S) origin.");
  }
  if (api.hostname === "localhost") api.hostname = "127.0.0.1";
  const send = api.protocol === "https:" ? httpsRequest : httpRequest;
  return (method, path, body) =>
    new Promise((resolve, reject) => {
      const target = new URL(path, api);
      if (!path.startsWith("/v1/") || target.origin !== api.origin)
        throw new Error("Invalid local API path.");
      // A direct loopback connection never consults a proxy or follows redirects.
      const req = send(
        target,
        {
          method,
          agent: false,
          signal: AbortSignal.timeout(30000),
          headers: body ? { "content-type": "application/json" } : {},
        },
        async (res) => {
          try {
            if (res.statusCode === 409 && method === "POST" && path.endsWith("/pr-diff-runs")) {
              const chunks = [];
              let length = 0;
              for await (const part of res) {
                length += part.length;
                if (length > 256 * 1024) throw new Error("Local recovery response is too large.");
                chunks.push(part);
              }
              const ids = JSON.parse(Buffer.concat(chunks).toString("utf8")).admittedRunIds;
              if (Array.isArray(ids) && ids.length && ids.every(id => typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))) {
                const base = path.slice(0, -"/pr-diff-runs".length);
                throw new PartialDiffAdmission(ids.map(id => base + "/runs/" + id));
              }
            }
            if (res.statusCode < 200 || res.statusCode >= 300) {
              res.resume();
              throw new Error(method + " " + path + " returned HTTP " + res.statusCode);
            }
            const chunks = [];
            for await (const part of res) chunks.push(part);
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (error) {
            reject(error);
          }
        },
      );
      req.on("error", reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
}
