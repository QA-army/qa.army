#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const TARGET_CLI_DIR = path.join(REPO_ROOT, "packages", "cli");
const PROVENANCE_PATH = path.join(TARGET_CLI_DIR, "cli-provenance.json");
const CANONICAL_REPOSITORY = "https://github.com/QA-army/cli";

const MIRRORED_DIRS = ["src", "tests", "skills", "docs", "examples", "scripts"];
const MIRRORED_ROOT_FILES = ["AGENTS.md", "LICENSE", "MIGRATION.md", "SOUL.md", "tsconfig.json", ".gitignore"];
const OVERLAID_FILES = {
  "src/cli.ts": "Mirrors canonical cli/src/cli.ts with a minimal import/dispatch hook to ./adr007-commands.js",
  "src/auth-store.ts": "Mirrors canonical cli/src/auth-store.ts with @napi-rs/keyring@2.1.2 nullable getPassword compatibility",
  "src/agent-pending-claim.ts": "Mirrors canonical cli/src/agent-pending-claim.ts with @napi-rs/keyring@2.1.2 nullable getPassword compatibility",
};
const LOCAL_EXTENSION_FILES = [
  "src/adr007-commands.ts",
  "tests/adr007-commands.test.ts",
  "README.md",
];

function parseArgs(argv) {
  let fromDir = path.resolve(REPO_ROOT, "..", "cli");
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--from") {
      const value = argv[i + 1];
      if (!value) throw new Error("--from requires a directory path");
      fromDir = path.resolve(process.cwd(), value);
      i += 1;
    } else if (arg?.startsWith("--from=")) {
      fromDir = path.resolve(process.cwd(), arg.slice("--from=".length));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { fromDir };
}

function sha256File(filePath) {
  return `sha256:${createHash("sha256").update(readFileSync(filePath)).digest("hex")}`;
}

function sha256Buffer(buf) {
  return `sha256:${createHash("sha256").update(buf).digest("hex")}`;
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

function applyAdr007CliHook(upstreamCliText) {
  let text = upstreamCliText;

  const setupImport = 'import { setupProject } from "./setup.js";';
  const adrImport = `${setupImport}\nimport { ADR007_API_ACTIONS, ADR007_SUPPORTED_COMMANDS, executeAdr007Command } from "./adr007-commands.js";`;
  if (!text.includes(setupImport)) throw new Error("Cannot locate setupProject import anchor in upstream src/cli.ts");
  text = text.replace(setupImport, adrImport);

  const capAnchor = '  "capabilities", "docs", "request capability",\n] as const;';
  const capReplacement = '  ...ADR007_SUPPORTED_COMMANDS,\n  "capabilities", "docs", "request capability",\n] as const;';
  if (!text.includes(capAnchor)) throw new Error("Cannot locate supportedCommands anchor in upstream src/cli.ts");
  text = text.replace(capAnchor, capReplacement);

  const actionsAnchor = '  bugs: ["list", "show", "triage", "fix", "settings"],\n};';
  const actionsReplacement = '  bugs: ["list", "show", "triage", "fix", "settings"],\n  ...ADR007_API_ACTIONS,\n};';
  if (!text.includes(actionsAnchor)) throw new Error("Cannot locate apiActions anchor in upstream src/cli.ts");
  text = text.replace(actionsAnchor, actionsReplacement);

  const switchAnchor = "  switch (`${resource}.${action}`) {";
  const switchReplacement =
    "  const adr007 = await executeAdr007Command(api, resource, action, flags);\n  if (adr007.handled) return adr007.result;\n  switch (`${resource}.${action}`) {";
  if (!text.includes(switchAnchor)) throw new Error("Cannot locate execute() switch anchor in upstream src/cli.ts");
  text = text.replace(switchAnchor, switchReplacement);

  return text;
}

function applyOverlay(relPath, upstreamText) {
  if (relPath === "src/cli.ts") return applyAdr007CliHook(upstreamText);
  if (relPath === "src/auth-store.ts") {
    const target = "getPassword(signal?: AbortSignal): Promise<string | undefined>;";
    if (!upstreamText.includes(target)) throw new Error("Cannot locate getPassword signature in upstream src/auth-store.ts");
    return upstreamText.replace(target, "getPassword(signal?: AbortSignal): Promise<string | null | undefined>;");
  }
  if (relPath === "src/agent-pending-claim.ts") {
    const target = "let value: string | undefined;";
    if (!upstreamText.includes(target)) throw new Error("Cannot locate value declaration in upstream src/agent-pending-claim.ts");
    return upstreamText.replace(target, "let value: string | null | undefined;");
  }
  throw new Error(`No overlay handler defined for ${relPath}`);
}

function buildMirrorReadme(upstreamReadme) {
  const banner = [
    "> **Canonical source notice:** [`QA-army/cli`](https://github.com/QA-army/cli) (`cli/`) is the single canonical source for `@qa-army/cli`.",
    "> Do not edit mirrored files under `packages/cli/` directly; update `QA-army/cli` first and sync via `node scripts/sync-from-cli.mjs --from <path-to-cli>`.",
    "> CI verifies provenance and zero local drift via `node scripts/verify-cli-parity.mjs`.",
    "",
  ].join("\n");
  if (upstreamReadme.includes("single canonical source")) return upstreamReadme;
  const newlineIdx = upstreamReadme.indexOf("\n");
  if (newlineIdx < 0) return `${upstreamReadme}\n\n${banner}`;
  const firstLine = upstreamReadme.slice(0, newlineIdx + 1);
  const rest = upstreamReadme.slice(newlineIdx + 1).replace(/^\n+/, "");
  return `${firstLine}\n${banner}\n${rest}`;
}

const { fromDir } = parseArgs(process.argv.slice(2));
if (!existsSync(fromDir)) {
  throw new Error(`Canonical CLI source directory not found: ${fromDir}`);
}
const revision = execFileSync("git", ["-C", fromDir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (!/^[a-f0-9]{40}$/.test(revision)) {
  throw new Error(`Expected 40-char git revision in ${fromDir}, got "${revision}"`);
}

const localExtensionSet = new Set(LOCAL_EXTENSION_FILES);
const overlaidSet = new Set(Object.keys(OVERLAID_FILES));
const mirroredFiles = {};
const overlaidFiles = {};
const localExtensions = {};

for (const relDir of MIRRORED_DIRS) {
  const srcRoot = path.join(fromDir, relDir);
  const dstRoot = path.join(TARGET_CLI_DIR, relDir);
  mkdirSync(dstRoot, { recursive: true });

  const upstreamEntries = listFilesRecursive(srcRoot);
  const upstreamSet = new Set(upstreamEntries.map((entry) => `${relDir}/${entry}`));

  // Remove stale mirrored files that no longer exist upstream (preserving local extensions).
  for (const existingEntry of listFilesRecursive(dstRoot)) {
    const relPath = `${relDir}/${existingEntry}`;
    if (!upstreamSet.has(relPath) && !localExtensionSet.has(relPath) && !overlaidSet.has(relPath)) {
      rmSync(path.join(TARGET_CLI_DIR, relPath));
    }
  }

  for (const entry of upstreamEntries) {
    const relPath = `${relDir}/${entry}`;
    const srcPath = path.join(srcRoot, entry);
    const dstPath = path.join(dstRoot, entry);
    mkdirSync(path.dirname(dstPath), { recursive: true });

    if (overlaidSet.has(relPath)) {
      const upstreamBytes = readFileSync(srcPath, "utf8");
      const patched = applyOverlay(relPath, upstreamBytes);
      writeFileSync(dstPath, patched, "utf8");
      overlaidFiles[relPath] = {
        sha256: sha256Buffer(Buffer.from(patched, "utf8")),
        upstreamSha256: sha256Buffer(Buffer.from(upstreamBytes, "utf8")),
        reason: OVERLAID_FILES[relPath],
      };
    } else {
      copyFileSync(srcPath, dstPath);
      mirroredFiles[relPath] = sha256File(dstPath);
    }
  }
}

for (const relFile of MIRRORED_ROOT_FILES) {
  const srcPath = path.join(fromDir, relFile);
  if (!existsSync(srcPath)) continue;
  const dstPath = path.join(TARGET_CLI_DIR, relFile);
  copyFileSync(srcPath, dstPath);
  mirroredFiles[relFile] = sha256File(dstPath);
}

const upstreamReadmePath = path.join(fromDir, "README.md");
if (existsSync(upstreamReadmePath)) {
  const readme = buildMirrorReadme(readFileSync(upstreamReadmePath, "utf8"));
  writeFileSync(path.join(TARGET_CLI_DIR, "README.md"), readme, "utf8");
}

for (const relPath of LOCAL_EXTENSION_FILES) {
  const fullPath = path.join(TARGET_CLI_DIR, relPath);
  if (!existsSync(fullPath)) {
    throw new Error(`Expected local extension file missing: packages/cli/${relPath}`);
  }
  localExtensions[relPath] = sha256File(fullPath);
}

const sortObject = (obj) => Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));

const manifest = {
  repository: CANONICAL_REPOSITORY,
  revision,
  files: sortObject(mirroredFiles),
  overlaidFiles: sortObject(overlaidFiles),
  localExtensions: sortObject(localExtensions),
};

writeFileSync(PROVENANCE_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(
  `Synced ${Object.keys(manifest.files).length} canonical files (+${Object.keys(manifest.overlaidFiles).length} overlay, +${Object.keys(manifest.localExtensions).length} local) from ${fromDir} (${revision})`,
);
