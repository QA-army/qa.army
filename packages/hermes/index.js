// SPDX-License-Identifier: AGPL-3.0-only
// Node/TypeScript bridge for `@qa-army/hermes`: spawns `soldier_brain.py` inside a scrubbed,
// device-credential-free environment, preloads Persona `SOUL.md` + declarative `skills/` packs,
// and enforces the mandatory session-start Memory read & session-end Memory receipt contract.

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "../..");

const ALLOWED_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "QA_ARMY_API_URL",
  "HERMES_PYTHON",
]);

const FORBIDDEN_PATTERNS = [
  /HYPERBROWSER/i,
  /BROWSERSTACK/i,
  /APPETIZE/i,
  /TEST_ACCOUNT_PASSWORD/i,
  /VERCEL_AUTOMATION_BYPASS/i,
  /DATABASE_URL/i,
  /PGPASSWORD/i,
];

/**
 * Produces a scrubbed environment for a Hermes subprocess, stripping all device/provider/DB secrets.
 */
export function scrubHermesEnv(sourceEnv = process.env) {
  const clean = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (FORBIDDEN_PATTERNS.some((re) => re.test(key))) continue;
    if (ALLOWED_ENV_KEYS.has(key) || key.startsWith("AWS_CONTAINER_") || key.startsWith("AWS_WEB_IDENTITY_")) {
      clean[key] = value;
    }
  }
  return clean;
}

/**
 * Loads the declarative capability registry (`skills/registry.json`).
 */
export async function loadSkillRegistry(repoRoot = REPO_ROOT) {
  const raw = await readFile(join(repoRoot, "skills", "registry.json"), "utf8");
  return JSON.parse(raw);
}

/**
 * Executes one bounded Hermes Soldier turn in a fresh Python subprocess and verifies its
 * mandatory `qa.hermes-memory-receipt.v1` output.
 */
export async function runHermesTurn(input, options = {}) {
  if (!input || !input.sessionId) {
    throw new Error("runHermesTurn requires sessionId.");
  }
  const pythonBin = options.pythonBin ?? process.env.HERMES_PYTHON ?? "python3";
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const scriptPath = join(HERE, "soldier_brain.py");
  const env = scrubHermesEnv(options.env ?? process.env);

  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(pythonBin, [scriptPath], {
      cwd: repoRoot,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`Hermes turn failed (exit ${code}): ${stderr.trim().slice(0, 400)}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        if (!parsed?.memoryReceipt || parsed.memoryReceipt.schema !== "qa.hermes-memory-receipt.v1") {
          rejectPromise(new Error("Hermes turn exited without a valid qa.hermes-memory-receipt.v1."));
          return;
        }
        resolvePromise(parsed);
      } catch (err) {
        rejectPromise(new Error(`Invalid Hermes JSON output: ${err.message}`));
      }
    });

    child.stdin.end(JSON.stringify({ ...input, repoRoot }));
  });
}
