// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

export async function agentTool(env, name, args = {}) {
  const entry = fileURLToPath(new URL("./local-mcp.mjs", import.meta.url));
  const guard = process.env.QA_ARMY_E2E_AGENT_SANDBOX;
  const proc = guard
    ? spawn("/usr/bin/sandbox-exec", ["-f", guard, process.execPath, entry], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      })
    : spawn(process.execPath, [entry], { env, stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const exit = once(proc, "exit");
  const timer = setTimeout(() => proc.kill(), 30000);
  const send = (msg) => proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  async function rpc(id, method, params) {
    send({ id, method, params });
    for (;;) {
      const line = await lines.next();
      assert.ok(!line.done, "MCP server closed during " + method);
      const response = JSON.parse(line.value);
      if (response.id === id) {
        assert.ok(!response.error, JSON.stringify(response.error));
        return response.result;
      }
    }
  }
  try {
    const init = await rpc(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "qa-army-local-verifier", version: "1.0.0" },
    });
    assert.equal(init.serverInfo.name, "qa-army-oss");
    send({ method: "notifications/initialized" });
    const list = await rpc(2, "tools/list", {});
    assert.ok(list.tools.some((tool) => tool.name === name));
    return await rpc(3, "tools/call", { name, arguments: args });
  } finally {
    clearTimeout(timer);
    proc.stdin.end();
    proc.kill();
    await exit;
  }
}
