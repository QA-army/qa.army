// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

export class RunnerError extends Error {}

const versions = new Map([["e2e", "0.26.1"], ["midscene", "1.14.0"], ["hermes", "0.21.1"]]);
const capabilities = Object.freeze(["navigate", "assertText", "screenshot", "replay"]);
const targets = new Set(["web", "desktop"]);
const families = new Set([
  "qwen2.5-vl", "qwen3-vl", "qwen3", "qwen3.5", "qwen3.6", "doubao-vision", "doubao-seed",
  "gemini", "vlm-ui-tars", "vlm-ui-tars-doubao", "vlm-ui-tars-doubao-1.5", "glm-v", "auto-glm",
  "auto-glm-multilingual", "gpt-5", "gpt-6", "deepseek", "kimi", "kimi3", "xiaomi-mimo"
]);

export function getAdapter(name, target) {
  if (!targets.has(target) || !versions.has(name)) throw new RunnerError("Unsupported journey adapter or target.");
  return Object.freeze({ name, version: versions.get(name), target, capabilities });
}

export function getAdapterTaskQueue(name = "e2e", target = "web") {
  if (name === "midscene") return `tq-midscene-${target}`;
  if (name === "hermes") return `tq-hermes-${target}`;
  return `tq-e2e-${target}`;
}

export function readLocalModel(env = process.env) {
  const name = env.QA_ARMY_LOCAL_MODEL_NAME?.trim();
  const family = env.QA_ARMY_LOCAL_MODEL_FAMILY?.trim();
  if (!name || !families.has(family) || !URL.canParse(env.QA_ARMY_LOCAL_MODEL_URL ?? "")) return undefined;
  const url = new URL(env.QA_ARMY_LOCAL_MODEL_URL);
  if (!["127.0.0.1", "[::1]"].includes(url.hostname) || url.protocol !== "http:" ||
      url.username || url.password || url.search || url.hash) return undefined;
  return { baseUrl: url.href, name, family };
}

export function getConfiguredAdapters(env = process.env) {
  const adapters = [getAdapter("e2e", "web")];
  if (readLocalModel(env)) adapters.push(getAdapter("midscene", "web"));
  if (env.QA_ARMY_MACOS_HERMES_ENABLED === "1" || env.QA_ARMY_HERMES_RUNNER === "1") {
    adapters.push(getAdapter("hermes", "desktop"));
    adapters.push(getAdapter("e2e", "desktop"));
    if (readLocalModel(env)) adapters.push(getAdapter("midscene", "desktop"));
  }
  return adapters;
}

export function approvedUrl(input, origin) {
  const url = new URL(input);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.origin !== origin) {
    throw new RunnerError("URL outside the approved Project origin.");
  }
  if (/%(?:2f|5c|2e|25)/i.test(url.pathname)) throw new RunnerError("Ambiguously encoded candidate path.");
  return url.href;
}

export function candidateScope(previewUrl, origin) {
  const candidate = new URL(approvedUrl(previewUrl, origin));
  const base = candidate.pathname.endsWith("/") && !candidate.search && !candidate.hash;
  return {
    target(input) {
      const saved = new URL(approvedUrl(input, origin));
      if (!base) {
        if (saved.href !== candidate.href) throw new RunnerError("Test URL differs from the admitted candidate document.");
        return candidate.href;
      }
      // A saved project path is relative to the admitted build's route base.
      // Assign pathname (rather than resolving an untrusted relative URL) so
      // leading slashes cannot change authority or escape that base.
      if (!saved.pathname.startsWith(candidate.pathname)) saved.pathname = candidate.pathname + saved.pathname.slice(1);
      return saved.href;
    },
    permitsDocument(input) {
      const url = new URL(approvedUrl(input, origin));
      return base ? url.pathname.startsWith(candidate.pathname)
        : url.pathname === candidate.pathname && url.search === candidate.search;
    }
  };
}
