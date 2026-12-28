// SPDX-License-Identifier: MIT
// The local "Cloud" for a Verified Fix job: what platform #273's VerifiedFixService does behind
// verifiedFixWorkflow's checkpoints, on a local clone and the reference store, with no GitHub write.
//
// Same job states and order as #273 (REQUESTED → CLAIMED → PATCH_PROPOSED → PUSHED → VERIFYING →
// VERIFIED, failures REJECTED / PATCH_INVALID / UNVERIFIED / CANCELLED / EXPIRED), the same guards from
// the verbatim #273 domain module (validatePatch, isForbiddenFixPath, fixBranchName, isAllowedFixBranch,
// draftPrBody, verifiedFixPolicy, testHash), the same claim material shape, and #273's 5-unit hold
// semantics (reserve once, bind the verification Run at 0 units, settle once at the draft, release on
// failure). Differences from #273, all because this runs locally before any hosted change:
//   - Jobs and the wallet are JSON files, not SQL (one process owns them; each change is written at once).
//   - The publisher commits the fix to a local qa-army/fix/* branch with git plumbing; nothing is pushed.
//   - The fix preview comes from a resolveFixTarget port (here a local build), not GitHub/Vercel (gap 6).
//   - Verification is a testRunWorkflow child (gap 3) and must PASS the same failed assertion, judged on a
//     frame (gap 4), not only end PASSED.
//   - The last step prepares the draft PR request and body (draftPrBody, verbatim) and stops: opening it
//     (Fix App, qa-army/fix/* only, never merge) and settling the hold wait for the release owner's go.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestStep } from '@qa-army-platform/contracts';
import { statusOfRun } from '../status/run-status.ts';
import type { Store } from '../store/store.ts';
import type { AdmitPrCheckRunInput, PrCheckItem } from '../temporal/pr-check.ts';
import { prCheckRunId } from '../temporal/pr-check-activities.ts';
import type { RequestedVerifiedFix, RequestVerifiedFixInput } from '../temporal/verified-fix-trigger.ts';
import {
  draftPrBody, fixBranchName, isAllowedFixBranch, isForbiddenFixPath, terminalVerifiedFixStates, testHash, validatePatch, verifiedFixPolicy,
  type VerifiedFixJob, type VerifiedFixState,
} from './verified-fix.ts';
import {
  assertionPredictionKey,
  failureFingerprint,
  FileSimLedger,
} from './sim-ledger.ts';

export interface VerifiedFixRef {
  jobId: string;
  actorId: string;
  bugId?: string | null;
  targetMode?: 'PR_HEAD' | 'DEFAULT_BRANCH';
}

export type VerifiedFixCheckpoint =
  | { state: 'PATCH'; claim: { jobId: string; claimId: string; issuedAt: string } }
  | { state: 'WAIT' }
  | { state: 'DONE'; job: string; outcome: string }
  | { state: 'VERIFY'; verify: AdmitPrCheckRunInput & { workflowId: string } };

/** The job as #273 stores it, plus the local facts the checkpoints need. */
export type LocalFixJob = { -readonly [K in keyof VerifiedFixJob]: VerifiedFixJob[K] } & {
  request_key: string;
  team_id: string;
  test_revision: string;
  assertion_title: string;
  assertion_position: number;
  failed_preview_url: string;
  verification_id: string;
  draft_request_path: string | null;
};

export type MeterState = 'RESERVED' | 'INSUFFICIENT' | 'CONSUMED' | 'RELEASED' | 'ALREADY_BILLED';
interface Hold { holdId: string; jobId: string; workspaceId: string; units: number; state: MeterState; failedRunId: string; verificationRunId: string | null; draftRef: string | null }
interface WalletFile { workspaceId: string; opening: number; available: number; consumed: number; holds: Record<string, Hold>; ledger: { seq: number; op: string; holdId: string; units: number; available: number; detail: string }[] }

/** #273's hold, on a JSON file: 5 units reserved once per job, the verification Run bound at 0, settled once, released on failure. */
export class LocalFixWallet {
  readonly #file: string;
  constructor(file: string, workspaceId: string, opening: number) {
    this.#file = file;
    try { readFileSync(file); } catch { this.#write({ workspaceId, opening, available: opening, consumed: 0, holds: {}, ledger: [] }); }
  }
  #read(): WalletFile { return JSON.parse(readFileSync(this.#file, 'utf8')); }
  #write(w: WalletFile) { writeFileSync(this.#file, JSON.stringify(w, null, 2)); }
  #log(w: WalletFile, op: string, holdId: string, units: number, detail: string) { w.ledger.push({ seq: w.ledger.length + 1, op, holdId, units, available: w.available, detail }); }
  static holdId(jobId: string) { return `vfx_${jobId.slice(4)}`; }
  snapshot(): WalletFile { return this.#read(); }

  reserve(job: LocalFixJob): MeterState {
    const w = this.#read(), id = LocalFixWallet.holdId(job.id), held = w.holds[id];
    if (held) { this.#log(w, 'reserve-replay', id, 0, `already ${held.state}`); this.#write(w); return held.state === 'RESERVED' ? 'RESERVED' : held.state; }
    if (w.available < verifiedFixPolicy.units) { this.#log(w, 'reserve-refused', id, 0, 'INSUFFICIENT'); this.#write(w); return 'INSUFFICIENT'; }
    w.available -= verifiedFixPolicy.units;
    w.holds[id] = { holdId: id, jobId: job.id, workspaceId: job.workspace_id, units: verifiedFixPolicy.units, state: 'RESERVED', failedRunId: job.failed_run_id, verificationRunId: null, draftRef: null };
    this.#log(w, 'reserve', id, -verifiedFixPolicy.units, `failed Run ${job.failed_run_id}`);
    this.#write(w);
    return 'RESERVED';
  }

  /** The verification Run runs inside the hold: it is charged 0 units. A second bind of the same Run changes nothing. */
  bind(job: LocalFixJob, runId: string): MeterState {
    const w = this.#read(), id = LocalFixWallet.holdId(job.id), held = w.holds[id];
    if (!held || held.state !== 'RESERVED') return held?.state ?? 'RELEASED';
    if (held.verificationRunId && held.verificationRunId !== runId) return 'ALREADY_BILLED';
    this.#log(w, held.verificationRunId ? 'bind-replay' : 'bind', id, 0, `verification Run ${runId} sponsored by the hold`);
    held.verificationRunId = runId;
    this.#write(w);
    return 'RESERVED';
  }

  settle(job: LocalFixJob, draftRef: string): MeterState {
    const w = this.#read(), id = LocalFixWallet.holdId(job.id), held = w.holds[id];
    if (!held) return 'RELEASED';
    if (held.state === 'CONSUMED') { this.#log(w, 'settle-replay', id, 0, `already settled for ${held.draftRef}`); this.#write(w); return 'ALREADY_BILLED'; }
    if (held.state !== 'RESERVED') return held.state;
    held.state = 'CONSUMED'; held.draftRef = draftRef; w.consumed += held.units;
    this.#log(w, 'settle', id, 0, `${held.units} units consumed for ${draftRef}`);
    this.#write(w);
    return 'CONSUMED';
  }

  release(job: LocalFixJob): MeterState {
    const w = this.#read(), id = LocalFixWallet.holdId(job.id), held = w.holds[id];
    if (!held || held.state !== 'RESERVED') return held?.state ?? 'RELEASED';
    held.state = 'RELEASED'; w.available += held.units;
    this.#log(w, 'release', id, held.units, 'job ended without a verified draft');
    this.#write(w);
    return 'RELEASED';
  }
}

/** The local publisher: a clone of the repository; the fix goes to a local qa-army/fix/* branch only. */
export interface LocalPullRequest { repository: string; repositoryId: string; number: number; headRef: string; baseSha: string; headSha: string; state: 'open' | 'closed'; fork: boolean }
export class LocalGitPublisher {
  readonly #dir: string;
  readonly #pr: LocalPullRequest;
  readonly #author: { name: string; email: string };
  constructor(dir: string, pr: LocalPullRequest, author: { name: string; email: string }) { this.#dir = dir; this.#pr = pr; this.#author = author; }
  #git(args: string[], input?: string, env: Record<string, string> = {}): string {
    return execFileSync('git', ['-C', this.#dir, ...args], { input, encoding: 'utf8', env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin', GIT_CONFIG_NOSYSTEM: '1', HOME: this.#dir, ...env } }).trim();
  }
  pullRequest() {
    const changedPaths = this.#git(['diff', '--name-only', `${this.#pr.baseSha}...${this.#pr.headSha}`]).split('\n').filter(Boolean);
    return { headSha: this.#pr.headSha, headRef: this.#pr.headRef, baseRef: this.#pr.baseSha, state: this.#pr.state, fork: this.#pr.fork, changedPaths };
  }
  /** Exact bytes (no trim), as #273's readFiles returns them. */
  readFiles(sha: string, paths: readonly string[]): Map<string, string> {
    return new Map(paths.map((p) => [p, execFileSync('git', ['-C', this.#dir, 'show', `${sha}:${p}`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin', GIT_CONFIG_NOSYSTEM: '1', HOME: this.#dir } })]));
  }
  /** One commit on the fix branch, parented on the PR head, built without touching a work tree. Idempotent on branch and parent. */
  pushFix(input: { branch: string; parentSha: string; files: readonly { path: string; content: string }[]; message: string }): { sha: string } {
    let existing = '';
    try { existing = this.#git(['rev-parse', '--quiet', '--verify', `refs/heads/${input.branch}`]); } catch { existing = ''; }
    if (existing && this.#git(['rev-parse', `${existing}^`]) === input.parentSha) return { sha: existing };
    const index = join(this.#dir, '.git', `qa-fix-index-${process.pid}`);
    const env = { GIT_INDEX_FILE: index };
    this.#git(['read-tree', input.parentSha], undefined, env);
    for (const f of input.files) {
      const blob = this.#git(['hash-object', '-w', '--stdin'], f.content);
      this.#git(['update-index', '--cacheinfo', `100644,${blob},${f.path}`], undefined, env);
    }
    const tree = this.#git(['write-tree'], undefined, env);
    const who = { GIT_AUTHOR_NAME: this.#author.name, GIT_AUTHOR_EMAIL: this.#author.email, GIT_COMMITTER_NAME: this.#author.name, GIT_COMMITTER_EMAIL: this.#author.email };
    const sha = this.#git(['commit-tree', tree, '-p', input.parentSha, '-m', input.message], undefined, who);
    this.#git(['update-ref', `refs/heads/${input.branch}`, sha]);
    return { sha };
  }
  diff(from: string, to: string): string { return this.#git(['diff', from, to]); }
}

export interface SoldierRuntime { python: string; hermesRoot: string; harness: string; soulPath: string; soulSha256: string; model: string; provider: string; baseUrl?: string; env?: Record<string, string> }

export interface LocalFixCloudDeps {
  dir: string;
  store: Store;
  publisher: LocalGitPublisher;
  wallet: LocalFixWallet;
  workspace: { id: string; slug: string; ownerActorId: string; optedIn: boolean };
  pr: LocalPullRequest;
  resolveFixTarget(sha: string): Promise<{ url: string } | undefined>;
  soldier: SoldierRuntime;
  appOrigin: string;
  simLedger?: FileSimLedger;
  now?: () => number;
  /** Fault injection for the retry proofs: throw once right after the named step has written its effect. */
  faults?: { afterReserve?: number; afterBind?: number };
}

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString();
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const fixJobId = (key: string) => `fix_${sha256(`qa-army/verified-fix/${key}`).slice(0, 32)}`;

export function createLocalFixCloud(deps: LocalFixCloudDeps) {
  const now = deps.now ?? Date.now;
  const faults = { afterReserve: deps.faults?.afterReserve ?? 0, afterBind: deps.faults?.afterBind ?? 0 };
  const simLedger = deps.simLedger ?? new FileSimLedger(join(deps.dir, 'sim-ledger.json'), {
    workspace_id: deps.workspace.id,
    project_id: deps.pr.repositoryId,
  });
  const simKeys = (job: LocalFixJob) => ({
    fingerprint: failureFingerprint({
      testId: job.test_id,
      assertionPosition: job.assertion_position,
      assertionTitle: job.assertion_title,
    }),
    predKey: assertionPredictionKey(job.test_id, job.assertion_position),
  });
  const file = join(deps.dir, 'jobs.json');
  mkdirSync(deps.dir, { recursive: true });
  const read = (): Record<string, LocalFixJob> => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; } };
  const write = (jobs: Record<string, LocalFixJob>) => writeFileSync(file, JSON.stringify(jobs, null, 2));
  const get = (id: string) => read()[id];
  const events: { at: string; jobId: string; event: string; detail: unknown }[] = [];
  const event = (jobId: string, name: string, detail: unknown = null) => {
    events.push({ at: new Date().toISOString(), jobId, event: name, detail });
    writeFileSync(join(deps.dir, 'events.json'), JSON.stringify(events, null, 2));
  };
  const advance = (id: string, update: Partial<LocalFixJob>): LocalFixJob => {
    const jobs = read();
    jobs[id] = { ...jobs[id]!, ...update, updated_at: new Date(now()).toISOString() };
    write(jobs);
    if (update.state) event(id, `state:${update.state}`, update.failure_code ?? null);
    return jobs[id]!;
  };
  const finish = (job: LocalFixJob, state: VerifiedFixState, code: string): VerifiedFixCheckpoint => {
    if (job.meter_state === 'RESERVED') deps.wallet.release(job);
    if (job.patch_hash && (state === 'CANCELLED' || state === 'EXPIRED' || state === 'REJECTED')) {
      simLedger.reconcileAttemptOutcome({
        job_id: job.id,
        claim_id: job.claim_id,
        outcome: state,
        observed_fixed: [],
        observed_missed: [],
        passed: 0,
        total: 0,
        fix_head_sha: job.fix_head_sha,
        observed_at: iso(now()),
      });
    }
    const done = advance(job.id, { state, failure_code: code, claim_id: null, ...(job.meter_state === 'RESERVED' ? { meter_state: 'RELEASED' as const } : {}) });
    return { state: 'DONE', job: done.id, outcome: done.state };
  };
  const verifySpec = (job: LocalFixJob): VerifiedFixCheckpoint => ({
    state: 'VERIFY',
    verify: {
      workflowId: `fix/${job.id}/${job.test_id}/verify`,
      check: {
        actorId: job.actor_id, deliveryHash: sha256(`${job.id}/verify`), teamId: job.team_id, projectId: job.project_id, repo: job.repository_full_name,
        prNumber: job.pr_number ?? 0, headSha: job.fix_head_sha!, previewUrl: job.fix_preview_url!, verificationId: job.id, attempt: 1, tests: [],
      },
      target: { repo: job.repository_full_name, prNumber: job.pr_number ?? 0, headSha: job.fix_head_sha!, previewUrl: job.fix_preview_url!, resolvedBy: 'local fix preview (resolveFixTarget port)' },
      test: { testId: job.test_id, revision: job.test_revision, coverage: 'regression' },
    },
  });

  const cloud = {
    events,
    jobs: read,

    /** #273 request(), keyed by the check: the same key always returns the same job. */
    async requestVerifiedFix(input: RequestVerifiedFixInput): Promise<RequestedVerifiedFix> {
      const id = fixJobId(input.key);
      const existing = get(id);
      if (existing) { event(id, 'request-replay', input.key); return { jobId: id, created: false }; }
      if (!deps.workspace.optedIn) return { refused: 'FIX_DRAFT_OPT_IN_REQUIRED' };
      if (input.actorId !== deps.workspace.ownerActorId) return { refused: 'OWNER_REQUIRED' };
      const run = await deps.store.getRun(input.check.teamId, input.failed.runId);
      if (!run || statusOfRun(run) !== 'FAILED') return { refused: 'RUN_NOT_FAILED' };
      const pr = deps.publisher.pullRequest();
      if (input.check.prNumber !== deps.pr.number || input.check.repo !== deps.pr.repository) return { refused: 'PR_NOT_BOUND' };
      if (pr.headSha !== input.check.headSha) return { refused: 'PR_HEAD_CHANGED' };
      const steps = ((run.input?.steps ?? []) as TestStep[]);
      // The failed assertion is the saved step at the reported position (not the first step with its title).
      const position = input.failed.position;
      if (!Number.isInteger(position) || steps[position]?.type !== 'assert' || steps[position]?.title !== input.failed.assertion) return { refused: 'ASSERTION_NOT_IN_TEST' };
      const at = now();
      const job: LocalFixJob = {
        id, request_key: input.key, team_id: input.check.teamId, workspace_id: deps.workspace.id, project_id: input.check.projectId, integration_id: 'local',
        actor_id: input.actorId, state: 'REQUESTED', failure_code: null, failed_run_id: run.id, failed_attempt: input.check.attempt,
        assertion_step_id: `position:${position}`, meter_state: 'PENDING', test_id: input.failed.testId, test_hash: testHash({ steps }),
        repository_id: deps.pr.repositoryId, repository_full_name: deps.pr.repository, pr_number: deps.pr.number, pr_head_sha: pr.headSha, pr_head_ref: pr.headRef,
        fix_branch: null, fix_head_sha: null, fix_preview_url: null, verification_run_id: null, draft_pr_number: null, draft_pr_url: null,
        claim_id: null, claim_expires_at: null, claims_issued: 0, patch_json: null, patch_hash: null, rationale: null, model_id: null,
        expires_at: iso(at + verifiedFixPolicy.jobTtlMs), created_at: iso(at), updated_at: iso(at),
        test_revision: input.failed.revision, assertion_title: input.failed.assertion, assertion_position: position,
        failed_preview_url: input.check.previewUrl, verification_id: input.check.verificationId, draft_request_path: null,
      };
      write({ ...read(), [id]: job });
      event(id, 'requested', { key: input.key, failedRunId: run.id, assertion: input.failed.assertion, position });
      return { jobId: id, created: true };
    },

    /** #273 checkpoint(): one bounded, idempotent transition per call. */
    async checkpointVerifiedFix(ref: VerifiedFixRef): Promise<VerifiedFixCheckpoint> {
      let job = get(ref.jobId);
      if (!job || job.actor_id !== ref.actorId) throw new Error('Unknown fix job');
      if (job.draft_request_path || terminalVerifiedFixStates.has(job.state)) return { state: 'DONE', job: job.id, outcome: job.draft_request_path ? 'DRAFT_PREPARED' : job.state };
      if (Date.parse(job.expires_at) <= now()) return finish(job, 'EXPIRED', 'FIX_EXPIRED');
      switch (job.state) {
        case 'REQUESTED': {
          const state = deps.wallet.reserve(job);
          if (faults.afterReserve > 0) { faults.afterReserve--; event(job.id, 'fault-injected', 'after reserve'); throw new Error('Injected fault after the hold was written'); }
          if (state === 'INSUFFICIENT') return finish(job, 'REJECTED', 'RUN_ALLOWANCE_UNAVAILABLE');
          if (state !== 'RESERVED') return finish(job, 'REJECTED', `FIX_HOLD_${state}`);
          job = advance(job.id, { meter_state: 'RESERVED' });
          return issueClaim(job);
        }
        case 'CLAIMED': return issueClaim(job);
        case 'PATCH_PROPOSED': {
          const pr = deps.publisher.pullRequest();
          if (pr.headSha !== job.pr_head_sha) return finish(job, 'CANCELLED', 'PR_HEAD_CHANGED');
          const branch = fixBranchName(job.id);
          if (!isAllowedFixBranch(branch)) return finish(job, 'REJECTED', 'INVALID_FIX_BRANCH');
          const files = job.patch_json?.files ?? [];
          if (!files.length || files.some((f) => isForbiddenFixPath(f.path))) return finish(job, 'PATCH_INVALID', 'PATCH_REJECTED');
          const pushed = deps.publisher.pushFix({ branch, parentSha: job.pr_head_sha, files,
            message: `Fix the failure QA.army caught on #${job.pr_number}\n\nFailed Run: ${job.failed_run_id}\nVerified Fix job: ${job.id}` });
          advance(job.id, { state: 'PUSHED', fix_branch: branch, fix_head_sha: pushed.sha });
          return { state: 'WAIT' };
        }
        case 'PUSHED': {
          const target = await deps.resolveFixTarget(job.fix_head_sha!);
          if (!target) return { state: 'WAIT' };
          const runId = prCheckRunId(job.id, job.test_id, 1);
          const bound = deps.wallet.bind(job, runId);
          if (bound !== 'RESERVED') return finish(job, 'UNVERIFIED', `FIX_HOLD_${bound}`);
          if (faults.afterBind > 0) { faults.afterBind--; event(job.id, 'fault-injected', 'after bind'); throw new Error('Injected fault after the verification Run was bound'); }
          job = advance(job.id, { state: 'VERIFYING', fix_preview_url: target.url, verification_run_id: runId });
          return verifySpec(job);
        }
        case 'VERIFYING': return verifySpec(job);
        case 'VERIFIED': {
          const body = draftPrBody({ job, appOrigin: deps.appOrigin, workspaceSlug: deps.workspace.slug, rationale: job.rationale ?? '', changedFiles: job.patch_json!.files.length });
          const request = { repository: job.repository_full_name, repositoryId: job.repository_id, head: job.fix_branch!, base: job.pr_head_ref!, title: `QA.army verified fix for #${job.pr_number}`, body, draft: true };
          const path = join(deps.dir, 'draft-pr-request.json');
          writeFileSync(path, JSON.stringify(request, null, 2));
          writeFileSync(join(deps.dir, 'draft-pr-body.md'), body + '\n');
          job = advance(job.id, { draft_request_path: path });
          event(job.id, 'draft-prepared', { head: request.head, base: request.base, github: 'not written: opening the draft waits for the release owner' });
          return { state: 'DONE', job: job.id, outcome: 'DRAFT_PREPARED' };
        }
        default: return finish(job, 'CANCELLED', 'UNKNOWN_STATE');
      }
    },

    /** The Cloud alone decides VERIFIED: the same failed assertion, PASSED, judged on a frame, on the fix preview's Run. */
    async observeFixVerification(input: VerifiedFixRef & { runId: string | null; item: Partial<PrCheckItem> }): Promise<{ state: string }> {
      const job = get(input.jobId);
      if (!job) return { state: 'UNKNOWN' };
      if (input.item.status === 'CANCELLED') {
        if (terminalVerifiedFixStates.has(job.state)) return { state: job.state };
        const done = finish(job, 'CANCELLED', 'FIX_CANCELLED') as { outcome: string };
        return { state: done.outcome };
      }
      if (job.state !== 'VERIFYING') return { state: job.state };
      const { predKey } = simKeys(job);
      const unverified = (code: string, evaluated: boolean) => {
        simLedger.reconcileAttemptOutcome({
          job_id: job.id,
          claim_id: job.claim_id,
          outcome: 'UNVERIFIED',
          observed_fixed: [],
          observed_missed: evaluated ? [predKey] : [],
          passed: 0,
          total: evaluated ? 1 : 0,
          fix_head_sha: job.fix_head_sha,
          observed_at: iso(now()),
        });
        return { state: (finish(job, 'UNVERIFIED', code) as { outcome: string }).outcome };
      };
      if (input.runId === null && input.item.status === 'ERROR') {
        return unverified(input.item.reason?.slice(0, 120) || 'VERIFICATION_ADMISSION_FAILED', false);
      }
      if (input.runId !== job.verification_run_id) return unverified('VERIFICATION_RUN_MISMATCH', false);
      const run = await deps.store.getRun(job.team_id, input.runId!);
      const steps = ((run?.input?.steps ?? []) as TestStep[]);
      if (testHash({ steps }) !== job.test_hash || steps[job.assertion_position]?.title !== job.assertion_title) return unverified('TEST_REVISION_CHANGED', false);
      const same = input.item.assertions?.find((a) => a.position === job.assertion_position);
      event(job.id, 'verification-read', { runId: input.runId, status: input.item.status, assertion: same ?? null });
      if (input.item.status === 'PASSED' && same?.status === 'PASSED' && same.evaluated && same.judgedFrame) {
        simLedger.reconcileAttemptOutcome({
          job_id: job.id,
          claim_id: job.claim_id,
          outcome: 'VERIFIED',
          observed_fixed: [predKey],
          observed_missed: [],
          passed: 1,
          total: 1,
          fix_head_sha: job.fix_head_sha,
          observed_at: iso(now()),
        });
        advance(job.id, { state: 'VERIFIED' });
        return { state: 'VERIFIED' };
      }
      return unverified(`VERIFICATION_${input.item.status ?? 'UNKNOWN'}`, Boolean(same?.evaluated && same?.judgedFrame));
    },

    /** #273 claimMaterial(): the frozen Test, the failure, and the PR-changed files at the PR head. */
    async claimMaterial(ref: { jobId: string; claimId: string }) {
      const job = get(ref.jobId);
      if (!job || job.state !== 'CLAIMED' || job.claim_id !== ref.claimId || !job.claim_expires_at || Date.parse(job.claim_expires_at) <= now()) throw new Error('Fix claim is no longer current');
      const run = await deps.store.getRun(job.team_id, job.failed_run_id);
      if (!run) throw new Error('Failed Run missing');
      const pr = deps.publisher.pullRequest();
      if (pr.headSha !== job.pr_head_sha) throw new Error('Fix claim is no longer current');
      const paths = pr.changedPaths.filter((p) => !isForbiddenFixPath(p)).slice(0, 20);
      const files = deps.publisher.readFiles(job.pr_head_sha!, paths);
      const output = run.output && 'result' in run.output ? run.output : null;
      const { fingerprint } = simKeys(job);
      const simHistory = simLedger.selectContext({ fingerprint, testId: job.test_id, files: paths });
      return {
        job: { id: job.id, repository: job.repository_full_name, pr_number: job.pr_number ?? 0, pr_head_sha: job.pr_head_sha ?? '' },
        failure: {
          run_id: run.id,
          test: { id: job.test_id, title: (run.input as { testTitle?: string }).testTitle, steps: run.input?.steps ?? [] },
          outcome_summary: output?.description ?? run.error?.message ?? null,
          failed_steps: [`assert ${job.assertion_position + 1}: FAILED: ${job.assertion_title}`],
        },
        files: [...files].map(([path, content]) => ({ path, content })),
        sim_history: simHistory,
        policy: { max_files: verifiedFixPolicy.maxFiles, max_changed_lines: verifiedFixPolicy.maxChangedLines },
      };
    },

    /** #273 proposePatch(): the verbatim validatePatch decides; the Soldier never writes. */
    async proposePatch(ref: { jobId: string; claimId: string }, raw: { patch?: unknown; rationale?: unknown; model_id?: unknown }) {
      const job = get(ref.jobId);
      if (!job || job.state !== 'CLAIMED' || job.claim_id !== ref.claimId) throw new Error('Fix claim is no longer current');
      const rationale = typeof raw.rationale === 'string' ? raw.rationale.slice(0, 4000) : '';
      const modelId = typeof raw.model_id === 'string' ? raw.model_id : 'unknown';
      const { fingerprint, predKey } = simKeys(job);
      const provenance = {
        repository: job.repository_full_name,
        test_id: job.test_id,
        test_hash: job.test_hash,
        pr_number: job.pr_number ?? 0,
        pr_head_sha: job.pr_head_sha ?? '',
        fix_head_sha: job.fix_head_sha,
        model_id: modelId,
        domain: 'verified-fix',
      };
      const requested = Array.isArray((raw.patch as { files?: unknown })?.files)
        ? ((raw.patch as { files: { path?: unknown }[] }).files).map((f) => String(f?.path ?? ''))
        : [];
      try {
        const pr = deps.publisher.pullRequest();
        if (pr.headSha !== job.pr_head_sha) { finish(job, 'CANCELLED', 'PR_HEAD_CHANGED'); return { accepted: false, state: 'PR_HEAD_CHANGED' }; }
        const current = deps.publisher.readFiles(job.pr_head_sha!, requested.filter((p) => pr.changedPaths.includes(p) && !isForbiddenFixPath(p)).slice(0, verifiedFixPolicy.maxFiles));
        const { patch, hash, changedLines } = validatePatch(raw.patch, new Set(pr.changedPaths), current);
        simLedger.recordProposedAttempt({
          attempt_id: `${job.id}:${ref.claimId}`,
          fingerprint,
          problem_name: job.assertion_title,
          job_id: job.id,
          claim_id: ref.claimId,
          accepted: true,
          outcome: 'PENDING',
          what: rationale || 'Proposed minimal fix',
          files: patch.files.map((f) => f.path),
          predicted: [predKey],
          provenance,
          recorded_at: iso(now()),
        });
        advance(job.id, { state: 'PATCH_PROPOSED', patch_json: patch, patch_hash: hash, rationale, model_id: modelId });
        event(job.id, 'patch-accepted', { changedLines, hash, files: patch.files.map((f) => f.path) });
        return { accepted: true, state: 'PATCH_PROPOSED' };
      } catch (error) {
        simLedger.recordProposedAttempt({
          attempt_id: `${job.id}:${ref.claimId}`,
          fingerprint,
          problem_name: job.assertion_title,
          job_id: job.id,
          claim_id: ref.claimId,
          accepted: false,
          outcome: 'PATCH_INVALID',
          what: rationale || (error instanceof Error ? error.message : String(error)),
          files: requested,
          predicted: [predKey],
          provenance,
          recorded_at: iso(now()),
        });
        event(job.id, 'patch-rejected', error instanceof Error ? error.message : String(error));
        finish(job, 'PATCH_INVALID', 'PATCH_REJECTED');
        return { accepted: false, state: 'PATCH_REJECTED' };
      }
    },

    /** #274 soldier.mjs answerFixClaim, with the local Cloud in place of the PR worker Lambda. */
    async answerFixClaim(ref: VerifiedFixRef & { claimId: string }) {
      if (!/^fix_[a-f0-9]{32}$/.test(ref?.jobId ?? '') || !/^vfc_[a-f0-9]{32}$/.test(ref?.claimId ?? '')) throw new Error('Invalid fix claim');
      const material = await cloud.claimMaterial(ref);
      const rt = deps.soldier;
      const started = Date.now();
      const result = await hermes(rt, { ref, material, hermesRoot: rt.hermesRoot, soulPath: rt.soulPath, soulSha256: rt.soulSha256, model: rt.model, provider: rt.provider, baseUrl: rt.baseUrl, budgetSeconds: 280 });
      const usage = { inputTokens: result.inputTokens ?? null, outputTokens: result.outputTokens ?? null, costUsd: ((result.inputTokens ?? 0) * 3 + (result.outputTokens ?? 0) * 15) / 1e6, ms: Date.now() - started };
      event(ref.jobId, 'soldier-answered', { claimId: ref.claimId, model: result.model, patched: Boolean(result.patch), usage, rationale: result.rationale });
      writeFileSync(join(deps.dir, `soldier-${ref.claimId}.json`), JSON.stringify({ ...result, usage }, null, 2));
      if (!result?.patch) return { jobId: ref.jobId, accepted: false, state: 'NO_PATCH' };
      const decision = await cloud.proposePatch(ref, { patch: result.patch, rationale: String(result.rationale ?? ''), model_id: rt.model });
      return { jobId: ref.jobId, accepted: decision.accepted === true, state: String(decision.state) };
    },
  };

  function issueClaim(job: LocalFixJob): VerifiedFixCheckpoint {
    const live = job.state === 'CLAIMED' && job.claim_id && job.claim_expires_at && Date.parse(job.claim_expires_at) > now();
    if (live) return { state: 'WAIT' };
    if (job.claims_issued >= verifiedFixPolicy.maxClaimsPerJob) return finish(job, 'PATCH_INVALID', 'NO_PATCH_PROPOSED');
    const pr = deps.publisher.pullRequest();
    if (pr.state !== 'open' || pr.fork) return finish(job, 'REJECTED', 'PR_NOT_ELIGIBLE');
    if (pr.headSha !== job.pr_head_sha) return finish(job, 'CANCELLED', 'PR_HEAD_CHANGED');
    const claimId = `vfc_${randomBytes(16).toString('hex')}`;
    advance(job.id, { state: 'CLAIMED', claim_id: claimId, claim_expires_at: iso(now() + verifiedFixPolicy.claimTtlMs), claims_issued: job.claims_issued + 1 });
    return { state: 'PATCH', claim: { jobId: job.id, claimId, issuedAt: iso(now()) } };
  }

  return cloud;
}

/** #274 soldier.mjs hermes(): one fresh Hermes process per claim, result on fd 3. Glue: -B, and the local AWS profile env. */
function hermes(rt: SoldierRuntime, input: unknown): Promise<{ patch?: { files: { path: string; content: string }[] } | null; rationale?: string; model?: string; inputTokens?: number; outputTokens?: number }> {
  return new Promise((done, fail) => {
    const child = spawn(rt.python, ['-I', '-B', rt.harness], { env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', AWS_REGION: process.env.AWS_REGION ?? 'us-west-2', AWS_EC2_METADATA_V1_DISABLED: 'true', ...rt.env },
      stdio: ['pipe', 'ignore', 'pipe', 'pipe'], signal: AbortSignal.timeout(330_000), killSignal: 'SIGKILL' });
    const chunks: Buffer[] = []; let size = 0, err = '';
    (child.stdio[3] as NodeJS.ReadableStream).on('data', (c: Buffer) => { size += c.length; if (size > 1_048_576) child.kill('SIGKILL'); else chunks.push(c); });
    child.stderr!.on('data', (c) => { err = (err + c).slice(-2000); });
    child.on('error', () => fail(new Error('Hermes fix process unavailable')));
    child.on('close', (code) => {
      if (code !== 0 || size > 1_048_576) return fail(new Error(`Hermes fix process failed: ${err.split('\n').filter(Boolean).at(-1) ?? code}`.slice(0, 300)));
      try { done(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { fail(new Error('Hermes fix result unavailable')); }
    });
    child.stdin!.on('error', () => {});
    child.stdin!.end(JSON.stringify(input));
  });
}
