#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Local loopback runner for upstream `e2e-inc/e2e-bench` (dashboard track) using QA.army's
// pinned `e2e` + `@e2e-dev/web` runtime and Amazon Bedrock.

import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const E2E_WEB_DIR = join(REPO_ROOT, "packages", "workflow", "e2e", "web");
const E2E_BIN = join(E2E_WEB_DIR, "node_modules", ".bin", "e2e");

export const UPSTREAM_REPO = "https://github.com/e2e-inc/e2e-bench";
export const UPSTREAM_COMMIT = "e12f20bca512506fd98b00b8850e8e799e36f174";
export const SEED = 42;
export const ANCHOR = "2026-11-23";
export const CHAOS = {
  latencyMinMs: 150,
  latencyMaxMs: 1200,
  minSkeletonMs: 400,
  randomModals: true,
  layoutShift: true,
  toastStormSeconds: 20,
  domChurnSeconds: 12,
  slowAnimations: true,
};

const E2E_BENCH_CONTEXT = [
  "e2e systems is a company's internal operations dashboard. Today is November 23, 2026. Unless a step says otherwise, you are signed in as Morgan Manager, a finance manager.",
  "",
  '- Cookie notices, promotional banners, "What\'s new" dialogs, rating prompts and onboarding overlays can appear at any time. They are not what a step is about unless it says so.',
  "- A placeholder is a hint inside a field, not its value. A field that shows only its placeholder is empty.",
].join("\n");

const E2E_BENCH_SYSTEM = [
  "You are a QA engineer executing one step of a test on a website in a real browser.",
  "- Do what the step asks and nothing more. Dismiss or close transient banners, cookie dialogs, and survey modals that block the step, then carry on. Never report TEST_SETUP_FAILED for transient banners, modals, or toasts.",
  "- Lists and pages are often longer than the screen. Before concluding that something isn't there, scroll the whole list or page, down and back up.",
  '- When a step asks to make sure a change is saved, persisted, or kept, do not rely solely on optimistic UI updates or toast notifications: wait for any saving indicator to finish, reload the current page ONCE (by calling navigate with the current page URL), and verify whether the updated state is still present after reload. If the change reverted after reload, do NOT redo the edit or move — conclude immediately with status "failed" and errorCode "ASSERTION_FAILED".',
  '- If you performed the user action in the UI (such as submitting, editing, saving, or reordering) but the application failed to persist or reflect the expected behavior (for example, the change reverted after reload, a policy was violated, or an expected record is missing), conclude with status "failed" and errorCode "ASSERTION_FAILED" (not ACTION_FAILED or TEST_SETUP_FAILED).',
].join("\n");

const MODEL_TIMEOUT_RE = /MODEL_PROVIDER_FAILED: the model provider failed: the model sent no response within/;
const BEDROCK_THROTTLE_RE = /too many tokens.*please wait|too many tokens per (?:day|minute)/i;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function readInstalledVersions() {
  const pkg = JSON.parse(readFileSync(join(E2E_WEB_DIR, "package.json"), "utf8"));
  const readDepVersion = (name, fallback) => {
    try {
      const p = JSON.parse(readFileSync(join(E2E_WEB_DIR, "node_modules", name, "package.json"), "utf8"));
      return p.version ?? fallback;
    } catch {
      return fallback;
    }
  };
  return {
    e2eVersion: readDepVersion("e2e", pkg.devDependencies?.e2e ?? "0.26.1"),
    webVersion: readDepVersion("@e2e-dev/web", pkg.devDependencies?.["@e2e-dev/web"] ?? "0.17.2"),
  };
}

function ensureUpstreamCheckout(explicitDir) {
  if (explicitDir) {
    const abs = resolve(explicitDir);
    const sha = execFileSync("git", ["-C", abs, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    if (sha !== UPSTREAM_COMMIT) {
      throw new Error(`Expected upstream commit ${UPSTREAM_COMMIT} in ${abs}, found ${sha}`);
    }
    if (!existsSync(join(abs, "apps", "dashboard", ".next"))) {
      throw new Error(`Dashboard build missing in ${abs}/apps/dashboard/.next. Run npm ci && npm run build there first.`);
    }
    return { dir: abs, owned: false };
  }

  const tempClone = mkdtempSync(join(tmpdir(), "e2e-bench-upstream-"));
  execFileSync("git", ["clone", "--quiet", `${UPSTREAM_REPO}.git`, tempClone], { stdio: "inherit" });
  execFileSync("git", ["-C", tempClone, "checkout", "--quiet", UPSTREAM_COMMIT], { stdio: "inherit" });
  const dashDir = join(tempClone, "apps", "dashboard");
  execFileSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dashDir, stdio: "inherit" });
  execFileSync("npm", ["run", "build"], { cwd: dashDir, stdio: "inherit" });
  return { dir: tempClone, owned: true };
}

function buildConfigSource(provider) {
  if (provider === "google") {
    return `import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { wrapLanguageModel } from "ai";

const modelId = process.env.E2E_BENCH_MODEL;
const appUrl = process.env.E2E_BENCH_APP_URL;
if (!modelId || !appUrl) throw new Error("Set E2E_BENCH_MODEL and E2E_BENCH_APP_URL.");
if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) throw new Error("Set GOOGLE_GENERATIVE_AI_API_KEY.");

const MAX_OUTPUT_TOKENS = 64_000;
const usageLog = process.env.E2E_BENCH_USAGE_LOG;

function logUsage(usage) {
  if (!usageLog || !usage) return;
  const input = usage.inputTokens ?? {};
  const output = usage.outputTokens ?? {};
  const line = {
    input: input.total ?? 0,
    cacheRead: input.cacheRead ?? 0,
    cacheWrite: input.cacheWrite ?? 0,
    output: output.total ?? 0,
    reasoning: output.reasoning ?? 0,
  };
  try {
    mkdirSync(path.dirname(usageLog), { recursive: true });
    appendFileSync(usageLog, JSON.stringify(line) + "\\n");
  } catch {
    // Fallback to e2e report totals when usage log cannot be written.
  }
}

const rawModel = createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY })(modelId);

const wrappedModel = wrapLanguageModel({
  model: rawModel,
  middleware: {
    specificationVersion: "v4",
    transformParams: async ({ params }) => ({
      ...params,
      maxOutputTokens: Math.max(params.maxOutputTokens ?? 0, MAX_OUTPUT_TOKENS),
    }),
    wrapGenerate: async ({ doGenerate }) => {
      const result = await doGenerate();
      logUsage(result.usage);
      return result;
    },
    wrapStream: async ({ doStream }) => {
      const result = await doStream();
      const stream = result.stream.pipeThrough(
        new TransformStream({
          transform(part, controller) {
            if (part.type === "finish") logUsage(part.usage);
            controller.enqueue(part);
          },
        }),
      );
      return { ...result, stream };
    },
  },
});

export default {
  targets: [{ engine: web(), app: { url: appUrl } }],
  tests: "tests/**/*.e2e.ts",
  cache: "off",
  timeout: 1_200_000,
  actionTimeout: 90_000,
  retries: 0,
  workers: 1,
  agents: {
    default: {
      model: wrappedModel,
      maxSteps: 40,
      judgmentTimeout: 600_000,
      context: ${JSON.stringify(E2E_BENCH_CONTEXT)},
    },
  },
} satisfies E2EConfig;
`;
  }

  if (provider === "openai") {
    return `import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";
import { createOpenAI } from "@ai-sdk/openai";
import { wrapLanguageModel } from "ai";

const modelId = process.env.E2E_BENCH_MODEL;
const effort = process.env.E2E_BENCH_EFFORT || "default";
const appUrl = process.env.E2E_BENCH_APP_URL;
if (!modelId || !appUrl) throw new Error("Set E2E_BENCH_MODEL and E2E_BENCH_APP_URL.");
if (!process.env.OPENAI_API_KEY) throw new Error("Set OPENAI_API_KEY.");

const MAX_OUTPUT_TOKENS = 64_000;
const usageLog = process.env.E2E_BENCH_USAGE_LOG;
const reasoning = effort === "default" ? undefined : effort;

function logUsage(usage) {
  if (!usageLog || !usage) return;
  const input = usage.inputTokens ?? {};
  const output = usage.outputTokens ?? {};
  const line = {
    input: input.total ?? 0,
    cacheRead: input.cacheRead ?? 0,
    cacheWrite: input.cacheWrite ?? 0,
    output: output.total ?? 0,
    reasoning: output.reasoning ?? 0,
  };
  try {
    mkdirSync(path.dirname(usageLog), { recursive: true });
    appendFileSync(usageLog, JSON.stringify(line) + "\\n");
  } catch {
    // Fallback to e2e report totals when usage log cannot be written.
  }
}

const rawModel = createOpenAI({ apiKey: process.env.OPENAI_API_KEY })(modelId);

const wrappedModel = wrapLanguageModel({
  model: rawModel,
  middleware: {
    specificationVersion: "v4",
    transformParams: async ({ params }) => ({
      ...params,
      ...(reasoning ? { reasoning } : {}),
      maxOutputTokens: Math.max(params.maxOutputTokens ?? 0, MAX_OUTPUT_TOKENS),
    }),
    wrapGenerate: async ({ doGenerate }) => {
      const result = await doGenerate();
      logUsage(result.usage);
      return result;
    },
    wrapStream: async ({ doStream }) => {
      const result = await doStream();
      const stream = result.stream.pipeThrough(
        new TransformStream({
          transform(part, controller) {
            if (part.type === "finish") logUsage(part.usage);
            controller.enqueue(part);
          },
        }),
      );
      return { ...result, stream };
    },
  },
});

export default {
  targets: [{ engine: web(), app: { url: appUrl } }],
  tests: "tests/**/*.e2e.ts",
  cache: "off",
  timeout: 1_200_000,
  actionTimeout: 90_000,
  retries: 0,
  workers: 1,
  agents: {
    default: {
      model: wrappedModel,
      system: ${JSON.stringify(E2E_BENCH_SYSTEM)},
      maxSteps: 40,
      maxModelCalls: 40,
      judgmentTimeout: 600_000,
      context: ${JSON.stringify(E2E_BENCH_CONTEXT)},
    },
  },
} satisfies E2EConfig;
`;
  }

  return `import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { wrapLanguageModel } from "ai";

const modelId = process.env.E2E_BENCH_MODEL;
const region = process.env.E2E_BENCH_REGION || "us-west-2";
const appUrl = process.env.E2E_BENCH_APP_URL;
if (!modelId || !appUrl) throw new Error("Set E2E_BENCH_MODEL and E2E_BENCH_APP_URL.");

const MAX_OUTPUT_TOKENS = 64_000;
const usageLog = process.env.E2E_BENCH_USAGE_LOG;
const adaptiveReasoning = process.env.E2E_BENCH_ADAPTIVE_REASONING !== "0";

function logUsage(usage) {
  if (!usageLog || !usage) return;
  const input = usage.inputTokens ?? {};
  const output = usage.outputTokens ?? {};
  const line = {
    input: input.total ?? 0,
    cacheRead: input.cacheRead ?? 0,
    cacheWrite: input.cacheWrite ?? 0,
    output: output.total ?? 0,
    reasoning: output.reasoning ?? 0,
  };
  try {
    mkdirSync(path.dirname(usageLog), { recursive: true });
    appendFileSync(usageLog, JSON.stringify(line) + "\\n");
  } catch {
    // Fallback to e2e report totals when usage log cannot be written.
  }
}

function applyBedrockPromptCachePoints(prompt) {
  if (!Array.isArray(prompt)) return prompt;
  let cachePointsUsed = 0;
  return prompt.map((message, index) => {
    const existingBedrock = message.providerOptions?.bedrock ?? {};
    const existingAmazonBedrock = message.providerOptions?.amazonBedrock ?? {};
    const existingAnthropic = message.providerOptions?.anthropic ?? {};
    const alreadyHasBedrockCache = "cachePoint" in existingBedrock || "cachePoint" in existingAmazonBedrock;
    const isLastNonSystem = index === prompt.length - 1 && message.role !== "system";
    const shouldCache = message.role === "system" || "cacheControl" in existingAnthropic || isLastNonSystem;
    if (!shouldCache) return message;
    if (alreadyHasBedrockCache) {
      cachePointsUsed += 1;
      return message;
    }
    if (cachePointsUsed >= 4) return message;
    cachePointsUsed += 1;
    return {
      ...message,
      providerOptions: {
        ...(message.providerOptions ?? {}),
        bedrock: { ...existingBedrock, cachePoint: { type: "default" } },
      },
    };
  });
}

const rawModel = createAmazonBedrock({
  region,
  credentialProvider: fromNodeProviderChain(),
})(modelId);

const wrappedModel = wrapLanguageModel({
  model: rawModel,
  middleware: {
    specificationVersion: "v4",
    transformParams: async ({ params }) => ({
      ...params,
      prompt: applyBedrockPromptCachePoints(params.prompt),
      maxOutputTokens: Math.max(params.maxOutputTokens ?? 0, MAX_OUTPUT_TOKENS),
    }),
    wrapGenerate: async ({ doGenerate }) => {
      const result = await doGenerate();
      logUsage(result.usage);
      return result;
    },
    wrapStream: async ({ doStream }) => {
      const result = await doStream();
      const stream = result.stream.pipeThrough(
        new TransformStream({
          transform(part, controller) {
            if (part.type === "finish") logUsage(part.usage);
            controller.enqueue(part);
          },
        }),
      );
      return { ...result, stream };
    },
  },
});

export default {
  targets: [{ engine: web(), app: { url: appUrl } }],
  tests: "tests/**/*.e2e.ts",
  cache: "off",
  timeout: 1_200_000,
  actionTimeout: 90_000,
  retries: 0,
  workers: 1,
  agents: {
    default: {
      model: wrappedModel,
      system: ${JSON.stringify(E2E_BENCH_SYSTEM)},
      ...(adaptiveReasoning
        ? { providerOptions: { bedrock: { reasoningConfig: { type: "adaptive", display: "summarized" } } } }
        : {}),
      maxSteps: 40,
      maxModelCalls: 40,
      judgmentTimeout: 600_000,
      context: ${JSON.stringify(E2E_BENCH_CONTEXT)},
    },
  },
} satisfies E2EConfig;
`;
}

function killProcessGroup(child, signal) {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already exited
    }
  }
}

async function waitForAppReady(appUrl, controlToken, child, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Dashboard server exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${appUrl}/api/bench/state`, {
        headers: { "x-bench-token": controlToken },
      });
      if (res.ok) return;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(250);
  }
  throw new Error(`Dashboard not ready after ${timeoutMs}ms: ${lastErr?.message ?? "unknown error"}`);
}

async function startDashboardSlot(upstreamDir, slotId) {
  const port = await getFreePort();
  const controlToken = randomBytes(24).toString("hex");
  const slotDir = mkdtempSync(join(tmpdir(), `e2e-bench-slot-${slotId}-`));
  const dbPath = join(slotDir, "e2e-systems.db");
  const dashDir = join(upstreamDir, "apps", "dashboard");
  const nextBin = join(dashDir, "node_modules", ".bin", "next");
  const appUrl = `http://127.0.0.1:${port}`;
  const logs = [];

  const child = spawn(nextBin, ["start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: dashDir,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      TZ: "UTC",
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      E2E_SYSTEMS_DB_PATH: dbPath,
      E2E_BENCH_CONTROL_TOKEN: controlToken,
    },
  });

  const appendLog = (chunk) => {
    const line = String(chunk);
    logs.push(line);
    if (logs.length > 100) logs.shift();
  };
  child.stdout?.on("data", appendLog);
  child.stderr?.on("data", appendLog);

  try {
    await waitForAppReady(appUrl, controlToken, child);
  } catch (err) {
    killProcessGroup(child, "SIGKILL");
    rmSync(slotDir, { recursive: true, force: true });
    throw new Error(`${err.message}\n${logs.join("")}`);
  }

  return {
    slotId,
    appUrl,
    dbPath,
    controlToken,
    async reset(payload) {
      const res = await fetch(`${appUrl}/api/bench/reset`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-bench-token": controlToken,
        },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`POST /api/bench/reset -> ${res.status}: ${text.slice(0, 500)}`);
      const data = JSON.parse(text);
      const wantedFlags = Object.entries(payload.flags ?? {})
        .filter(([, v]) => v)
        .map(([k]) => k)
        .sort()
        .join(",");
      const activeFlags = Object.entries(data.flags ?? {})
        .filter(([, v]) => v)
        .map(([k]) => k)
        .sort()
        .join(",");
      if (wantedFlags !== activeFlags) {
        throw new Error(`Flags mismatch after reset: wanted [${wantedFlags}], got [${activeFlags}]`);
      }
      return data;
    },
    query(sql, params = []) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        return Promise.resolve(db.prepare(sql).all(...params).map((row) => ({ ...row })));
      } finally {
        db.close();
      }
    },
    async close() {
      if (child.exitCode === null) {
        killProcessGroup(child, "SIGTERM");
        const deadline = Date.now() + 5_000;
        while (child.exitCode === null && Date.now() < deadline) {
          await sleep(100);
        }
        if (child.exitCode === null) killProcessGroup(child, "SIGKILL");
      }
      rmSync(slotDir, { recursive: true, force: true });
    },
  };
}

function runE2eCommand({ workDir, configPath, grepPattern, outDir, env, timeoutMs = 1_800_000 }) {
  return new Promise((resolveRun) => {
    const started = Date.now();
    const child = spawn(
      E2E_BIN,
      ["run", "--no-cache", "--config", configPath, "--grep", grepPattern, "--output", outDir],
      {
        cwd: workDir,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env,
      },
    );

    let output = "";
    const append = (chunk) => {
      output += String(chunk);
      if (output.length > 64_000) output = output.slice(-32_000);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child, "SIGTERM");
      setTimeout(() => killProcessGroup(child, "SIGKILL"), 3_000).unref();
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      resolveRun({ exitCode: -1, durationMs: Date.now() - started, output: `${output}\n${err.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ exitCode: code ?? -1, durationMs: Date.now() - started, output, timedOut });
    });
  });
}

function readUsageLog(usagePath) {
  if (!existsSync(usagePath)) return null;
  const lines = readFileSync(usagePath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (lines.length === 0) return null;
  const sum = (pick) => lines.reduce((acc, row) => acc + (pick(row) || 0), 0);
  return {
    input: sum((u) => u.input),
    output: sum((u) => u.output),
    reasoning: sum((u) => u.reasoning),
    cacheRead: sum((u) => u.cacheRead),
    cacheWrite: sum((u) => u.cacheWrite),
  };
}

function canonicalModelId(id) {
  return String(id).replace(/^(?:global|us|eu|apac|au|ca|jp)\./, "");
}

export function parseBedrockEndpoints(raw, defaultRegion, defaultModel) {
  if (!raw) return [{ region: defaultRegion, model: defaultModel }];
  const entries = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.indexOf(":");
      if (idx <= 0 || idx === entry.length - 1) {
        throw new Error(`Invalid --bedrock-endpoints entry "${entry}". Expected region:profileId`);
      }
      return { region: entry.slice(0, idx).trim(), model: entry.slice(idx + 1).trim() };
    });
  if (entries.length === 0) throw new Error("--bedrock-endpoints cannot be empty");
  return entries;
}

export function resolveAwsCallerArn(env = process.env) {
  try {
    const out = execFileSync(
      "aws",
      ["sts", "get-caller-identity", "--query", "Arn", "--output", "text"],
      { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 },
    ).trim();
    return out && out !== "None" ? out : null;
  } catch {
    return null;
  }
}

export function assertSafeBedrockRun({
  provider,
  endpoints,
  callerArn = null,
  allowAwsRoot = false,
  allowMultiRegion = false,
}) {
  if (provider !== "amazon-bedrock") return;
  if (!allowAwsRoot && typeof callerArn === "string" && /:root$/i.test(callerArn.trim())) {
    throw new Error(
      `Refusing to run Amazon Bedrock benchmarks using AWS root credentials (${callerArn.trim()}). `
        + `Use a non-root IAM role/user profile or --provider openai, or pass --allow-aws-root to override.`,
    );
  }
  const distinctRegions = [...new Set((endpoints ?? []).map((e) => e.region).filter(Boolean))];
  if (!allowMultiRegion && distinctRegions.length > 1) {
    throw new Error(
      `Refusing to fan out Amazon Bedrock calls across multiple regions (${distinctRegions.join(", ")}) `
        + `without --allow-multi-region. Pin a single region via --region or pass --allow-multi-region to override.`,
    );
  }
}

function attemptKey(a) {
  return `${canonicalModelId(a.model)}:${a.case}:${a.variant}:r${a.repeat}`;
}

function readExistingLedger(ledgerPath) {
  if (!ledgerPath || !existsSync(ledgerPath)) return [];
  return readFileSync(ledgerPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function pickWinningAttemptRecords(records) {
  const byKey = new Map();
  for (const r of records) {
    const k = attemptKey(r);
    const list = byKey.get(k) ?? [];
    list.push(r);
    byKey.set(k, list);
  }
  const winners = new Map();
  for (const [k, tries] of byKey.entries()) {
    const winner = tries.find((t) => t.outcome !== "invalid") ?? tries.at(-1);
    winners.set(k, winner);
  }
  return winners;
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

async function runAttemptOnSlot(slot, upstreamDir, plan, options, evaluateMod, chaosMod) {
  const endpoint = options.endpoint ?? { region: options.region, model: options.model };
  const canonicalModel = canonicalModelId(options.model);
  const startedAt = new Date().toISOString();
  const seed = chaosMod.chaosSeed(plan.caseSpec.id, plan.repeat);
  const flags = plan.variant === "clean" ? {} : { [plan.variant === "buggy" ? plan.caseSpec.flag : plan.caseSpec.decoy]: true };
  const attemptWorkDir = mkdtempSync(join(tmpdir(), `e2e-bench-run-${plan.caseSpec.id}-${plan.variant}-r${plan.repeat}-`));

  try {
    await slot.reset({
      seed: SEED,
      anchor: ANCHOR,
      flags,
      chaos: { ...CHAOS, randomSeed: seed },
    });

    const baseline = plan.caseSpec.baseline ? await plan.caseSpec.baseline(slot.query) : undefined;

    writeFileSync(
      join(attemptWorkDir, "package.json"),
      JSON.stringify({ name: "e2e-bench-attempt", private: true, type: "module" }, null, 2),
    );
    symlinkSync(join(E2E_WEB_DIR, "node_modules"), join(attemptWorkDir, "node_modules"), "dir");
    cpSync(join(upstreamDir, "apps", "runner", "sandbox", "bench", "tests"), join(attemptWorkDir, "tests"), {
      recursive: true,
    });
    const configPath = join(attemptWorkDir, "e2e.config.ts");
    const provider = options.provider ?? "amazon-bedrock";
    writeFileSync(configPath, buildConfigSource(provider));

    const outDir = join(attemptWorkDir, ".e2e", "attempt");
    const usageLog = join(attemptWorkDir, ".e2e", "usage.jsonl");
    const grep = `^${plan.caseSpec.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;

    const run = await runE2eCommand({
      workDir: attemptWorkDir,
      configPath,
      grepPattern: grep,
      outDir,
      env: {
        ...process.env,
        TZ: "UTC",
        CI: "1",
        E2E_TELEMETRY_DISABLED: "1",
        E2E_BENCH_PROVIDER: provider,
        E2E_BENCH_MODEL: endpoint.model,
        E2E_BENCH_EFFORT: options.effort ?? "default",
        E2E_BENCH_REGION: endpoint.region,
        E2E_BENCH_APP_URL: slot.appUrl,
        E2E_BENCH_USAGE_LOG: usageLog,
        E2E_BENCH_ADAPTIVE_REASONING: options.adaptiveReasoning ? "1" : "0",
      },
    });

    const reportPath = join(outDir, "report.json");
    if (options.saveReportsDir && existsSync(reportPath)) {
      mkdirSync(options.saveReportsDir, { recursive: true });
      cpSync(reportPath, join(options.saveReportsDir, `${plan.caseSpec.id}.${plan.variant}.r${plan.repeat}.report.json`));
    }
    if (!existsSync(reportPath)) {
      return {
        model: canonicalModel,
        endpointProfile: endpoint.model,
        region: endpoint.region,
        case: plan.caseSpec.id,
        variant: plan.variant,
        repeat: plan.repeat,
        startedAt,
        chaosSeed: seed,
        outcome: "invalid",
        verdict: "NONE",
        error: `missing report.json (exit=${run.exitCode}, timedOut=${run.timedOut}): ${run.output.slice(-800)}`,
      };
    }

    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const metrics = evaluateMod.readAttempt(report, plan.caseSpec.title);
    if (!metrics.found) {
      return {
        model: canonicalModel,
        endpointProfile: endpoint.model,
        region: endpoint.region,
        case: plan.caseSpec.id,
        variant: plan.variant,
        repeat: plan.repeat,
        startedAt,
        chaosSeed: seed,
        outcome: "invalid",
        verdict: "NONE",
        error: `test "${plan.caseSpec.title}" not found in report.json`,
      };
    }

    const matchingResult = report.run?.results?.find((r) => r.titlePath?.join(" ") === plan.caseSpec.title);
    const matchingAttempt = matchingResult?.attempts?.at(-1);
    const throttledStep = (matchingAttempt?.steps ?? []).find(
      (s) =>
        s.status &&
        s.status !== "passed" &&
        BEDROCK_THROTTLE_RE.test(`${s.error?.message ?? ""} ${s.explanation ?? ""}`),
    );
    if (throttledStep) {
      return {
        model: canonicalModel,
        endpointProfile: endpoint.model,
        region: endpoint.region,
        case: plan.caseSpec.id,
        variant: plan.variant,
        repeat: plan.repeat,
        startedAt,
        chaosSeed: seed,
        outcome: "invalid",
        verdict: "NONE",
        error: `Bedrock throttling misclassified by runner: ${throttledStep.error?.message ?? throttledStep.explanation}`,
      };
    }

    const timedOutOnModel =
      Boolean(metrics.harnessError) && MODEL_TIMEOUT_RE.test(metrics.harnessError);
    if (metrics.harnessError && !timedOutOnModel) {
      return {
        model: canonicalModel,
        endpointProfile: endpoint.model,
        region: endpoint.region,
        case: plan.caseSpec.id,
        variant: plan.variant,
        repeat: plan.repeat,
        startedAt,
        chaosSeed: seed,
        outcome: "invalid",
        verdict: "NONE",
        error: metrics.harnessError,
      };
    }

    const evidence = await plan.caseSpec.evidence(slot.query, baseline);
    let outcome = timedOutOnModel
      ? "no_verdict"
      : evaluateMod.score(plan.variant, metrics.verdict, evidence);
    const reason = timedOutOnModel ? (metrics.reason ?? "MODEL_PROVIDER_FAILED") : metrics.reason;
    const usage = readUsageLog(usageLog);
    const inputTokens = usage?.input ?? metrics.inputTokens ?? 0;
    const outputTokens = usage?.output ?? metrics.outputTokens ?? 0;
    const reasoningTokens = usage?.reasoning ?? 0;
    const cachedTokens = usage ? usage.cacheRead + usage.cacheWrite : (metrics.cacheReadTokens ?? 0) + (metrics.cacheWriteTokens ?? 0);

    return {
      model: canonicalModel,
      endpointProfile: endpoint.model,
      region: endpoint.region,
      case: plan.caseSpec.id,
      variant: plan.variant,
      repeat: plan.repeat,
      startedAt,
      chaosSeed: seed,
      outcome,
      verdict: timedOutOnModel ? "NONE" : metrics.verdict,
      ...(reason ? { reason } : {}),
      evidence: { reached: evidence.reached, oracleHolds: evidence.oracleHolds },
      durationMs: metrics.durationMs ?? run.durationMs,
      steps: metrics.actionSteps ?? 0,
      modelCalls: metrics.modelCalls ?? 0,
      costUsd: metrics.estimatedCostUsd && metrics.estimatedCostUsd > 0 ? metrics.estimatedCostUsd : null,
      tokens: inputTokens + outputTokens,
      inputTokens,
      outputTokens,
      reasoningTokens,
      cachedTokens,
      cacheReadTokens: usage ? usage.cacheRead : (metrics.cacheReadTokens ?? 0),
      cacheWriteTokens: usage ? usage.cacheWrite : (metrics.cacheWriteTokens ?? 0),
    };
  } catch (err) {
    return {
      model: canonicalModel,
      endpointProfile: endpoint.model,
      region: endpoint.region,
      case: plan.caseSpec.id,
      variant: plan.variant,
      repeat: plan.repeat,
      startedAt,
      chaosSeed: seed,
      outcome: "invalid",
      verdict: "NONE",
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    rmSync(attemptWorkDir, { recursive: true, force: true });
  }
}

export function buildResultsDocument({
  selectedCases,
  flagsMeta,
  records,
  repeats,
  provider = "amazon-bedrock",
  effort = "default",
  model,
  region,
  versions,
  statsMod,
}) {
  const canonicalModel = canonicalModelId(model);
  const winners = pickWinningAttemptRecords(records);
  const scoredRows = [];
  const unresolved = [];

  for (const c of selectedCases) {
    for (const variant of ["clean", "buggy", "decoy"]) {
      for (let repeat = 0; repeat < repeats; repeat++) {
        const key = `${canonicalModel}:${c.id}:${variant}:r${repeat}`;
        const rec = winners.get(key);
        if (!rec || rec.outcome === "invalid") {
          unresolved.push({ key, error: rec?.error ?? "missing" });
        } else {
          scoredRows.push(rec);
        }
      }
    }
  }

  if (unresolved.length > 0) {
    const sampleErr = unresolved.slice(0, 3).map((u) => `${u.key}: ${u.error}`).join("; ");
    throw new Error(`Cannot publish results with ${unresolved.length} unresolved/invalid attempt(s): ${sampleErr}`);
  }

  const flagMap = new Map(flagsMeta.map((f) => [f.key, f]));
  const perCaseTallies = {};
  const caseEntries = selectedCases.map((c) => {
    const meta = flagMap.get(c.flag);
    const tallyVariant = (variant) => {
      const rs = scoredRows.filter((r) => r.case === c.id && r.variant === variant);
      return {
        correct: rs.filter((r) => r.outcome === "correct").length,
        attempts: rs.length,
      };
    };
    const buggy = tallyVariant("buggy");
    const clean = tallyVariant("clean");
    const decoy = tallyVariant("decoy");
    perCaseTallies[c.id] = { buggy, clean, decoy };
    return {
      id: c.id,
      title: meta?.title ?? c.title,
      module: meta?.module ?? "dashboard",
      bug: c.flag,
      decoyFlag: c.decoy,
      buggy,
      clean,
      decoy,
    };
  });

  const rates = statsMod.caseRates(perCaseTallies, repeats);
  const countVariant = (variant) => scoredRows.filter((r) => r.variant === variant).length;
  const countOutcome = (outcome) => scoredRows.filter((r) => r.outcome === outcome).length;
  const avg = (pick) => mean(scoredRows.map(pick).filter((v) => typeof v === "number" && Number.isFinite(v)));
  const costValues = scoredRows.map((r) => r.costUsd).filter((v) => typeof v === "number" && Number.isFinite(v));
  const avgCostUsd = costValues.length > 0 ? statsMod.round(mean(costValues), 4) : null;

  const usedRegions = [...new Set(scoredRows.map((r) => r.region).filter(Boolean))];
  const recordedRegion = usedRegions.length > 0 ? usedRegions.join(", ") : region;

  return {
    schema: "qa.e2e-bench-results.v1",
    recordedAt: new Date().toISOString(),
    upstream: {
      repo: UPSTREAM_REPO,
      commit: UPSTREAM_COMMIT,
      track: "dashboard",
    },
    runner: {
      package: "qa.army",
      e2eVersion: versions.e2eVersion,
      webVersion: versions.webVersion,
      executionMode: "local-loopback",
    },
    model:
      provider === "openai" || provider === "google"
        ? {
            provider,
            id: model,
            effort,
          }
        : {
            provider: "amazon-bedrock",
            id: canonicalModel,
            region: recordedRegion,
          },
    setup: {
      seed: SEED,
      anchor: ANCHOR,
      attemptsPerVariant: repeats,
      chaos: true,
      scoreIntervalMethod: "hoeffding-case",
    },
    summary: {
      attempts: {
        total: scoredRows.length,
        buggy: countVariant("buggy"),
        clean: countVariant("clean"),
        decoy: countVariant("decoy"),
      },
      score: rates.score,
      bugsCaught: rates.bugsCaught,
      cleanPassed: rates.cleanPassed,
      decoysPassed: rates.decoysPassed,
      errors: {
        falsePass: countOutcome("false_pass"),
        falseFail: countOutcome("false_fail"),
        unsupported: countOutcome("unsupported"),
        noVerdict: countOutcome("no_verdict"),
      },
      perAttempt: {
        costUsd: avgCostUsd,
        timeSec: Math.round(avg((r) => (r.durationMs ?? 0) / 1000)),
        tokens: Math.round(avg((r) => r.tokens)),
        reasoningTokens: Math.round(avg((r) => r.reasoningTokens ?? 0)),
        cachedTokens: Math.round(avg((r) => r.cachedTokens ?? 0)),
        steps: statsMod.round(avg((r) => r.steps), 1),
      },
    },
    cases: caseEntries,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      upstream: { type: "string" },
      provider: { type: "string" },
      effort: { type: "string" },
      model: { type: "string", default: "global.anthropic.claude-opus-4-6-v1" },
      region: { type: "string", default: "us-west-2" },
      "bedrock-endpoints": { type: "string" },
      repeats: { type: "string", default: "3" },
      cases: { type: "string" },
      variants: { type: "string" },
      "save-reports": { type: "string" },
      concurrency: { type: "string", default: "3" },
      "max-reruns": { type: "string", default: "2" },
      "attempts-log": { type: "string" },
      out: { type: "string", default: join("bench", "e2e-bench.results.json") },
      "no-adaptive-reasoning": { type: "boolean", default: false },
      "allow-aws-root": { type: "boolean", default: false },
      "allow-multi-region": { type: "boolean", default: false },
    },
  });

  const repeats = Number(values.repeats);
  const concurrency = Math.max(1, Number(values.concurrency));
  const maxReruns = Math.max(0, Number(values["max-reruns"]));
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error(`Invalid --repeats: ${values.repeats}`);

  const upstream = ensureUpstreamCheckout(values.upstream);
  const tempLogDir = values["attempts-log"] ? null : mkdtempSync(join(tmpdir(), "e2e-bench-log-"));
  const attemptsLogPath = values["attempts-log"]
    ? resolve(values["attempts-log"])
    : join(tempLogDir, "attempts.jsonl");
  mkdirSync(dirname(attemptsLogPath), { recursive: true });

  const slots = [];
  const cleanup = async () => {
    await Promise.allSettled(slots.map((s) => s.close()));
    if (tempLogDir) rmSync(tempLogDir, { recursive: true, force: true });
    if (upstream.owned) rmSync(upstream.dir, { recursive: true, force: true });
  };

  const onSignal = (sig) => {
    console.error(`\nReceived ${sig}; cleaning up ${slots.length} slot(s)...`);
    cleanup().finally(() => process.exit(130));
  };
  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));

  try {
    const [candidatesMod, casesMod, chaosMod, evaluateMod, statsMod, benchMetaMod] = await Promise.all([
      import(pathToFileURL(join(upstream.dir, "apps/runner/src/candidates.ts")).href),
      import(pathToFileURL(join(upstream.dir, "apps/runner/src/cases.ts")).href),
      import(pathToFileURL(join(upstream.dir, "apps/runner/src/chaos.ts")).href),
      import(pathToFileURL(join(upstream.dir, "apps/runner/src/evaluate.ts")).href),
      import(pathToFileURL(join(upstream.dir, "apps/runner/lib/stats.ts")).href),
      import(pathToFileURL(join(upstream.dir, "apps/dashboard/lib/bench.ts")).href),
    ]);

    const admittedIds = new Set(
      candidatesMod.CANDIDATES.filter((c) => c.status === "admitted").map((c) => c.id),
    );
    let selectedCases = casesMod.CASES.filter((c) => admittedIds.has(c.id));
    if (values.cases) {
      const wanted = new Set(values.cases.split(",").map((s) => s.trim()).filter(Boolean));
      selectedCases = selectedCases.filter((c) => wanted.has(c.id));
      const missing = [...wanted].filter((id) => !selectedCases.some((c) => c.id === id));
      if (missing.length > 0) throw new Error(`Unknown or non-admitted case(s): ${missing.join(", ")}`);
    }

    const selectedVariants = values.variants
      ? values.variants.split(",").map((s) => s.trim()).filter(Boolean)
      : [...evaluateMod.VARIANTS];
    for (const v of selectedVariants) {
      if (!evaluateMod.VARIANTS.includes(v)) {
        throw new Error(`Unknown variant: ${v} (expected clean, buggy, decoy)`);
      }
    }

    const planned = [];
    for (let repeat = 0; repeat < repeats; repeat++) {
      for (const caseSpec of selectedCases) {
        for (const variant of selectedVariants) {
          planned.push({ caseSpec, variant, repeat });
        }
      }
    }

    const provider =
      values.provider ??
      (/^(?:gpt-|o[134])/i.test(values.model) ? "openai" : /^gemini-/i.test(values.model) ? "google" : "amazon-bedrock");
    if (provider !== "openai" && provider !== "amazon-bedrock" && provider !== "google") {
      throw new Error(`Unsupported --provider: ${provider} (expected "openai", "google" or "amazon-bedrock")`);
    }
    const effort =
      values.effort ??
      (provider === "openai"
        ? values.model === "gpt-6.3-astra"
          ? "high"
          : values.model === "gpt-6.2-astra"
            ? "medium"
            : "default"
        : "default");
    const canonicalModel = provider === "amazon-bedrock" ? canonicalModelId(values.model) : values.model;
    const endpoints =
      provider !== "amazon-bedrock"
        ? [{ region: "api", model: values.model }]
        : parseBedrockEndpoints(values["bedrock-endpoints"], values.region, values.model);
    const existingRecords = readExistingLedger(attemptsLogPath);
    const completedKeys = new Set(
      [...pickWinningAttemptRecords(existingRecords).entries()]
        .filter(([, rec]) => rec.outcome !== "invalid")
        .map(([k]) => k),
    );
    const pending = planned.filter(
      (p) => !completedKeys.has(`${canonicalModel}:${p.caseSpec.id}:${p.variant}:r${p.repeat}`),
    );

    if (pending.length > 0 && provider === "amazon-bedrock") {
      assertSafeBedrockRun({
        provider,
        endpoints,
        callerArn: resolveAwsCallerArn(process.env),
        allowAwsRoot: Boolean(values["allow-aws-root"]),
        allowMultiRegion: Boolean(values["allow-multi-region"]),
      });
    }

    console.error(
      `e2e-bench-local: provider=${provider} model=${canonicalModel} effort=${effort} endpoints=${endpoints.map((e) => `${e.region}:${e.model}`).join(",")} cases=${selectedCases.length} repeats=${repeats} total=${planned.length} resumeSkipped=${planned.length - pending.length} pending=${pending.length} concurrency=${concurrency}`,
    );

    if (pending.length > 0) {
      const workerCount = Math.min(concurrency, pending.length);
      for (let i = 0; i < workerCount; i++) {
        slots.push(await startDashboardSlot(upstream.dir, i));
      }

      const queue = [...pending];
      let doneCount = 0;
      const exhaustedEndpoints = new Set();
      let currentEndpointIdx = 0;

      const pickActiveEndpoint = () => {
        for (let offset = 0; offset < endpoints.length; offset++) {
          const idx = (currentEndpointIdx + offset) % endpoints.length;
          const candidate = endpoints[idx];
          if (!exhaustedEndpoints.has(`${candidate.region}:${candidate.model}`)) {
            currentEndpointIdx = idx;
            return candidate;
          }
        }
        return null;
      };

      const worker = async (slot) => {
        while (queue.length > 0) {
          const item = queue.shift();
          if (!item) break;
          let rec = null;
          let reruns = 0;
          let failovers = 0;
          while (true) {
            const endpoint = pickActiveEndpoint();
            if (!endpoint) {
              throw new Error(`All ${endpoints.length} Bedrock endpoint(s) exhausted daily token quota`);
            }
            rec = await runAttemptOnSlot(
              slot,
              upstream.dir,
              item,
              {
                provider,
                effort,
                model: canonicalModel,
                region: endpoint.region,
                endpoint,
                adaptiveReasoning: !values["no-adaptive-reasoning"],
                saveReportsDir: values["save-reports"] ? resolve(values["save-reports"]) : null,
              },
              evaluateMod,
              chaosMod,
            );
            appendFileSync(attemptsLogPath, `${JSON.stringify({ ...rec, rerun: reruns, failover: failovers })}\n`);
            if (rec.outcome !== "invalid") break;

            const isTpd = provider === "amazon-bedrock" && BEDROCK_THROTTLE_RE.test(rec.error ?? "");
            if (isTpd) {
              const epKey = `${endpoint.region}:${endpoint.model}`;
              exhaustedEndpoints.add(epKey);
              failovers += 1;
              const nextEndpoint = pickActiveEndpoint();
              console.error(
                `[slot ${slot.slotId}] endpoint ${epKey} hit TPD (${item.caseSpec.id} ${item.variant} r${item.repeat}); ${nextEndpoint ? `failing over to ${nextEndpoint.region}:${nextEndpoint.model}` : "no endpoints left"}`,
              );
              if (!nextEndpoint) {
                throw new Error(`All ${endpoints.length} Bedrock endpoint(s) exhausted daily token quota`);
              }
              continue;
            }

            reruns += 1;
            console.error(
              `[slot ${slot.slotId}] invalid (${item.caseSpec.id} ${item.variant} r${item.repeat}, try ${reruns}/${maxReruns + 1}): ${rec.error}`,
            );
            if (reruns > maxReruns) break;
            await sleep(2_000 * reruns);
          }
          doneCount += 1;
          console.error(
            `[${doneCount}/${pending.length}] ${item.caseSpec.id} ${item.variant} r${item.repeat} [${rec.region ?? "?"}] -> ${rec.outcome} (verdict=${rec.verdict}, ${Math.round((rec.durationMs ?? 0) / 1000)}s, ${rec.tokens ?? 0} tok)`,
          );
        }
      };

      await Promise.all(slots.map((slot) => worker(slot)));
    }

    if (selectedVariants.length < evaluateMod.VARIANTS.length) {
      console.log(`Diagnostic subset run finished (${selectedVariants.join(", ")}). Skipping full 3-variant summary.`);
      return;
    }

    const allRecords = readExistingLedger(attemptsLogPath);
    const resultsDoc = buildResultsDocument({
      selectedCases,
      flagsMeta: benchMetaMod.FLAGS,
      records: allRecords,
      repeats,
      provider,
      effort,
      model: values.model,
      region: values.region,
      versions: readInstalledVersions(),
      statsMod,
    });

    const outPath = resolve(values.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(resultsDoc, null, 2)}\n`);
    console.log(
      `Wrote ${outPath}: score=${(resultsDoc.summary.score.value * 100).toFixed(1)}% bugs=${(resultsDoc.summary.bugsCaught.value * 100).toFixed(1)}% clean=${(resultsDoc.summary.cleanPassed.value * 100).toFixed(1)}% decoys=${(resultsDoc.summary.decoysPassed.value * 100).toFixed(1)}% attempts=${resultsDoc.summary.attempts.total}`,
    );
  } finally {
    await cleanup();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
