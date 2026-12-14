// SPDX-License-Identifier: AGPL-3.0-only
// Node/TypeScript bridge for `@qa-army/hermes`: spawns `soldier_brain.py` inside a scrubbed,
// device-credential-free environment, preloads Persona `SOUL.md` + declarative `skills/` packs,
// and enforces the mandatory session-start Memory read & session-end Memory receipt contract.

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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
  /QA_ARMY_API_KEY/i,
  /QA_ARMY_ACCESS_TOKEN/i,
  /OPENAI_API_KEY/i,
  /ANTHROPIC_API_KEY/i,
  /AWS_SECRET_ACCESS_KEY/i,
  /AWS_SESSION_TOKEN/i,
  /GITHUB_TOKEN/i,
  /TEMPORAL_API_KEY/i,
  /NANGO_SECRET_KEY/i,
  /STRIPE_SECRET_KEY/i,
  /PRIVATE_KEY/i,
];

const SECRET_VALUE_PATTERNS = [
  /bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@/gi,
  /wss?:\/\/[^\s"']+[?&](?:token|jwt|key)=[^\s"'&]+/gi,
  /(?:api[_-]?key|access[_-]?token|password|secret|auth[_-]?token)["']?\s*[:=]\s*["']?[^\s"']{6,}/gi,
];

/**
 * Redacts credential-like strings before logging or persisting diagnostics.
 */
export function scrubSecretText(input) {
  let out = String(input ?? "");
  for (const re of SECRET_VALUE_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}

/**
 * Throws when credential-like material appears inside Memory text, skill proposals, or receipts.
 */
export function assertNoSecretsInText(input, label = "memory payload") {
  const text = String(input ?? "");
  for (const re of SECRET_VALUE_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(text)) {
      throw new Error(`Refusing credential-like value in ${label}.`);
    }
  }
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalValue(value[key])]),
    );
  }
  return value;
}

/**
 * Computes the deterministic SHA-256 digest pinning Project Memory and eligible-skills into RunContext.
 */
export function computeRunContextDigest({ workspaceId, projectId, approvedMemory = [], eligibleSkills = [] }) {
  const canonicalPayload = JSON.stringify(
    canonicalValue({
      workspaceId,
      projectId,
      memoryRevisions: approvedMemory.map((m) => ({ id: String(m.id), revision: Number(m.revision) })),
      skillRevisions: eligibleSkills.map((s) => ({ id: String(s.id), revision: Number(s.revision) })),
      approvedMemory,
      eligibleSkills,
    }),
  );
  return createHash("sha256").update(canonicalPayload).digest("hex");
}

/**
 * Validates and pins approved Project Memory facts and eligible-skills into an immutable RunContext snapshot.
 */
export function buildSessionRunContext({
  workspaceId,
  projectId,
  approvedMemory = [],
  eligibleSkills = [],
  readAt = new Date().toISOString(),
}) {
  if (!workspaceId || !projectId) {
    throw new Error("buildSessionRunContext requires workspaceId and projectId.");
  }
  for (const [idx, item] of approvedMemory.entries()) {
    if (!item || item.state !== "approved" || item.kind === "hermes_skill") {
      throw new Error(`approvedMemory[${idx}] must be an approved Project Memory fact.`);
    }
    assertNoSecretsInText(item.text ?? item.body ?? "", `approvedMemory[${idx}]`);
  }
  for (const [idx, skill] of eligibleSkills.entries()) {
    if (!skill || skill.state !== "approved" || skill.kind !== "hermes_skill") {
      throw new Error(`eligibleSkills[${idx}] must be an approved hermes_skill.`);
    }
    assertNoSecretsInText(skill.text ?? "", `eligibleSkills[${idx}]`);
  }
  const memoryRevisions = approvedMemory.map((m) => ({ id: String(m.id), revision: Number(m.revision) }));
  const skillRevisions = eligibleSkills.map((s) => ({ id: String(s.id), revision: Number(s.revision) }));
  const contextDigest = computeRunContextDigest({
    workspaceId,
    projectId,
    approvedMemory,
    eligibleSkills,
  });
  return {
    schema: "qa.hermes-run-context.v1",
    workspaceId,
    projectId,
    readAt,
    memoryRevisions,
    skillRevisions,
    contextDigest,
    approvedMemory,
    eligibleSkills,
  };
}

/**
 * Mandatory session-start read: fetches latest approved Project Memory facts and `eligible-skills`
 * from the QA.army API and pins them into RunContext.
 */
export async function readSessionMemoryContext({ apiBase, workspaceId, projectId, fetcher = fetch }) {
  if (!apiBase || !workspaceId || !projectId) {
    throw new Error("readSessionMemoryContext requires apiBase, workspaceId, and projectId.");
  }
  const base = `${String(apiBase).replace(/\/$/, "")}/v1/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}`;
  const [factsRes, skillsRes] = await Promise.all([
    fetcher(`${base}/memory/eligible-facts`, { headers: { accept: "application/json" } }),
    fetcher(`${base}/memory/eligible-skills`, { headers: { accept: "application/json" } }),
  ]);
  if (!factsRes.ok) {
    throw new Error(`Session-start memory read failed (${factsRes.status}) on eligible-facts.`);
  }
  if (!skillsRes.ok) {
    throw new Error(`Session-start memory read failed (${skillsRes.status}) on eligible-skills.`);
  }
  const [approvedMemory, eligibleSkills] = await Promise.all([factsRes.json(), skillsRes.json()]);
  return buildSessionRunContext({
    workspaceId,
    projectId,
    approvedMemory: Array.isArray(approvedMemory) ? approvedMemory : [],
    eligibleSkills: Array.isArray(eligibleSkills) ? eligibleSkills : [],
  });
}

/**
 * Mandatory session-end update: commits `skill_proposal`, `observation`, or explicit `no_new_memory`
 * receipt via the QA.army API after verifying secret hygiene.
 */
export async function commitSessionMemoryReceipt({
  apiBase,
  workspaceId,
  projectId,
  runId,
  receipt,
  proposalId,
  fetcher = fetch,
}) {
  if (!receipt || receipt.schema !== "qa.hermes-memory-receipt.v1") {
    throw new Error("commitSessionMemoryReceipt requires a valid qa.hermes-memory-receipt.v1.");
  }
  assertNoSecretsInText(receipt.rationale, "memoryReceipt.rationale");
  if (receipt.mode === "no_new_memory") {
    return { committed: true, mode: "no_new_memory", receipt };
  }
  if (!receipt.proposal?.title || !receipt.proposal?.body) {
    throw new Error(`memoryReceipt mode=${receipt.mode} requires proposal.title and proposal.body.`);
  }
  assertNoSecretsInText(receipt.proposal.title, "memoryReceipt.proposal.title");
  assertNoSecretsInText(receipt.proposal.body, "memoryReceipt.proposal.body");

  if (receipt.mode === "skill_proposal") {
    if (!apiBase || !workspaceId || !projectId || !runId || !proposalId) {
      throw new Error("skill_proposal commit requires apiBase, workspaceId, projectId, runId, and proposalId.");
    }
    const base = `${String(apiBase).replace(/\/$/, "")}/v1/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}`;
    const res = await fetcher(`${base}/memory/skill-proposals`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: proposalId,
        runId,
        text: `${receipt.proposal.title}: ${receipt.proposal.body}`,
      }),
    });
    if (!res.ok) {
      throw new Error(`Failed to persist skill proposal (${res.status}).`);
    }
    return { committed: true, mode: "skill_proposal", memory: await res.json(), receipt };
  }

  return { committed: true, mode: "observation", requiresSourceGrounding: true, receipt };
}

/**
 * Produces a scrubbed environment for a Hermes subprocess, stripping all device/provider/DB/API secrets.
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
 * Executes one bounded Hermes Soldier turn in a fresh Python subprocess, enforcing:
 *   1. Mandatory session-start read of approved Project Memory + `eligible-skills` pinned into `RunContext`,
 *   2. Mandatory session-end `qa.hermes-memory-receipt.v1` (`observation` | `skill_proposal` | `no_new_memory`),
 *   3. Strict secret scrubbing of env vars, memory inputs, and proposals.
 */
export async function runHermesTurn(input, options = {}) {
  if (!input || !input.sessionId) {
    throw new Error("runHermesTurn requires sessionId.");
  }
  let runContext = input.runContext;
  if (!runContext && options.fetchSessionContext) {
    runContext = await readSessionMemoryContext({
      apiBase: input.apiBase,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      fetcher: options.fetcher,
    });
  }
  if (!runContext) {
    throw new Error("runHermesTurn requires a pinned session-start runContext.");
  }
  const verifiedContext = buildSessionRunContext({
    workspaceId: runContext.workspaceId,
    projectId: runContext.projectId,
    approvedMemory: input.approvedMemory ?? runContext.approvedMemory ?? [],
    eligibleSkills: input.eligibleSkills ?? runContext.eligibleSkills ?? [],
    readAt: runContext.readAt,
  });
  if (runContext.contextDigest && runContext.contextDigest !== verifiedContext.contextDigest) {
    throw new Error("runContext.contextDigest mismatch against pinned Memory and eligible-skills.");
  }
  if (!input.memoryReceipt) {
    throw new Error("runHermesTurn requires an explicit session-end memoryReceipt.");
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
        rejectPromise(new Error(`Hermes turn failed (exit ${code}): ${scrubSecretText(stderr.trim()).slice(-400)}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        const receipt = parsed?.memoryReceipt;
        if (
          !receipt ||
          receipt.schema !== "qa.hermes-memory-receipt.v1" ||
          receipt.runContextDigest !== verifiedContext.contextDigest
        ) {
          rejectPromise(new Error("Hermes turn exited without a valid qa.hermes-memory-receipt.v1 bound to RunContext."));
          return;
        }
        resolvePromise(parsed);
      } catch (err) {
        rejectPromise(new Error(`Invalid Hermes JSON output: ${err.message}`));
      }
    });

    child.stdin.end(
      JSON.stringify({
        ...input,
        runContext: verifiedContext,
        approvedMemory: verifiedContext.approvedMemory,
        eligibleSkills: verifiedContext.eligibleSkills,
        repoRoot,
      }),
    );
  });
}

/**
 * Probes local macOS Hermes CLI and Python sandbox readiness without exposing secrets.
 */
export async function probeHermesMacosHost({
  execFileFn = execFileAsync,
  hermesBin = process.env.HERMES_BIN || "hermes",
  pythonBin = process.env.HERMES_PYTHON || "python3",
  env = process.env,
} = {}) {
  const scrubbedEnv = scrubHermesEnv(env);
  const startedAt = performance.now();
  let cliVersion = null;
  let cliReady = false;
  try {
    const { stdout } = await execFileFn(hermesBin, ["--version"], {
      env: scrubbedEnv,
      timeout: 5000,
    });
    cliVersion = scrubSecretText(String(stdout ?? "").trim().split("\n")[0] || "unknown");
    cliReady = cliVersion.length > 0;
  } catch {
    cliReady = false;
  }
  const pythonStartedAt = performance.now();
  let pythonVersion = null;
  let pythonReady = false;
  try {
    const { stdout } = await execFileFn(pythonBin, ["--version"], {
      env: scrubbedEnv,
      timeout: 5000,
    });
    pythonVersion = String(stdout ?? "").trim();
    pythonReady = pythonVersion.length > 0;
  } catch {
    pythonReady = false;
  }
  return {
    platform: process.platform,
    arch: process.arch,
    appleSilicon: process.platform === "darwin" && process.arch === "arm64",
    cliReady,
    cliVersion,
    cliProbeMs: Math.round((pythonStartedAt - startedAt) * 100) / 100,
    pythonReady,
    pythonVersion,
    totalProbeMs: Math.round((performance.now() - startedAt) * 100) / 100,
  };
}

/**
 * Runs a macOS (`desktop-macos-arm64`) or custom desktop Hermes session inside a scrubbed
 * subprocess, pinning desktop target metadata cleanly without ever admitting credentials.
 */
export async function runMacosHermesSession(input, options = {}) {
  const targetProfile = input?.targetProfile ?? "desktop-macos-arm64";
  if (!["desktop-macos-arm64", "desktop-linux-1440x900"].includes(targetProfile)) {
    throw new Error(`Unsupported desktop targetProfile for Hermes session: ${targetProfile}`);
  }
  const bundleId = input?.bundleId ? String(input.bundleId).trim() : undefined;
  if (bundleId && !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}$/.test(bundleId)) {
    throw new Error("Invalid desktop bundleId.");
  }
  const desktopGuidance = [
    `Target profile: ${targetProfile}.`,
    bundleId ? `App bundle: ${bundleId}.` : null,
    input?.desktopGuidance ? String(input.desktopGuidance).trim() : null,
  ]
    .filter(Boolean)
    .join(" ");
  assertNoSecretsInText(desktopGuidance, "desktopGuidance");

  const startedAt = performance.now();
  const basePersonaSoul = String(input?.personaSoul ?? "Verify desktop user journeys with clear screenshot and replay evidence.").trim();
  const result = await runHermesTurn(
    {
      ...input,
      personaSoul: `${basePersonaSoul}\n${desktopGuidance}`,
    },
    options,
  );
  const turnDurationMs = Math.round((performance.now() - startedAt) * 100) / 100;
  return {
    ...result,
    targetProfile,
    ...(bundleId ? { bundleId } : {}),
    telemetry: {
      turnDurationMs,
    },
  };
}
