// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// `unbox-ai` compatible AI context & execution trace serializer with strict credential redaction.

const REDACT_RULES = [
  [/(authorization["']?\s*[:=]\s*["'])(?:(?:bearer|basic)\s+)?[^"']+/gi, "$1[REDACTED]"],
  [/(\bauthorization\s*[:=]\s*)(?:(?:bearer|basic)\s+)?(?!["']|\[REDACTED\])[^\s"',;)}\]]+/gi, "$1[REDACTED]"],
  [/\b(bearer|basic)\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]"],
  [/((?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|refresh[_-]?token|password|passwd|pwd|secret|credential|session[_-]?id)["']?\s*[:=]\s*["'])[^"']+/gi, "$1[REDACTED]"],
  [/(\b(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|refresh[_-]?token|password|passwd|pwd|secret|credential|session[_-]?id)\s*[:=]\s*)(?!["']|\[REDACTED\]|(?:true|false|null|undefined)\b)[^\s"',;&)}\]]+/gi, "$1[REDACTED]"],
  [/((?:wss?|https?):\/\/[^\s"']+[?&](?:token|jwt|key|api[_-]?key|access[_-]?token|x-amz-security-token|x-amz-credential)=)[^\s"'&]+/gi, "$1[REDACTED]"],
  [/(postgres(?:ql)?:\/\/[^:\s"']+:)(?:[^@\s"']+)(@)/gi, "$1[REDACTED]$2"],
  [/\bgithub_pat_[A-Za-z0-9_]{12,}\b/g, "[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g, "[REDACTED]"],
  [/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]"],
  [/\bsk_(?:live|test)_[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]"],
  [/\bph[cx]_[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, "[REDACTED]"],
];

export function redactTraceString(input) {
  let out = String(input ?? "");
  for (const [pattern, replacement] of REDACT_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Builds a deterministic, secret-scrubbed `unbox-ai` trace envelope (`qa.unbox-trace.v1`)
 * from an `e2e run` or `e2e explore` execution so the Run Page and coding agents can inspect
 * model turns, cache hits (0-LLM steps), tool calls, and token budgets visually.
 */
export function buildUnboxTrace({ runId, projectId, engine = "e2e", cacheHit = false, turns = [] }) {
  if (!runId || !projectId) {
    throw new Error("buildUnboxTrace requires runId and projectId.");
  }
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let modelCalls = 0;

  const sanitizedTurns = turns.map((turn, index) => {
    const inTok = Math.max(0, Number(turn.inputTokens ?? 0));
    const outTok = Math.max(0, Number(turn.outputTokens ?? 0));
    const cachedStep = Boolean(turn.fromCache);
    if (!cachedStep && (inTok > 0 || outTok > 0 || turn.model)) {
      modelCalls += 1;
    }
    totalInputTokens += inTok;
    totalOutputTokens += outTok;
    return {
      index,
      stepIndex: typeof turn.stepIndex === "number" ? turn.stepIndex : index,
      phase: turn.phase ?? "act",
      fromCache: cachedStep,
      model: turn.model ?? null,
      instruction: redactTraceString(turn.instruction ?? ""),
      observation: turn.observation ? redactTraceString(turn.observation) : null,
      toolCalls: Array.isArray(turn.toolCalls)
        ? turn.toolCalls.map((tc) => ({
            name: String(tc.name ?? "unknown"),
            args: redactTraceString(typeof tc.args === "string" ? tc.args : JSON.stringify(tc.args ?? {})),
            status: tc.status === "error" ? "error" : "ok",
          }))
        : [],
      screenshotEvidenceId: turn.screenshotEvidenceId ?? null,
      durationMs: Math.max(0, Number(turn.durationMs ?? 0)),
      inputTokens: inTok,
      outputTokens: outTok,
    };
  });

  return {
    schema: "qa.unbox-trace.v1",
    runId,
    projectId,
    engine,
    cacheHit,
    summary: {
      totalTurns: sanitizedTurns.length,
      cachedTurns: sanitizedTurns.filter((t) => t.fromCache).length,
      modelCalls,
      totalInputTokens,
      totalOutputTokens,
    },
    turns: sanitizedTurns,
  };
}
