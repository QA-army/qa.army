// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateContract } from "@qa-army/contracts";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function writePrContext(directory, context) {
  const preview = new URL(context.candidate.previewUrl);
  if (
    !["http:", "https:"].includes(preview.protocol) ||
    preview.username ||
    preview.password ||
    preview.search ||
    preview.hash
  )
    throw new Error(
      "Prepared diff requires an HTTP(S) candidate URL without credentials, query or fragment.",
    );
  const bytes = Buffer.from(JSON.stringify(validateContract("PrDiffContext", context)));
  if (bytes.length > 256 * 1024) throw new Error("Selected PR context exceeds 256 KiB.");
  const id = digest(bytes);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, randomUUID() + ".tmp");
  await writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
  try {
    try {
      await link(temp, join(directory, id + ".json"));
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await readPrContext(directory, id);
    }
  } finally {
    await unlink(temp);
  }
  return id;
}
export async function readPrContext(directory, id) {
  if (!directory || !/^[a-f0-9]{64}$/.test(id)) throw new Error("Prepared PR context unavailable.");
  const file = await open(
    join(directory, id + ".json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error("Invalid PR context.");
    const bytes = Buffer.alloc(stat.size),
      data = await file.read(bytes, 0, stat.size, 0);
    if (data.bytesRead !== bytes.length || digest(bytes) !== id)
      throw new Error("Prepared PR context changed.");
    return validateContract("PrDiffContext", JSON.parse(bytes.toString("utf8")));
  } finally {
    await file.close();
  }
}
