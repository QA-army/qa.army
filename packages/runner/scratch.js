// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { recoverBrowser } from "./local-chromium.js";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const markerName = ".qa-army-owner.json";
const safeId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const uid = () => process.getuid?.() ?? null;
const isPrivate = stat => uid() === null || (stat.uid === uid() && (stat.mode & 0o077) === 0);

async function statIfPresent(path) {
  try { return await lstat(path); } catch (error) { if (error.code !== "ENOENT") throw error; }
}

function keyFor({ runId, attemptId }) {
  if (typeof runId !== "string" || !safeId.test(runId) || typeof attemptId !== "string" || !safeId.test(attemptId)) {
    throw new TypeError("Valid Run and attempt IDs are required.");
  }
  return createHash("sha256").update(JSON.stringify([runId, attemptId])).digest("hex");
}

async function rootDirectory(create) {
  const systemTmp = await realpath(tmpdir());
  const configured = process.env.QA_ARMY_RUNNER_SCRATCH_ROOT;
  if (configured && (!isAbsolute(configured) || resolve(configured) !== configured)) throw new Error("Invalid scratch root.");
  const root = configured || join(systemTmp, "qa-army-runner-" + (uid() ?? "local"));
  const parent = await realpath(dirname(root));
  if (dirname(root) !== parent && !(dirname(root) === tmpdir() && parent === systemTmp)) throw new Error("Scratch parent is a link.");
  const path = join(parent, basename(root));
  if (create) {
    try { await mkdir(path, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  const stat = await statIfPresent(path);
  if (!stat) return undefined;
  if (!stat.isDirectory() || !isPrivate(stat)) throw new Error("Scratch root ownership is unverified.");
  return path;
}

async function ownerAt(dir, ref) {
  const stat = await lstat(dir);
  if (!stat.isDirectory() || !isPrivate(stat)) throw new Error("Unowned attempt directory.");
  const fd = await open(join(dir, markerName), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > 1024 || !isPrivate(info)) throw new Error("Invalid owner marker.");
    const marker = JSON.parse(await fd.readFile("utf8"));
    if (marker.version !== 1 || marker.runId !== ref.runId || marker.attemptId !== ref.attemptId ||
        marker.host !== hostname() || marker.uid !== uid() || marker.device !== stat.dev || marker.inode !== stat.ino ||
        !Number.isSafeInteger(marker.pid) || marker.pid < 1 || typeof marker.nonce !== "string") throw new Error("Attempt ownership differs.");
    return marker;
  } finally { await fd.close(); }
}

function mayBeAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
}

async function removeOwned(root, key, ref, nonce) {
  if (!root) return { status: "absent" };
  const path = join(root, "attempt-" + key);
  const retiring = join(root, "retiring-" + key);
  const original = await statIfPresent(path), pending = await statIfPresent(retiring);
  if (original && pending) return { status: "unverified" };
  if (!original && !pending) return { status: "absent" };
  const marker = await ownerAt(original ? path : retiring, ref);
  if (nonce !== undefined && marker.nonce !== nonce) return { status: "unverified" };
  if (nonce === undefined && mayBeAlive(marker.pid)) return { status: "active" };
  // A browser profile and its durable ODR locator stay recoverable until the
  // exact browser process group is gone. Reconcile before moving the profile.
  if ((await recoverBrowser(original ? path : retiring, ref)).state === "unverified") return { status: "unverified" };
  if (original) await rename(path, retiring);
  // Recheck the moved inode/token before removal. A later recovery can
  // resume a crash after rename using this deterministic retiring path.
  if ((await ownerAt(retiring, ref)).nonce !== marker.nonce) return { status: "unverified" };
  await rm(retiring, { recursive: true });
  return { status: "removed" };
}

// Return closure evidence before the worker commits its terminal receipt. The
// locator survives until the database transaction succeeds, so retries re-read
// the same reservation even if reconciliation already closed the browser.
export async function recoverInterruptedBrowser(ref) {
  try {
    const root = await rootDirectory(false);
    if (!root) return;
    const dir = join(root, "attempt-" + keyFor(ref));
    const marker = await ownerAt(dir, ref);
    if (mayBeAlive(marker.pid)) return;
    const result = await recoverBrowser(dir, ref);
    if (result.state === "closed") return result;
  } catch { /* An absent, active or unverifiable lease cannot supply closure evidence. */ }
}

export async function reapAttemptScratch(ref) {
  const key = keyFor(ref);
  try { return await removeOwned(await rootDirectory(false), key, ref); }
  catch { return { status: "unverified" }; }
}

export async function createAttemptScratch(ref) {
  const key = keyFor(ref), root = await rootDirectory(true);
  const path = join(root, "attempt-" + key);
  if (await statIfPresent(join(root, "retiring-" + key))) throw new Error("Attempt cleanup is in progress.");
  // Exclusive create. No browser data can reach the directory before its
  // marker exists. An existing or unmarked directory is never adopted.
  await mkdir(path, { mode: 0o700 });
  const stat = await lstat(path);
  const nonce = randomUUID();
  await writeFile(join(path, markerName), JSON.stringify({ version: 1, runId: ref.runId, attemptId: ref.attemptId,
    host: hostname(), uid: uid(), pid: process.pid, device: stat.dev, inode: stat.ino, nonce }), { flag: "wx", mode: 0o600 });
  return { path, async release() {
    if (!["removed", "absent"].includes((await removeOwned(root, key, ref, nonce)).status)) throw new Error("Attempt scratch cleanup unverified.");
  }};
}
