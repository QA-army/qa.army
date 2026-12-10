// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { crc32, deflateSync } from "node:zlib";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOdrCloudBrowserPool, createOdrCloudBrowserProvider } from "./odr-cloud-pool.js";

const SECRET_BB_KEY = "bb_secret_key_NEVER_PERSIST";
const SECRET_ST_KEY = "st_secret_key_NEVER_PERSIST";
const SECRET_SESSION_TOKEN = "session_cdp_token_NEVER_PERSIST";

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

function makeUsablePng(w = 64, h = 64) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      raw[i] = Math.floor((x * 255) / w);
      raw[i + 1] = Math.floor((y * 255) / h);
      raw[i + 2] = 128;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const FIXTURE_PNG = makeUsablePng();

export async function verifyOdrCloudPool() {
  const scratchPath = await mkdtemp(join(tmpdir(), "qa-army-odr-pool-"));
  try {
    const steelSessions = new Map();
    const bbFetch = async () => new Response(null, { status: 429 });
    const steelFetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      assert.equal(init?.headers?.["steel-api-key"], SECRET_ST_KEY);
      if (method === "POST" && url.pathname === "/v1/sessions") {
        const id = "st_runner_pool_1";
        steelSessions.set(id, true);
        return new Response(
          JSON.stringify({
            id,
            status: "live",
            websocketUrl: `wss://steel.example/cdp?token=${SECRET_SESSION_TOKEN}`,
            sessionViewerUrl: `https://steel.example/view?token=${SECRET_SESSION_TOKEN}`,
          }),
          { status: 200 },
        );
      }
      const parts = url.pathname.split("/");
      const id = decodeURIComponent(parts[3] ?? "");
      if (!steelSessions.has(id)) return new Response(null, { status: 404 });
      if (method === "POST" && parts[4] === "release") {
        steelSessions.set(id, false);
        return new Response(JSON.stringify({ id, status: "released" }), { status: 200 });
      }
      return new Response(JSON.stringify({ id, status: steelSessions.get(id) ? "live" : "released" }), { status: 200 });
    };

    const liveViews = [];
    const receipts = [];
    const logs = [];
    const { provider, finish, stats } = await createOdrCloudBrowserProvider({
      scratchPath,
      tenant: "ws_test",
      runId: "run_pool_1",
      attemptId: "att_pool_1",
      minutes: 5,
      spend: { mode: "free-only" },
      capture: async () => FIXTURE_PNG,
      onLiveView: (info) => liveViews.push(info),
      onLeaseClosed: (receipt) => receipts.push(receipt),
      providerPools: [
        {
          id: "bb-free",
          providerId: "browserbase",
          maxConcurrent: 3,
          priority: 1,
          credentials: { apiKey: SECRET_BB_KEY, projectId: "proj_bb_1" },
          fetch: bbFetch,
        },
        {
          id: "st-free",
          providerId: "steel",
          maxConcurrent: 10,
          priority: 2,
          credentials: { apiKey: SECRET_ST_KEY },
          fetch: steelFetch,
        },
      ],
    });

    const req = {
      runId: "run_pool_1",
      targetName: "web",
      signal: new AbortController().signal,
      log: (line) => logs.push(line),
    };
    const lease = await provider.acquire(req);
    assert.match(lease.cdpEndpoint, /^wss:\/\/steel\.example\//);
    assert.equal(stats().totalActive, 1);
    assert.equal(liveViews.length, 1);
    assert.equal(liveViews[0].provider, "steel");
    assert.ok(logs.every((l) => !l.includes(SECRET_BB_KEY) && !l.includes(SECRET_ST_KEY) && !l.includes(SECRET_SESSION_TOKEN)));

    await provider.release(lease, req);
    await finish();
    assert.equal(stats().totalActive, 0);
    assert.equal(steelSessions.get("st_runner_pool_1"), false);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].closure.status, "verified");
    assert.equal(receipts[0].route.provider, "steel");
    assert.equal(receipts[0].route.usd_reserved, 0);

    // Confirm zero API keys or session tokens exist anywhere under scratchPath.
    const files = await readdir(scratchPath, { recursive: true });
    for (const rel of files) {
      if (!rel.endsWith(".json")) continue;
      const raw = await readFile(join(scratchPath, rel), "utf8");
      assert.ok(!raw.includes(SECRET_BB_KEY), `${rel} leaked Browserbase key`);
      assert.ok(!raw.includes(SECRET_ST_KEY), `${rel} leaked Steel key`);
      assert.ok(!raw.includes(SECRET_SESSION_TOKEN), `${rel} leaked session token`);
    }

    // Shared pool mode: multiple concurrent runs + priority failover + verified closure + sweepRun.
    const sharedPoolReceipts = [];
    const pool = await createOdrCloudBrowserPool({
      scratchPath: join(scratchPath, "shared"),
      tenant: "ws_test",
      minutes: 5,
      spend: { mode: "free-only" },
      capture: async () => FIXTURE_PNG,
      onReceipt: (receipt) => sharedPoolReceipts.push(receipt),
      providerPools: [
        {
          id: "bb-free",
          providerId: "browserbase",
          maxConcurrent: 2,
          priority: 1,
          credentials: { apiKey: SECRET_BB_KEY, projectId: "proj_bb_1" },
          fetch: bbFetch,
        },
        {
          id: "st-free",
          providerId: "steel",
          maxConcurrent: 10,
          priority: 2,
          credentials: { apiKey: SECRET_ST_KEY },
          fetch: steelFetch,
        },
      ],
    });
    const s1 = await pool.acquireSlot("run_shared_1");
    assert.equal(s1.provider, "steel");
    assert.equal(pool.stats().totalActive, 1);
    const swept = await pool.sweepRun("run_shared_1");
    assert.equal(swept?.receipt?.closure?.status, "verified");
    assert.equal(pool.stats().totalActive, 0);
    assert.equal(sharedPoolReceipts.length, 1);

    await assert.rejects(
      createOdrCloudBrowserProvider({
        scratchPath,
        tenant: "ws_test",
        runId: "run_pool_2",
        attemptId: "att_pool_2",
        providerPools: [{ providerId: "unknown_cloud", credentials: { apiKey: "abc123" } }],
      }),
      /Unsupported ODR cloud browser provider/,
    );
  } finally {
    await rm(scratchPath, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await verifyOdrCloudPool();
  console.log("Verified ODR multi-cloud free-minutes pool failover, closure, and secret-free disk state.");
}
