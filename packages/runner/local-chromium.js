// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { validateContract } from "@qa-army/contracts";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { openLocalChromium, recoverLocalChromium, sweep } from "@qa-army/opendevicerouter";
import { failureReason } from "./failure-reason.js";

const exec = promisify(execFile);
const ownerFlag = id => "--odr-local-reservation=" + id;
const markerFile = "browser-owner.json";

async function readMarker(root) {
  try { return JSON.parse(await readFile(join(root, markerFile), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

async function persist(root, data) {
  const file = join(root, markerFile);
  const next = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(next, JSON.stringify(data), { mode: 0o600, flag: "wx" });
    await rename(next, file);
  } catch (error) {
    await unlink(next).catch(() => {});
    throw error;
  }
}

// Chromium writes DevToolsActivePort after the browser is already reachable by the
// launcher, so a read right after launch can race it. Wait briefly for a complete file.
async function localEndpoint(profile, waitMs = 10000) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    let data;
    try { data = await readFile(join(profile, "DevToolsActivePort"), "utf8"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const match = data && /^(\d{1,5})\n(\/devtools\/browser\/[A-Fa-f0-9-]{36})\s*$/.exec(data);
    if (match && +match[1] >= 1 && +match[1] <= 65535) return "ws://127.0.0.1:" + match[1] + match[2];
    if (Date.now() >= deadline) throw new Error("Local browser endpoint unavailable.");
    await delay(50);
  }
}

async function processGroup(pid) {
  if (process.platform === "linux") {
    const data = await readFile("/proc/" + pid + "/stat", "utf8");
    return Number(data.slice(data.lastIndexOf(")") + 2).split(" ")[2]);
  }
  const { stdout } = await exec("ps", ["-p", String(pid), "-o", "pgid="], { timeout: 2000 });
  return Number(stdout.trim());
}

async function groupAbsent(group) {
  if (!Number.isSafeInteger(group) || group < 2) return false;
  try { process.kill(-group, 0); }
  catch (error) { return error.code === "ESRCH"; }
  if (process.platform !== "linux") return false;
  // Some container init processes leave defunct children in the group. A
  // zombie cannot run browser code or hold a connection. A live member wins.
  let found = false;
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    let stat;
    try { stat = await readFile("/proc/" + pid + "/stat", "utf8"); }
    catch (error) { if (error.code === "ENOENT" || error.code === "ESRCH") continue; return false; }
    const [state, , pgid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (Number(pgid) !== group) continue;
    if (!["Z", "X"].includes(state)) return false;
    found = true;
  }
  return found;
}

function host(root, ref, launchOptions = {}) {
  const profile = join(root, "chromium-profile");
  let context, endpoint, liveId;
  async function identity(browser, id) {
    const control = await browser.newBrowserCDPSession();
    try {
      const { arguments: args } = await control.send("Browser.getBrowserCommandLine");
      const { processInfo } = await control.send("SystemInfo.getProcessInfo");
      const pid = processInfo.find(row => row.type === "browser")?.id;
      if (!args.includes(ownerFlag(id)) || !args.includes("--user-data-dir=" + profile) ||
          !Number.isSafeInteger(pid) || pid < 2 || await processGroup(pid) !== pid) throw new Error("Local Chromium ownership differs.");
      return pid;
    } finally { await control.detach().catch(() => {}); }
  }
  async function absent(id) {
    const marker = await readMarker(root);
    return marker?.reservation === id && await groupAbsent(marker.group);
  }
  async function waitClosed(id) {
    for (let attempts = 0; attempts < 50; attempts++) {
      if (await absent(id)) return true;
      await delay(100);
    }
    return false;
  }
  return {
    home: join(root, "odr"), ...ref,
    async start(id) {
      let stage = "platform";
      try {
        if (!["linux", "darwin"].includes(process.platform)) throw new Error("Local Chromium requires macOS or Linux (including Docker).");
        stage = "reserve";
        await persist(root, { reservation: id });
        stage = "launch";
        context = await chromium.launchPersistentContext(profile, {
          headless: true, chromiumSandbox: process.platform !== "linux", timeout: 20000,
          // Headless Chromium refuses clipboard access, so a working Copy button would fail its check.
          permissions: ["clipboard-read", "clipboard-write"],
          ...(launchOptions.viewport ? { viewport: launchOptions.viewport } : {}),
          ...(launchOptions.recordVideo ? { recordVideo: launchOptions.recordVideo } : {}),
          ...(launchOptions.extraHTTPHeaders ? { extraHTTPHeaders: launchOptions.extraHTTPHeaders } : {}),
          // Every connection goes through the proxy, loopback and WebRTC included: nothing may go around it.
          ...(launchOptions.proxyServer ? { proxy: { server: launchOptions.proxyServer, bypass: "<-loopback>" } } : {}),
          args: ["--enable-automation", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", ownerFlag(id),
            ...(launchOptions.proxyServer ? ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] : [])],
          handleSIGINT: false, handleSIGTERM: false,
        });
        stage = "identity";
        const group = await identity(context.browser(), id);
        await persist(root, { reservation: id, group });
        stage = "endpoint";
        endpoint = await localEndpoint(profile);
        liveId = id;
        launchOptions.onContext?.(context);
      } catch (error) {
        // OpenDeviceRouter reports only that acquisition failed; keep the redacted local cause.
        console.error(JSON.stringify({ event: "browser_start_error", runId: ref.runId, attemptId: ref.attemptId, stage, reason: failureReason(error) }));
        throw error;
      }
    },
    async alive(id) {
      if (id !== liveId || !context?.browser().isConnected()) return false;
      return (await readMarker(root))?.group === await identity(context.browser(), id);
    },
    endpoint(id) {
      if (id !== liveId || !endpoint) throw new Error("Local Chromium lease unavailable.");
      return endpoint;
    },
    absent,
    async stop(id) {
      let marker = await readMarker(root);
      if (!marker) return false;
      if (marker.reservation !== id) return false;
      if (context) {
        try { await context.close(); } catch { /* Verify independently below. */ }
      } else if (!await groupAbsent(marker.group)) {
        // A dead worker may leave its browser alive. Never send a signal to
        // a stored PID; prove the reservation and profile over CDP first.
        let client;
        try {
          client = await chromium.connectOverCDP(await localEndpoint(profile, 0), { timeout: 1500, noDefaults: true });
          const group = await identity(client, id);
          if (marker.group !== undefined && marker.group !== group) return false;
          if (!marker.group) {
            marker = { reservation: id, group };
            await persist(root, marker);
          }
          const control = await client.newBrowserCDPSession();
          await control.send("Browser.close").catch(() => {});
        } catch { /* The browser may already have exited. */ }
        finally { await client?.close().catch(() => {}); }
      }
      return waitClosed(id);
    },
  };
}

export async function acquireBrowser(root, ref, launchOptions) {
  try { return await openLocalChromium(host(root, ref, launchOptions)); }
  catch (error) { throw new Error("Local Chromium allocation could not be verified.", { cause: error }); }
}

// Each hosted QA.army attempt owns one e2e session and one durable ODR locator.
export function localBrowserProvider(root, ref, signal, onLeaseClosed) {
  let allocation, closing;
  async function close() {
    const session = await allocation;
    const receipt = await session.release(signal?.aborted ? "cancelled" : "ok");
    onLeaseClosed(receipt);
    if (receipt.closure.status !== "verified" || receipt.error || receipt.health.dropped) {
      throw new Error("Local browser closure unconfirmed.");
    }
  }
  async function finish() {
    if (!allocation) return;
    if (!closing) {
      // Recover a grant when host startup or teardown failed before release.
      closing = close();
      await closing;
      throw new Error("Local browser required closure outside its engine.");
    }
    await closing;
  }
  const provider = {
    name: "OpenDeviceRouter",
    // A standalone host serves just this QA.army attempt. Worker scope keeps
    // the fresh context and its service-worker restrictions.
    scope: "worker",
    async acquire(request) {
      request.signal.throwIfAborted();
      if (allocation) throw new Error("Attempt already requested a local browser.");
      allocation = acquireBrowser(root, ref);
      let session;
      try { session = await allocation; }
      catch (error) {
        // e2e wraps provider failures; keep the redacted local cause in the worker log.
        console.error(JSON.stringify({ event: "browser_lease_error", runId: ref.runId, attemptId: ref.attemptId, reason: failureReason(error) }));
        throw error;
      }
      return { id: session.id, cdpEndpoint: session.handle().cdpEndpoint };
    },
    async release(lease) {
      const session = await allocation;
      if (session?.id !== lease.id) throw new Error("Local browser reservation differs.");
      closing ??= close();
      await closing;
    },
  };
  return { provider, finish };
}

export async function sweepAttemptOdr(root) {
  return sweep({ home: join(root, "odr") });
}

export async function recoverBrowser(root, ref) {
  try {
    const ledger = await lstat(join(root, "odr")).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!ledger) return (await readMarker(root)) ? { state: "unverified" } : { state: "absent" };
    if (!ledger.isDirectory() || ledger.uid !== process.getuid() || (ledger.mode & 0o077)) return { state: "unverified" };
    const result = await recoverLocalChromium(host(root, ref));
    await sweepAttemptOdr(root).catch(() => {});
    if (result.state === "absent" && await readMarker(root)) return { state: "unverified" };
    return result;
  }
  catch { return { state: "unverified" }; }
}

export function localBrowserEvidence(run, record) {
  const bytes = Buffer.from(JSON.stringify(record), "utf8");
  return { descriptor: validateContract("Evidence", { id: "local-browser-lease", workspaceId: run.workspaceId,
    projectId: run.projectId, runId: run.runId, attemptId: run.attemptId, kind: "transcript", file: "local-browser-lease.txt",
    mediaType: "text/plain", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }), bytes };
}
