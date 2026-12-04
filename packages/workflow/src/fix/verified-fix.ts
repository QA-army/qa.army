import { createHash } from "node:crypto";
import { ValidationError } from "./errors.ts";

/**
 * Verified Fix Draft PR job. SQL owns state; a Temporal verifiedFixWorkflow only drives checkpoints.
 * A job never merges anything: its terminal success is a draft PR awaiting human review.
 */
export const verifiedFixStates = [
  "REQUESTED", "CLAIMED", "PATCH_PROPOSED", "PUSHED", "VERIFYING", "VERIFIED", "DRAFT_OPENED",
  "REJECTED", "PATCH_INVALID", "UNVERIFIED", "CANCELLED", "EXPIRED",
] as const;
export type VerifiedFixState = (typeof verifiedFixStates)[number];
export const terminalVerifiedFixStates: ReadonlySet<VerifiedFixState> = new Set([
  "DRAFT_OPENED", "REJECTED", "PATCH_INVALID", "UNVERIFIED", "CANCELLED", "EXPIRED",
]);

export const verifiedFixPolicy = {
  /** Unified Run wallet: one Verified Fix Draft PR = 5 Runs, held at the first checkpoint and settled once at draft. */
  units: 5,
  jobTtlMs: 45 * 60_000,
  claimTtlMs: 5 * 60_000,
  maxClaimsPerJob: 2,
  maxFiles: 5,
  maxFileBytes: 200_000,
  maxChangedLines: 200,
} as const;

export interface VerifiedFixJob {
  readonly id: string;
  readonly workspace_id: string;
  readonly project_id: string;
  readonly integration_id: string;
  readonly actor_id: string;
  readonly state: VerifiedFixState;
  readonly failure_code: string | null;
  readonly failed_run_id: string;
  readonly failed_attempt: number;
  readonly assertion_step_id: string;
  readonly meter_state: "PENDING" | "RESERVED" | "CONSUMED" | "ALREADY_BILLED" | "RELEASED";
  readonly test_id: string;
  readonly test_hash: string;
  readonly repository_id: string;
  readonly repository_full_name: string;
  readonly pr_number: number;
  readonly pr_head_sha: string;
  readonly pr_head_ref: string | null;
  readonly fix_branch: string | null;
  readonly fix_head_sha: string | null;
  readonly fix_preview_url: string | null;
  readonly verification_run_id: string | null;
  readonly draft_pr_number: number | null;
  readonly draft_pr_url: string | null;
  readonly claim_id: string | null;
  readonly claim_expires_at: string | null;
  readonly claims_issued: number;
  readonly patch_json: VerifiedFixPatch | null;
  readonly patch_hash: string | null;
  readonly rationale: string | null;
  readonly model_id: string | null;
  readonly expires_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface VerifiedFixPatch {
  readonly files: readonly { readonly path: string; readonly content: string }[];
}

/**
 * Canonical hash of the frozen Test definition (excluding per-deployment target URL binding
 * so a fix preview URL re-runs the exact same frozen Test steps and assertions).
 */
export function testHash(contextTest: unknown): string {
  if (!contextTest || typeof contextTest !== "object" || Array.isArray(contextTest)) {
    return createHash("sha256").update(stableJson(contextTest)).digest("hex");
  }
  const test = contextTest as Record<string, unknown>;
  const binding = test.deployment_binding as {
    readonly steps?: readonly {
      readonly step_id?: string;
      readonly original_instruction?: string;
      readonly original_onboarding?: unknown;
    }[];
  } | undefined;
  const originalByStep = new Map(
    (Array.isArray(binding?.steps) ? binding.steps : [])
      .filter((s) => typeof s?.step_id === "string")
      .map((s) => [s.step_id!, s]),
  );
  const { deployment_binding: _binding, steps, ...rest } = test;
  const canonicalSteps = Array.isArray(steps)
    ? steps.map((step) => {
        if (!step || typeof step !== "object" || Array.isArray(step)) return step;
        const s = step as Record<string, unknown>;
        const orig = typeof s.id === "string" ? originalByStep.get(s.id) : undefined;
        if (!orig) return s;
        return {
          ...s,
          ...(typeof orig.original_instruction === "string" ? { instruction: orig.original_instruction } : {}),
          ...(orig.original_onboarding !== undefined ? { onboarding: orig.original_onboarding } : {}),
        };
      })
    : steps;
  return createHash("sha256").update(stableJson({ ...rest, steps: canonicalSteps })).digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

export const fixBranchPrefix = "qa-army/fix/";
const allowedFixBranchPattern = /^qa-army\/fix\/[a-f0-9]{12}$/;
const forbiddenDefaultBranchPattern = /^(?:refs\/heads\/)?(?:main|master)$/i;

export function fixBranchName(jobId: string): string {
  return `${fixBranchPrefix}${jobId.slice(4, 16)}`;
}

export function isAllowedFixBranch(branch: string): boolean {
  if (typeof branch !== "string" || forbiddenDefaultBranchPattern.test(branch)) return false;
  return branch.startsWith(fixBranchPrefix) && allowedFixBranchPattern.test(branch);
}

const workflowsPathPattern = /(^|\/)\.github\/workflows(\/|$)/i;
const forbiddenPath = /(^|\/)(\.github|\.git|\.vercel|node_modules)(\/|$)|(^|\/)\.env(\.|$)|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|vercel\.json)$/i;

export function isForbiddenFixPath(rawPath: string): boolean {
  if (typeof rawPath !== "string") return true;
  const normalized = rawPath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!/^[A-Za-z0-9._\-/]{1,300}$/.test(normalized)) return true;
  if (normalized.startsWith("/") || normalized.split("/").some((part) => part === "" || part === "." || part === "..")) return true;
  return workflowsPathPattern.test(normalized) || forbiddenPath.test(normalized);
}

/**
 * Accept only full replacements of files already changed by the PR, bounded in count, size and diff.
 * Rejects any path under .github/workflows/* (or other forbidden paths).
 * The Soldier never writes to the repository; the Cloud publishes the accepted bytes.
 */
export function validatePatch(
  raw: unknown,
  prChangedPaths: ReadonlySet<string>,
  current: ReadonlyMap<string, string>,
): { patch: VerifiedFixPatch; changedLines: number; hash: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ValidationError("Patch must be an object");
  const files = (raw as { files?: unknown }).files;
  if (!Array.isArray(files) || files.length < 1 || files.length > verifiedFixPolicy.maxFiles)
    throw new ValidationError("Patch must change between 1 and 5 files");
  const seen = new Set<string>();
  let changedLines = 0;
  const out: { path: string; content: string }[] = [];
  for (const file of files) {
    if (!file || typeof file !== "object" || Object.keys(file).sort().join(",") !== "content,path")
      throw new ValidationError("Patch file must contain only path and content");
    const { path, content } = file as { path: unknown; content: unknown };
    if (typeof path !== "string" || typeof content !== "string" || !/^[A-Za-z0-9._\-/]{1,300}$/.test(path) ||
        path.startsWith("/") || path.split("/").some((part) => part === "" || part === "." || part === ".."))
      throw new ValidationError("Patch path is invalid");
    if (workflowsPathPattern.test(path)) throw new ValidationError("Patch may not create, modify, or delete .github/workflows/*");
    if (isForbiddenFixPath(path)) throw new ValidationError("Patch path is not eligible for a fix");
    if (!prChangedPaths.has(path)) throw new ValidationError("Patch may change only files changed by the pull request");
    if (seen.has(path)) throw new ValidationError("Patch repeats a file");
    seen.add(path);
    if (Buffer.byteLength(content, "utf8") > verifiedFixPolicy.maxFileBytes || content.includes("\u0000"))
      throw new ValidationError("Patch file is too large or binary");
    const before = current.get(path);
    if (before === undefined) throw new ValidationError("Patch file is absent at the pull request head");
    if (before === content) throw new ValidationError("Patch file is unchanged");
    changedLines += changedLineCount(before, content);
    out.push({ path, content });
  }
  if (changedLines > verifiedFixPolicy.maxChangedLines) throw new ValidationError("Patch exceeds the minimal-fix line limit");
  const patch = { files: out.sort((a, b) => a.path.localeCompare(b.path)) };
  return { patch, changedLines, hash: createHash("sha256").update(stableJson(patch)).digest("hex") };
}

/** Lines removed plus lines added, from the longest common subsequence of trimmed common prefix/suffix. */
export function changedLineCount(before: string, after: string): number {
  const a = before.split("\n"), b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const x = a.slice(start, endA), y = b.slice(start, endB);
  if (x.length * y.length > 4_000_000) return x.length + y.length;
  let prev = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    const row = new Array<number>(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j++) row[j] = x[i - 1] === y[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, row[j - 1]!);
    prev = row;
  }
  const common = prev[y.length]!;
  return x.length - common + (y.length - common);
}

export function draftPrBody(input: {
  job: VerifiedFixJob;
  appOrigin: string;
  workspaceSlug: string;
  rationale: string;
  changedFiles: number;
}): string {
  const { job, appOrigin, workspaceSlug } = input;
  const run = (id: string) => `${appOrigin}/dashboard/${workspaceSlug}/runs/${id}`;
  const safe = input.rationale.replace(/[\u0000-\u0008\u000b-\u001f]/g, "").slice(0, 1200);
  return [
    `QA.army Verified Fix Draft PR for #${job.pr_number}.`,
    "",
    "| | Run | Commit |",
    "| :-- | :-- | :-- |",
    `| Failed on the pull request preview | [${job.failed_run_id}](${run(job.failed_run_id)}) | \`${job.pr_head_sha.slice(0, 12)}\` |`,
    `| Passed on this fix's own preview | [${job.verification_run_id}](${run(job.verification_run_id!)}) | \`${job.fix_head_sha!.slice(0, 12)}\` |`,
    "",
    `Both Runs executed the same frozen Test assertion (Test \`${job.test_id}\`, steps hash \`${job.test_hash.slice(0, 12)}\`). Screenshots, recording and logs are on each Run page.`,
    "",
    `Change: ${input.changedFiles} file(s), all already changed by this pull request, within the ${verifiedFixPolicy.maxChangedLines}-line minimal-fix limit.`,
    "",
    "Why this fix:",
    "",
    safe.split("\n").map((line) => `> ${line}`).join("\n"),
    "",
    "This draft waits for a human to review and merge. QA.army never merges it.",
  ].join("\n");
}
