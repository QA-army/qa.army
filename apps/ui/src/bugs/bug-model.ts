// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import type { components } from "@qa-army/contracts";

type Schemas = components["schemas"];

export type BugKind = Schemas["BugKind"];
export type BugCategory = Schemas["BugCategory"];
export type BugSeverity = Schemas["BugSeverity"];
export type BugStateGroup = Schemas["BugStateGroup"];
export type BugEvidencePacket = Schemas["BugEvidencePacket"];
export type ProjectBug = Schemas["ProjectBug"];
export type ProjectBugOccurrence = Schemas["ProjectBugOccurrence"];
export type ProjectBugList = Schemas["ProjectBugList"];
export type ProjectBugDetail = Schemas["ProjectBugDetail"];
export type ProjectBugTriageInput = Schemas["ProjectBugTriageInput"];
export type ProjectBugFixResponse = Schemas["ProjectBugFixResponse"];
export type ProjectBugSettings = Schemas["ProjectBugSettings"];

export type BugTabFilter = "triage" | "open" | "draft_pr" | "resolved";

export interface BugsWorkbenchAdapter {
  listBugs(filters?: { stateGroup?: BugStateGroup | undefined; category?: BugCategory | undefined; severity?: BugSeverity | undefined }): Promise<ProjectBugList & { readonly settings?: ProjectBugSettings | undefined }>;
  getBug(bugId: string): Promise<ProjectBugDetail & { readonly settings?: ProjectBugSettings | undefined }>;
  triageBug(bugId: string, input: ProjectBugTriageInput): Promise<ProjectBug>;
  dispatchFix(bugId: string, targetMode?: "PR_HEAD" | "DEFAULT_BRANCH" | undefined): Promise<ProjectBugFixResponse>;
  updateSettings?: ((settings: ProjectBugSettings) => Promise<ProjectBugSettings>) | undefined;
  openRun?: ((runId: string, replayOffsetMs?: number | undefined) => void) | undefined;
}

export function formatOffset(ms?: number | null): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(1).padStart(4, "0");
  return `${mins}:${secs}`;
}

export function formatMs(ms?: number | null): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  return `${Math.round(ms)} ms`;
}

export function formatMb(mb?: number | null, signed = false): string {
  if (typeof mb !== "number" || !Number.isFinite(mb)) return "—";
  const prefix = signed && mb > 0 ? "+" : "";
  return `${prefix}${mb.toFixed(1)} MB`;
}

export function buildAgentFixPrompt(bug: ProjectBug): string {
  const ev = bug.latestEvidence;
  const perf = ev.performance;
  const mem = ev.memory;
  return [
    `Fix ${bug.projectKey} (${bug.severity} · ${bug.kind}): ${bug.title}`,
    `Route: ${ev.observedUrlPath || "/"} · Step ${ev.stepSequence}: ${ev.stepLabel}`,
    bug.summary ? `Summary: ${bug.summary}` : "",
    perf ? `Performance: INP=${formatMs(perf.inpMs)}, TBT=${formatMs(perf.totalBlockingTimeMs)}, Settle=${formatMs(perf.stepSettleMs)}, API=${formatMs(perf.apiTtfbMs)}${perf.loafCulpritScript ? `, Culprit=${perf.loafCulpritScript}` : ""}` : "",
    mem ? `Memory: Heap=${formatMb(mem.jsHeapUsedMb)} (${formatMb(mem.retainedHeapDeltaMb, true)}), DOM Nodes=${mem.domNodes ?? "—"}` : "",
    ev.networkLines?.length ? `Network:\n${ev.networkLines.join("\n")}` : "",
    ev.consoleLines?.length ? `Console:\n${ev.consoleLines.join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
}
