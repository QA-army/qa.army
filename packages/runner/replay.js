// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join, sep } from "node:path";

const maxBytes = 8 * 1024 * 1024;
const maxMs = 60000;
const ebml = Buffer.from("1a45dfa3", "hex");
const webmType = Buffer.from("4282847765626d", "hex");

export async function startReplay(session, enabled) {
  if (!enabled) return async () => undefined;
  const app = session.fixtures.app;
  try { await app.startRecording({ name: "replay" }); }
  catch { return async () => undefined; }

  let expired = false, stopped;
  const started = performance.now();
  const stop = () => stopped ??= app.stopRecording().catch(() => []);
  const timer = setTimeout(() => { expired = true; void stop(); }, maxMs);
  timer.unref();
  async function finish(retain) {
    clearTimeout(timer);
    const segments = await stop();
    if (!retain || expired || performance.now() - started > maxMs || segments.length !== 1 || !segments[0].path) return;
    return readBoundedReplay(join(session.artifactsDir, "recordings"), segments[0].path);
  }
  // Position on this recording's clock, for step-linked seeking. Undefined once recording stopped.
  finish.offsetMs = () => stopped || expired ? undefined : Math.max(0, Math.round(performance.now() - started));
  return finish;
}

export async function readBoundedReplay(directory, filePath) {
  let file;
  try {
    const root = await realpath(directory);
    const path = await realpath(filePath);
    if (!path.startsWith(root + sep) || path !== filePath) return;
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > maxBytes) return;
    const bytes = await file.readFile();
    if (bytes.length !== stat.size || !bytes.subarray(0, 4).equals(ebml) ||
        !bytes.subarray(0, 256).includes(webmType)) return;
    return bytes;
  } catch { return undefined; }
  finally { await file?.close(); }
}
