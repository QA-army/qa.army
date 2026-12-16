// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// Deterministic `.e2e/cache/` bundle pack/unpack and SHA-256 verification so verified Saved Tests
// replay with 0 LLM calls across the elastic runner fleet and emit self-healed cache deltas cleanly.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, normalize, relative } from "node:path";

const MAX_CACHE_FILES = 256;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const SECRET_PATTERNS = [
  /bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{5,})?/g,
  /(?:AKIA|ASIA)[0-9A-Z]{16}/g,
  /(?:qa_live_|qa_test_|sk-[A-Za-z0-9_-]{16,})/g,
  /(?:api[_-]?key|access[_-]?token|secret|password)["']?\s*[:=]\s*["'][A-Za-z0-9._~+/=-]{16,}["']/gi,
  /wss?:\/\/[^\s"']+[?&](?:token|jwt|key)=[^\s"']+/gi,
];

function safeRelPath(rel) {
  const cleaned = normalize(String(rel)).replace(/^(\.\.(\/|\\|$))+/, "");
  if (!cleaned || cleaned.startsWith("/") || cleaned.includes("..")) {
    throw new Error(`Unsafe .e2e/cache path: ${rel}`);
  }
  return cleaned.replaceAll("\\", "/");
}

export function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

export function assertCacheSecretFree(text, label = "cache entry") {
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(text)) {
      throw new Error(`Refusing to persist credential-like value in ${label}.`);
    }
  }
}

async function walkFiles(rootDir, currentDir = rootDir, acc = []) {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return acc;
    throw err;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(rootDir, full, acc);
    } else if (entry.isFile()) {
      acc.push(relative(rootDir, full).replaceAll("\\", "/"));
    }
  }
  return acc;
}

/**
 * Packs a directory of `.e2e/cache/` JSON entries into a deterministic, secret-scrubbed bundle
 * ready for S3 upload (`test_e2e_caches`). When entries exceed `MAX_CACHE_FILES` or
 * `MAX_CACHE_BYTES`, keeps the newest entries by `mtimeMs` (tie-broken by path).
 */
export async function packE2eCacheDir(cacheDir, metadata = {}) {
  const relPaths = await walkFiles(cacheDir);
  const stated = [];
  for (const rel of relPaths) {
    const safe = safeRelPath(rel);
    const info = await stat(join(cacheDir, safe));
    stated.push({ safe, size: info.size, mtimeMs: info.mtimeMs });
  }
  const overLimit =
    stated.length > MAX_CACHE_FILES ||
    stated.reduce((sum, entry) => sum + entry.size, 0) > MAX_CACHE_BYTES;
  if (overLimit) {
    stated.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.safe.localeCompare(b.safe));
  }
  const selected = [];
  let selectedBytes = 0;
  for (const entry of stated) {
    if (selected.length >= MAX_CACHE_FILES) break;
    if (entry.size > MAX_CACHE_BYTES) continue;
    if (selectedBytes + entry.size > MAX_CACHE_BYTES) continue;
    selected.push(entry);
    selectedBytes += entry.size;
  }
  selected.sort((a, b) => a.safe.localeCompare(b.safe));

  const skipSecretFiles = metadata.skipSecretFiles === true;
  let skippedSecretFiles = 0;
  const files = [];
  for (const entry of selected) {
    const content = await readFile(join(cacheDir, entry.safe), "utf8");
    if (skipSecretFiles) {
      try {
        assertCacheSecretFree(content, entry.safe);
      } catch {
        skippedSecretFiles += 1;
        continue;
      }
    } else {
      assertCacheSecretFree(content, entry.safe);
    }
    files.push({
      path: entry.safe,
      sha256: sha256Hex(content),
      content,
    });
  }
  const canonicalPayload = JSON.stringify({
    schema: "qa.e2e-cache.v1",
    testId: metadata.testId ?? null,
    testVersion: metadata.testVersion ?? null,
    files,
  });
  return {
    bundle: canonicalPayload,
    sha256: sha256Hex(canonicalPayload),
    fileCount: files.length,
    totalBytes: Buffer.byteLength(canonicalPayload, "utf8"),
    skippedSecretFiles,
  };
}

/**
 * Restores a verified `.e2e/cache/` bundle into `targetCacheDir` prior to `npx e2e run` so cached
 * steps replay deterministically with 0 model calls.
 */
export async function unpackE2eCacheBundle(bundleJson, expectedSha256, targetCacheDir) {
  const actualSha = sha256Hex(bundleJson);
  if (expectedSha256 && actualSha !== expectedSha256) {
    throw new Error(`Cache bundle digest mismatch: expected ${expectedSha256}, got ${actualSha}`);
  }
  const parsed = JSON.parse(bundleJson);
  if (!parsed || parsed.schema !== "qa.e2e-cache.v1" || !Array.isArray(parsed.files)) {
    throw new Error("Invalid qa.e2e-cache.v1 bundle.");
  }
  if (parsed.files.length > MAX_CACHE_FILES) {
    throw new Error(`Cache bundle exceeds ${MAX_CACHE_FILES} files.`);
  }
  await mkdir(targetCacheDir, { recursive: true });
  let restored = 0;
  for (const entry of parsed.files) {
    const safe = safeRelPath(entry.path);
    const content = String(entry.content ?? "");
    if (entry.sha256 && sha256Hex(content) !== entry.sha256) {
      throw new Error(`Corrupted cache file "${safe}".`);
    }
    assertCacheSecretFree(content, safe);
    const dest = join(targetCacheDir, safe);
    await mkdir(join(dest, ".."), { recursive: true });
    await writeFile(dest, content, "utf8");
    restored += 1;
  }
  return { restored, sha256: actualSha };
}
