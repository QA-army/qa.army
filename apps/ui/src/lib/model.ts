// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import type { Access, Run, RunEvent, Step } from "./api";

export type Tone = "neutral" | "progress" | "success" | "error" | "warning";
export interface Label { readonly text: string; readonly tone: Tone }

// Every state keeps its own words. Color is a supplement, never the only signal.
const runStates: Record<Run["state"], Label> = {
  queued: { text: "Queued", tone: "neutral" },
  running: { text: "Running", tone: "progress" },
  passed: { text: "Passed", tone: "success" },
  failed: { text: "Failed", tone: "error" },
  error: { text: "Errored", tone: "error" },
  cancelled: { text: "Cancelled", tone: "neutral" },
  unknown: { text: "Unknown", tone: "neutral" },
};
const stepStates: Record<Step["status"], Label> = {
  pending: { text: "Not run yet", tone: "neutral" },
  running: { text: "Running", tone: "progress" },
  passed: { text: "Passed", tone: "success" },
  failed: { text: "Failed", tone: "error" },
  error: { text: "Errored", tone: "error" },
  skipped: { text: "Skipped", tone: "neutral" },
  unknown: { text: "Unknown", tone: "neutral" },
};
const receiptStates: Record<Run["receiptState"], Label> = {
  pending: { text: "Pending", tone: "progress" },
  available: { text: "Available · not verified", tone: "neutral" },
  unavailable: { text: "Unavailable", tone: "neutral" },
  unknown: { text: "Unknown", tone: "neutral" },
};
const cleanupStates: Record<Run["cleanupState"], Label> = {
  pending: { text: "Pending", tone: "progress" },
  complete: { text: "Complete", tone: "success" },
  error: { text: "Failed", tone: "error" },
  unknown: { text: "Unknown", tone: "neutral" },
};

const lookup = <K extends string>(table: Record<K, Label>, key: string): Label =>
  Object.hasOwn(table, key) ? table[key as K] : { text: key ? `Unrecognized (${key})` : "Unknown", tone: "neutral" };

export const runLabel = (state: string) => lookup(runStates, state);
export const stepLabel = (status: string) => lookup(stepStates, status);
export const receiptLabel = (state: string) => lookup(receiptStates, state);
export const cleanupLabel = (state: string) => lookup(cleanupStates, state);

export const isTerminal = (state: Run["state"]) => state === "passed" || state === "failed" || state === "error" || state === "cancelled";

/**
 * A terminal verdict does not mean the Run page is finished: evidence, replay, receipt and
 * cleanup each settle on their own schedule, so the page keeps following until all do.
 */
export function isSettled(run: Run) {
  return isTerminal(run.state)
    && run.evidenceState !== "pending" && run.evidenceState !== "finalizing"
    && run.replayState !== "pending"
    && run.receiptState !== "pending"
    && run.cleanupState !== "pending";
}

export type AccessStatus =
  | { kind: "absent" }
  | { kind: "open"; url: string; expiresAt: Date | null }
  | { kind: "expired"; url: string; expiresAt: Date };

/** Availability of a live or replay capability, read separately from the verdict. */
export function accessStatus(access: Access | undefined, now: number): AccessStatus {
  if (!access?.url) return { kind: "absent" };
  const expiresAt = access.expiresAt ? new Date(access.expiresAt) : null;
  if (expiresAt && !Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() <= now) return { kind: "expired", url: access.url, expiresAt };
  return { kind: "open", url: access.url, expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null };
}

/** Live and replay URLs must be http(s) or a same-origin scoped evidence path. */
export function safeMediaUrl(url: string): string | null {
  if (/^\/v1\/workspaces\/[A-Za-z0-9._-]+\/projects\/[A-Za-z0-9._-]+\/runs\/[A-Za-z0-9._-]+\/evidence\/[A-Za-z0-9._-]+$/.test(url)) return url;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch { return null; }
}

export const eventKey = (event: Pick<RunEvent, "attemptId" | "sequence">) => `${event.attemptId}#${event.sequence}`;

/** Merge a page of events into the known list. Duplicates (same attempt and sequence) are dropped. */
export function mergeEvents(known: readonly RunEvent[], incoming: readonly RunEvent[], runId: string): RunEvent[] {
  const byKey = new Map(known.map((event) => [eventKey(event), event] as const));
  for (const event of incoming) {
    if (event.runId !== runId || !Number.isSafeInteger(event.sequence)) continue;
    if (!byKey.has(eventKey(event))) byKey.set(eventKey(event), event);
  }
  return [...byKey.values()].sort((a, b) => a.sequence - b.sequence || a.attemptId.localeCompare(b.attemptId));
}

export const eventCursor = (events: readonly RunEvent[]) => events.reduce((max, event) => Math.max(max, event.sequence), 0);

export function formatTime(value: string | Date | null | undefined) {
  if (!value) return "Not reported";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "Not reported";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" }).format(date);
}

export const shortDigest = (value: string, length = 12) => value.slice(0, length);

/** Path and query of a URL relative to the Project origin, so steps read like the product. */
export function pathWithin(url: string, origin: string) {
  try {
    const parsed = new URL(url);
    const base = new URL(origin);
    return parsed.origin === base.origin ? `${parsed.pathname}${parsed.search}` || "/" : parsed.href;
  } catch { return url; }
}

export function formatDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** A replay position with tenths, so steps a second apart stay distinguishable. */
export function formatOffset(milliseconds: number) {
  const tenths = Math.max(0, Math.floor(milliseconds / 100));
  const seconds = Math.floor(tenths / 10);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}.${tenths % 10}`;
}
