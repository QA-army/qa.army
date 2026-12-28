#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const TARGET_CLI_DIR = path.join(REPO_ROOT, "packages", "cli");
const PROVENANCE_PATH = path.join(TARGET_CLI_DIR, "cli-provenance.json");
const CANONICAL_REPOSITORY = "https://github.com/QA-army/cli";
const TRACKED_MIRROR_DIRS = ["src", "tests", "skills", "docs", "examples", "scripts"];

function parseArgs(argv) {
  let cliDir;
  let explicit = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cli-dir") {
      const value = argv[i + 1];
      if (!value) throw new Error("--cli-dir requires a directory path");
      cliDir = path.resolve(process.cwd(), value);
      explicit = true;
      i += 1;
    } else if (arg?.startsWith("--cli-dir=")) {
      cliDir = path.resolve(process.cwd(), arg.slice("--cli-dir=".length));
      explicit = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!cliDir) {
    const sibling = path.resolve(REPO_ROOT, "..", "cli");
    if (existsSync(sibling)) cliDir = sibling;
  }
  return { cliDir, explicit };
}

function sha256File(filePath) {
  return `sha256:${createHash("sha256").update(readFileSync(filePath)).digest("hex")}`;
}

function isSafeRelativePath(relPath) {
  if (!relPath || path.isAbsolute(relPath) || relPath.includes("\\")) return false;
  const parts = relPath.split("/");
  return parts.every((part) => part.length > 0 && part !== "." && part !== "..");
}

function listFilesRecursive(dirPath, baseDir = dirPath) {
  if (!existsSync(dirPath)) return [];
  const results = [];
  for (const entry of readdirSync(dirPath)) {
    const full = path.join(dirPath, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...listFilesRecursive(full, baseDir));
    } else if (stat.isFile()) {
      results.push(path.relative(baseDir, full).split(path.sep).join("/"));
    }
  }
  return results.sort();
}

const { cliDir, explicit } = parseArgs(process.argv.slice(2));
const manifest = JSON.parse(readFileSync(PROVENANCE_PATH, "utf8"));

assert.equal(manifest.repository, CANONICAL_REPOSITORY, "cli-provenance.json repository mismatch");
assert.match(String(manifest.revision ?? ""), /^[a-f0-9]{40}$/, "cli-provenance.json revision must be a 40-char git SHA");
assert.ok(manifest.files && typeof manifest.files === "object" && !Array.isArray(manifest.files), "cli-provenance.json files must be an object");

const accountedPaths = new Set();

for (const [relPath, expectedSha] of Object.entries(manifest.files)) {
  assert.ok(isSafeRelativePath(relPath), `Invalid provenance path: ${relPath}`);
  assert.match(String(expectedSha), /^sha256:[a-f0-9]{64}$/, `Invalid sha256 digest for ${relPath}`);
  const fullPath = path.join(TARGET_CLI_DIR, relPath);
  assert.ok(existsSync(fullPath), `Missing canonical CLI mirror file: packages/cli/${relPath}`);
  const actualSha = sha256File(fullPath);
  assert.equal(
    actualSha,
    expectedSha,
    `Canonical CLI drift detected in packages/cli/${relPath} (expected ${expectedSha}, got ${actualSha}). Edit QA-army/cli and run scripts/sync-from-cli.mjs.`,
  );
  accountedPaths.add(relPath);
}

const overlaid = manifest.overlaidFiles ?? {};
for (const [relPath, meta] of Object.entries(overlaid)) {
  assert.ok(isSafeRelativePath(relPath), `Invalid overlaidFiles path: ${relPath}`);
  assert.match(String(meta?.sha256 ?? ""), /^sha256:[a-f0-9]{64}$/, `Invalid sha256 digest for overlaid file ${relPath}`);
  assert.match(String(meta?.upstreamSha256 ?? ""), /^sha256:[a-f0-9]{64}$/, `Invalid upstreamSha256 digest for overlaid file ${relPath}`);
  const fullPath = path.join(TARGET_CLI_DIR, relPath);
  assert.ok(existsSync(fullPath), `Missing overlaid CLI file: packages/cli/${relPath}`);
  const actualSha = sha256File(fullPath);
  assert.equal(
    actualSha,
    meta.sha256,
    `Unauthorized local drift detected in packages/cli/${relPath} (expected ${meta.sha256}, got ${actualSha}).`,
  );
  accountedPaths.add(relPath);
}

const localExtensions = manifest.localExtensions ?? {};
for (const [relPath, expectedSha] of Object.entries(localExtensions)) {
  assert.ok(isSafeRelativePath(relPath), `Invalid localExtensions path: ${relPath}`);
  assert.match(String(expectedSha), /^sha256:[a-f0-9]{64}$/, `Invalid sha256 digest for local extension ${relPath}`);
  const fullPath = path.join(TARGET_CLI_DIR, relPath);
  assert.ok(existsSync(fullPath), `Missing local extension file: packages/cli/${relPath}`);
  const actualSha = sha256File(fullPath);
  assert.equal(
    actualSha,
    expectedSha,
    `Unrecorded edit in packages/cli/${relPath} (expected ${expectedSha}, got ${actualSha}). Update via scripts/sync-from-cli.mjs.`,
  );
  accountedPaths.add(relPath);
}

// Verify zero untracked or unsynced files exist under mirrored directories.
for (const relDir of TRACKED_MIRROR_DIRS) {
  for (const entry of listFilesRecursive(path.join(TARGET_CLI_DIR, relDir))) {
    const relPath = `${relDir}/${entry}`;
    assert.ok(
      accountedPaths.has(relPath),
      `Unsynced file in packages/cli/${relPath}; either sync from QA-army/cli or declare in cli-provenance.json.`,
    );
  }
}

// Verify canonical-source documentation and Wave 0 ADR-007 route alignment.
const readme = readFileSync(path.join(TARGET_CLI_DIR, "README.md"), "utf8");
assert.match(readme, /QA-army\/cli/i, "packages/cli/README.md must document QA-army/cli as canonical source");
assert.match(readme, /canonical/i, "packages/cli/README.md must document canonical CLI ownership");

const adr007Src = readFileSync(path.join(TARGET_CLI_DIR, "src", "adr007-commands.ts"), "utf8");
assert.match(adr007Src, /\/v1\/personas\/\$\{id\(flags,\s*"--persona",\s*"per"\)\}/);
assert.match(adr007Src, /\/v1\/projects\/\$\{id\(flags,\s*"--project",\s*"prj"\)\}\/bug-hunts/);

const adr007Test = readFileSync(path.join(TARGET_CLI_DIR, "tests", "adr007-commands.test.ts"), "utf8");
assert.match(adr007Test, /\/bug-hunts/);
assert.doesNotMatch(adr007Test, /\/projects\/\$\{projectId\}\/hunts\b/);

let liveVerified = false;
if (cliDir) {
  let shouldCheckLive = explicit;
  if (!explicit) {
    try {
      const siblingRev = execFileSync("git", ["-C", cliDir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      shouldCheckLive = siblingRev === manifest.revision;
      if (!shouldCheckLive) {
        console.log(
          `Note: sibling ${cliDir} is at ${siblingRev} (provenance is ${manifest.revision}); pass --cli-dir to enforce live parity against it.`,
        );
      }
    } catch {
      shouldCheckLive = false;
    }
  }
  if (shouldCheckLive) {
    for (const [relPath, expectedSha] of Object.entries(manifest.files)) {
      const upstreamPath = path.join(cliDir, relPath);
      assert.ok(existsSync(upstreamPath), `Canonical CLI file missing at ${upstreamPath}`);
      const upstreamSha = sha256File(upstreamPath);
      assert.equal(
        upstreamSha,
        expectedSha,
        `Upstream canonical CLI ${upstreamPath} differs from packages/cli/${relPath}. Run node scripts/sync-from-cli.mjs --from ${cliDir}`,
      );
    }
    for (const [relPath, meta] of Object.entries(overlaid)) {
      const upstreamPath = path.join(cliDir, relPath);
      assert.ok(existsSync(upstreamPath), `Canonical CLI overlaid file missing at ${upstreamPath}`);
      const upstreamSha = sha256File(upstreamPath);
      assert.equal(
        upstreamSha,
        meta.upstreamSha256,
        `Upstream canonical CLI ${upstreamPath} changed since last sync. Run node scripts/sync-from-cli.mjs --from ${cliDir}`,
      );
    }
    liveVerified = true;
  }
}

console.log(
  `CLI parity verified (${Object.keys(manifest.files).length} canonical + ${Object.keys(overlaid).length} overlay + ${Object.keys(localExtensions).length} local files; revision ${manifest.revision}${liveVerified ? `; live-checked against ${cliDir}` : ""})`,
);
