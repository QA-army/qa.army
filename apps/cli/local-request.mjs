// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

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
