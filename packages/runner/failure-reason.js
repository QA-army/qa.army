// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
//
// A short, redacted account of why a step errored, for the worker log and the step
// transcript. Walks the cause chain, keeps error names and messages only (no stacks),
// reduces URLs to origin and path, and removes credential-shaped values.

const limit = 400;

function redact(text) {
  return String(text)
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1")
    .replace(/\b(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, "$1")
    .replace(/\b(authorization|bearer|cookie|password|passwd|secret|token|api[_-]?key|session)(["']?\s*[:=]\s*|\s+)("[^"]*"|'[^']*'|\S+)/gi, "$1$2[redacted]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
}

export function failureReason(error) {
  const parts = [];
  const seen = new Set();
  for (let current = error; current && !seen.has(current) && parts.length < 4; current = current.cause) {
    seen.add(current);
    const name = current instanceof Error ? current.name : typeof current;
    const message = current instanceof Error ? current.message : String(current);
    parts.push(redact(name + ": " + message.split("\n")[0]));
  }
  const reason = parts.join(" <- ") || "Unknown error";
  return reason.length > limit ? reason.slice(0, limit - 1) + "…" : reason;
}
