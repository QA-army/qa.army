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
  maxExtraMonorepoFiles: 2,
  maxFileBytes: 2_000_000,
  maxChangedLines: 200,
} as const;

export type VerifiedFixTargetMode = "PR_HEAD" | "DEFAULT_BRANCH";

export interface VerifiedFixJob {
  readonly id: string;
  readonly workspace_id: string;
  readonly project_id: string;
  readonly integration_id: string;
  readonly actor_id: string;
  readonly bug_id?: string | null;
  readonly target_mode?: VerifiedFixTargetMode;
  readonly base_branch?: string | null;
  readonly base_sha?: string | null;
  readonly workflow_id?: string | null;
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
  readonly pr_number: number | null;
  readonly pr_head_sha: string | null;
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

export interface VerifiedFixHunk {
  readonly oldText: string;
  readonly newText: string;
}

export interface VerifiedFixHunkPatch {
  readonly format: "hunks";
  readonly files: readonly {
    readonly path: string;
    readonly baseSha256: string;
    readonly hunks: readonly VerifiedFixHunk[];
  }[];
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
const testFilePathPattern = /(^|\/)(?:__tests__|tests?|e2e)(\/|$)|\.(?:test|spec|e2e)\.[A-Za-z0-9]+$/i;

export function isForbiddenFixPath(rawPath: string): boolean {
  if (typeof rawPath !== "string") return true;
  const normalized = rawPath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!/^[A-Za-z0-9._\-/]{1,300}$/.test(normalized)) return true;
  if (normalized.startsWith("/") || normalized.split("/").some((part) => part === "" || part === "." || part === "..")) return true;
  return workflowsPathPattern.test(normalized) || forbiddenPath.test(normalized) || testFilePathPattern.test(normalized);
}

/**
 * Accept full-file replacements or surgical hunks across PR-changed files (plus up to 2 related
 * monorepo source files) or DEFAULT_BRANCH source files, bounded in file count, 2 MB max size, and 200 diff lines.
 */
export function applyAndValidateHunkPatch(
  raw: unknown,
  current: ReadonlyMap<string, string>,
  options: { readonly targetMode?: VerifiedFixTargetMode; readonly prChangedPaths?: ReadonlySet<string> } = {},
): { patch: VerifiedFixPatch; changedLines: number; hash: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ValidationError("Patch must be an object");
  const candidate = raw as { format?: unknown; files?: unknown };
  if (candidate.format !== "hunks") {
    return validatePatch(raw, options.prChangedPaths ?? new Set(current.keys()), current, options.targetMode ?? "PR_HEAD");
  }
  const files = candidate.files;
  if (!Array.isArray(files) || files.length < 1 || files.length > verifiedFixPolicy.maxFiles)
    throw new ValidationError("Patch must change between 1 and 5 files");
  const materialized: { path: string; content: string }[] = [];
  for (const entry of files) {
    if (!entry || typeof entry !== "object") throw new ValidationError("Invalid hunk file entry");
    const { path, baseSha256, hunks } = entry as { path?: unknown; baseSha256?: unknown; hunks?: unknown };
    if (typeof path !== "string" || typeof baseSha256 !== "string" || !/^[a-f0-9]{64}$/.test(baseSha256))
      throw new ValidationError("Hunk entry requires path and baseSha256");
    if (!Array.isArray(hunks) || hunks.length < 1 || hunks.length > 20)
      throw new ValidationError("Each file must carry between 1 and 20 hunks");
    const before = current.get(path);
    if (before === undefined) throw new ValidationError("Patch target file not found at base revision");
    const actualSha = createHash("sha256").update(before, "utf8").digest("hex");
    if (actualSha !== baseSha256) throw new ValidationError("Hunk baseSha256 mismatch");
    let content = before;
    for (const hunk of hunks) {
      if (!hunk || typeof hunk !== "object") throw new ValidationError("Invalid hunk");
      const { oldText, newText } = hunk as { oldText?: unknown; newText?: unknown };
      if (typeof oldText !== "string" || typeof newText !== "string" || oldText.length === 0 || oldText === newText)
        throw new ValidationError("Hunk must replace non-empty oldText with distinct newText");
      const firstIdx = content.indexOf(oldText);
      if (firstIdx === -1) throw new ValidationError(`Hunk target text not found in ${path}`);
      if (content.indexOf(oldText, firstIdx + oldText.length) !== -1)
        throw new ValidationError(`Hunk target text is ambiguous in ${path}`);
      content = `${content.slice(0, firstIdx)}${newText}${content.slice(firstIdx + oldText.length)}`;
    }
    materialized.push({ path, content });
  }
  return validatePatch({ files: materialized }, options.prChangedPaths ?? new Set(current.keys()), current, options.targetMode ?? "PR_HEAD");
}

/**
 * Accept only bounded replacements of eligible source files, enforcing file count, 2 MB cap, and 200-line limit.
 * Rejects any path under .github/workflows/*, secrets/lockfiles, or test files.
 * The Soldier never writes to the repository; the Cloud publishes the accepted bytes.
 */
export function validatePatch(
  raw: unknown,
  prChangedPaths: ReadonlySet<string>,
  current: ReadonlyMap<string, string>,
  targetMode: VerifiedFixTargetMode = "PR_HEAD",
): { patch: VerifiedFixPatch; changedLines: number; hash: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ValidationError("Patch must be an object");
  const files = (raw as { files?: unknown }).files;
  if (!Array.isArray(files) || files.length < 1 || files.length > verifiedFixPolicy.maxFiles)
    throw new ValidationError("Patch must change between 1 and 5 files");
  const seen = new Set<string>();
  let changedLines = 0;
  let extraMonorepoFiles = 0;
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
    if (targetMode === "PR_HEAD" && !prChangedPaths.has(path)) {
      extraMonorepoFiles += 1;
      if (extraMonorepoFiles > verifiedFixPolicy.maxExtraMonorepoFiles) {
        throw new ValidationError("Patch may touch at most 2 related monorepo files outside PR diff");
      }
    }
    if (seen.has(path)) throw new ValidationError("Patch repeats a file");
    seen.add(path);
    if (Buffer.byteLength(content, "utf8") > verifiedFixPolicy.maxFileBytes || content.includes("\u0000"))
      throw new ValidationError("Patch file is too large or binary");
    const before = current.get(path);
    if (before === undefined) throw new ValidationError("Patch file is absent at the target revision");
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
  const headRef = (job.pr_head_sha ?? job.base_sha ?? "").slice(0, 12);
  const targetLabel = job.pr_number ? `pull request #${job.pr_number}` : `default branch \`${job.base_branch ?? "main"}\``;
  return [
    `QA.army Verified Fix Draft PR for ${targetLabel}.`,
    "",
    "| | Run | Commit |",
    "| :-- | :-- | :-- |",
    `| Failed on the target preview | [${job.failed_run_id}](${run(job.failed_run_id)}) | \`${headRef}\` |`,
    `| Passed on this fix's own preview | [${job.verification_run_id}](${run(job.verification_run_id!)}) | \`${job.fix_head_sha!.slice(0, 12)}\` |`,
    "",
    `Both Runs executed the same frozen Test assertion (Test \`${job.test_id}\`, steps hash \`${job.test_hash.slice(0, 12)}\`). Screenshots, recording and logs are on each Run page.`,
    "",
    `Change: ${input.changedFiles} file(s), within the ${verifiedFixPolicy.maxChangedLines}-line minimal-fix limit.`,
    "",
    "Why this fix:",
    "",
    safe.split("\n").map((line) => `> ${line}`).join("\n"),
    "",
    "This draft waits for a human to review and merge. QA.army never merges it.",
  ].join("\n");
}
