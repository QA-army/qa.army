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

export const BUGS_PAGE_SIZE = 50;

export type BugTabFilter = "all" | "triage" | "open" | "draft_pr" | "resolved";

export interface OpenedBugEvidence {
  readonly url: string;
  readonly mediaType: string;
}

export interface StructuredBugEvidence {
  readonly expected: string | null;
  readonly actual: string | null;
  readonly reproduction: readonly string[];
}

export interface BugsWorkbenchAdapter {
  listBugs(filters?: { stateGroup?: BugStateGroup | undefined; category?: BugCategory | undefined; severity?: BugSeverity | undefined }): Promise<ProjectBugList & { readonly settings?: ProjectBugSettings | undefined }>;
  getBug(bugId: string): Promise<ProjectBugDetail & { readonly settings?: ProjectBugSettings | undefined }>;
  triageBug(bugId: string, input: ProjectBugTriageInput): Promise<ProjectBug>;
  dispatchFix(bugId: string, targetMode?: "PR_HEAD" | "DEFAULT_BRANCH" | undefined): Promise<ProjectBugFixResponse>;
  updateSettings?: ((settings: ProjectBugSettings) => Promise<ProjectBugSettings>) | undefined;
  openRun?: ((runId: string, replayOffsetMs?: number | undefined, testId?: string | null | undefined) => void) | undefined;
  openEvidence?: ((evidenceId: string) => Promise<OpenedBugEvidence>) | undefined;
}

export function bugStateGroupToTab(stateGroup?: BugStateGroup | "ALL" | null): BugTabFilter {
  if (stateGroup === "ALL") return "all";
  if (stateGroup === "OPEN" || stateGroup === "FIXING") return "open";
  if (stateGroup === "DRAFT_PR") return "draft_pr";
  if (stateGroup === "RESOLVED" || stateGroup === "IGNORED") return "resolved";
  return "triage";
}

export function bugTabToStateGroup(tab: BugTabFilter): BugStateGroup | "ALL" {
  if (tab === "all") return "ALL";
  if (tab === "open") return "OPEN";
  if (tab === "draft_pr") return "DRAFT_PR";
  if (tab === "resolved") return "RESOLVED";
  return "TRIAGE";
}

export function normalizeCategoryFilter(category?: BugCategory | "ALL" | null): "" | BugCategory {
  if (!category || category === "ALL") return "";
  return category;
}

export function isEditableKeyboardTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: ((name: string) => string | null) | undefined;
    closest?: ((selector: string) => unknown) | undefined;
  };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === "function") {
    const ce = el.getAttribute("contenteditable");
    if (ce === "" || ce === "true" || ce === "plaintext-only") return true;
  }
  if (typeof el.closest === "function" && el.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]')) {
    return true;
  }
  return false;
}

export function resolveBugTriageShortcut(
  key: string,
  stateGroup: BugStateGroup,
): "accept" | "resolve" | "reopen" | "ignore" | "snooze" | null {
  const normalized = key.toLowerCase();
  if (normalized === "a") return stateGroup === "TRIAGE" ? "accept" : null;
  if (normalized === "r") return stateGroup === "RESOLVED" ? "reopen" : "resolve";
  if (normalized === "i") return stateGroup !== "IGNORED" ? "ignore" : null;
  if (normalized === "s") return stateGroup !== "IGNORED" ? "snooze" : null;
  return null;
}

export function readStructuredBugEvidence(ev: BugEvidencePacket): StructuredBugEvidence {
  const raw = ev as unknown as Record<string, unknown>;
  const expected = typeof raw.expected === "string" && raw.expected.trim().length > 0 ? raw.expected.trim() : null;
  const actual = typeof raw.actual === "string" && raw.actual.trim().length > 0 ? raw.actual.trim() : null;
  const reproduction = Array.isArray(raw.reproduction)
    ? raw.reproduction
        .filter((step): step is string => typeof step === "string")
        .map((step) => step.trim())
        .filter((step) => step.length > 0)
    : [];
  return { expected, actual, reproduction };
}

export function buildOpenRunArgs(
  bug: Pick<ProjectBug, "lastSeenRunId" | "testId" | "latestEvidence">,
): [runId: string, replayOffsetMs: number | undefined, testId: string | null] | null {
  if (!bug.lastSeenRunId) return null;
  return [bug.lastSeenRunId, bug.latestEvidence.replayOffsetMs, bug.testId ?? null];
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

export type BugPipelineStageStatus = "done" | "active" | "pending" | "failed";

export interface BugPipelineStageSpec {
  readonly id: "reproduce" | "patch" | "verify" | "draft";
  readonly number: "01" | "02" | "03" | "04";
  readonly label: string;
  readonly primary: string;
  readonly secondary: string;
  readonly status: BugPipelineStageStatus;
}

function shortRunLabel(runId?: string | null): string {
  if (!runId) return "Captured Run";
  const clean = runId.replace(/^run_/, "");
  return `Run ${clean.slice(0, 6)}`;
}

export function buildBugFixPipelineStages(
  bug?: Pick<
    ProjectBug,
    | "projectKey"
    | "stateGroup"
    | "draftPrUrl"
    | "draftPrNumber"
    | "occurrencesCount"
    | "prNumber"
    | "lastSeenRunId"
    | "latestEvidence"
  > | null,
): readonly BugPipelineStageSpec[] {
  if (!bug) {
    return [
      {
        id: "reproduce",
        number: "01",
        label: "Reproduce",
        primary: "Failure captured",
        secondary: "Frozen Run & trace",
        status: "done",
      },
      {
        id: "patch",
        number: "02",
        label: "Scoped Patch",
        primary: "fix/verified",
        secondary: "No push to main",
        status: "pending",
      },
      {
        id: "verify",
        number: "03",
        label: "Verify Green",
        primary: "Rerun frozen Test",
        secondary: "Step gate passes",
        status: "pending",
      },
      {
        id: "draft",
        number: "04",
        label: "Draft PR",
        primary: "Video + diff PR",
        secondary: "You review & merge",
        status: "pending",
      },
    ];
  }

  const count = Math.max(1, bug.occurrencesCount || 1);
  const runText = shortRunLabel(bug.lastSeenRunId);
  const branchSlug = (bug.projectKey || "bug").toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  const branchLabel = bug.prNumber ? `fix/pr-${bug.prNumber}` : `fix/${branchSlug}`;
  const stepSeq = bug.latestEvidence.stepSequence;
  const hasDraft =
    Boolean(bug.draftPrUrl) ||
    bug.stateGroup === "DRAFT_PR" ||
    bug.stateGroup === "RESOLVED";
  const isFixing = !hasDraft && bug.stateGroup === "FIXING";

  return [
    {
      id: "reproduce",
      number: "01",
      label: "Reproduce",
      primary: `${count}/${count} reproduced`,
      secondary: `${runText} · step ${stepSeq}`,
      status: "done",
    },
    {
      id: "patch",
      number: "02",
      label: "Scoped Patch",
      primary: branchLabel,
      secondary: "No push to main",
      status: hasDraft ? "done" : isFixing ? "active" : "pending",
    },
    {
      id: "verify",
      number: "03",
      label: "Verify Green",
      primary: `Rerun ${runText}`,
      secondary: `Step ${stepSeq} passes`,
      status: hasDraft ? "done" : isFixing ? "active" : "pending",
    },
    {
      id: "draft",
      number: "04",
      label: "Draft PR",
      primary: bug.draftPrNumber ? `Draft PR #${bug.draftPrNumber}` : "Video + diff PR",
      secondary: "You review & merge",
      status: hasDraft ? "done" : "pending",
    },
  ];
}
