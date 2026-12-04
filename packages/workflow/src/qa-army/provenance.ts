// Which commit a build was cut from, and whether it contains a given merge: the hotfix check
// (a private ticket). A verdict on a hotfix means something only on a build that has the fix in it.
//
// The link from a build to its commit is the git tag fastlane pushes when it uploads a build,
// android/<app>/<config>/<versionName>/<versionCode> (aiqa-kmp-sdk's fastlane/helpers/
// AndroidPlatformHelper.rb, post_build). FAD's displayVersion is that versionName and its
// buildVersion the versionCode, so a FAD release names its own tag. Bitrise can't be the link:
// its build API gives commit_hash null for every pipeline-stage build of the QA.army Mobile app.
//
// The git questions go through CommitGraph, a seam with one implementation today: GitHub's REST
// API (githubCommitGraph). This service keeps no clone of aiqa-kmp-sdk, and one would be large
// (34,000+ tags), need its own deploy key on the host and a fetch before every check to see a tag
// pushed minutes ago. GitHub answers each question in one call against what is pushed right now.
// A checkout-backed graph (git rev-parse, git tag -l, git merge-base --is-ancestor) fits the
// same interface if the API ever stops being the better trade.
//
// When there's no tag (fastlane's tag push has failed silently since about 2026-10-09: its CI key is
// read-only), the commit is inferred instead, and every answer says so. aiqa-kmp-sdk stamps
// versionCode = SimpleDateFormat("3MMddHHmm") during Gradle (buildSrc RootProjectConfigurations.kt),
// so the build number holds the build's time to the minute, and release branches are named from the
// version (platform-create-release.yml): X.Y.0 is release/vX.Y, anything else release/vX.Y.Z. The
// branch's head at that time stands in for the checkout. That's weaker than a tag, so the answer is
// conservative near the merge (CHECKOUT_MARGIN_MS) and refused when the release notes disagree.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FadApp } from './builds.ts';

const run = promisify(execFile);

/** The repo the TEST Android builds are cut from. */
export const BUILD_REPO = 'QA-army/aiqa-kmp-sdk';

/** Each FAD app's place in fastlane's tags: android/<app>/<config>/... (BuildConfiguration.rb's tag_prefix). */
export const TAG_SCHEME: Readonly<Record<FadApp, { app: string; config: string }>> = {
  'arcade-android-test': { app: 'arcade', config: 'test' },
  'arcade-android-dev': { app: 'arcade', config: 'development' },
  'storefront-android-dev': { app: 'storefront', config: 'development' },
  'storefront-android-test': { app: 'storefront', config: 'test' },
};

/** How `head` stands to an earlier commit: has it, is older than it (an ancestor of it), or is on another line. */
export type Relation = 'contains' | 'predates' | 'diverged';

/** The git questions the hotfix check asks, whatever answers them. */
export interface CommitGraph {
  /** What it reads, for messages: 'GitHub QA-army/aiqa-kmp-sdk'. */
  readonly name: string;
  /** A commit by full or short SHA, with its committer time (ISO 8601), or null when the repo has no such commit. */
  commit(ref: string): Promise<{ sha: string; subject: string; committedAt: string } | null>;
  /** The commit a tag points at (an annotated tag is followed to its commit), or null when there's no such tag. */
  tagCommit(tag: string): Promise<string | null>;
  /** The tags under `prefix` whose names end with `suffix`. */
  tagsEndingWith(prefix: string, suffix: string): Promise<string[]>;
  /** How `head` stands to `commit`: 'contains' when `commit` is `head` or an ancestor of it. */
  relation(commit: string, head: string): Promise<Relation>;
  /** The newest commit on `branch` committed at or before `at`, or null when there's none (or no such branch). */
  branchHeadAt(branch: string, at: Date): Promise<{ sha: string; committedAt: string } | null>;
}

/** The build facts the check reads: a FetchedBuild has them all. */
export interface BuildRef {
  app: string;
  displayVersion: string;
  buildVersion: string;
  /** When FAD received the build (RFC 3339): the year, and the window, for reading the build number's time. */
  createTime?: string;
  /** The release notes' commit subjects: corroboration at most. */
  releaseNotes?: readonly string[];
}

/** The commit a build was cut from, and the tag that says so. */
export interface BuildCommit {
  tag: string;
  sha: string;
}

/** Where a build's commit came from: fastlane's tag (exact), or inference from its build number (weaker, and always labelled). */
export type ResolvedCommit =
  | { source: 'tag'; sha: string; tag: string }
  | {
      source: 'inferred-versioncode';
      sha: string;
      /** The release branch the version names. */
      branch: string;
      /** The build's time, read from its build number (UTC). */
      buildTime: string;
      /** When the branch head it stands in for was committed. */
      committedAt: string;
    };

/**
 * The final answer. `contains` lets a run go on; the rest refuse it: `predates` and `diverged` from
 * git ancestry, `uncertain` when an inferred build time is too close to the merge to tell, and
 * `conflict` when the release notes contradict an inferred answer.
 */
export type Outcome = Relation | 'uncertain' | 'conflict';

/** The answer to "does this build contain that merge?", with what it rests on. */
export interface Containment {
  contains: boolean;
  outcome: Outcome;
  /** What git ancestry said, before the margin and the release notes were weighed. */
  relation: Relation;
  commit: ResolvedCommit;
  mergeCommit: string;
  mergeSubject: string;
  mergeTime: string;
  /** The merge's PR number, when one of the build's release notes ends with it: supporting evidence. Null proves nothing. */
  notesListPr: number | null;
  /** The answer in words, naming the build and the merge (and, when inferred, both times). */
  message: string;
}

/**
 * Why the check couldn't answer: COMMIT_UNKNOWN (the merge SHA), BUILD_TIME_UNKNOWN and
 * BUILD_BRANCH_UNKNOWN (no tag, and the build number or version can't be read), BUILD_TAG_UNKNOWN (an
 * app with no tag scheme), PROVENANCE_UNAUTHORIZED (the token), PROVENANCE_UNAVAILABLE (GitHub, worth a retry).
 */
export class ProvenanceError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(code: string, message: string, retryable = false) {
    super(message);
    this.name = 'ProvenanceError';
    this.code = code;
    this.retryable = retryable;
  }
}

/** aiqa-kmp-sdk's versionCode, SimpleDateFormat("3MMddHHmm"): a literal 3, then month, day, hour and minute. */
export const VERSION_CODE = /^3(\d{2})(\d{2})(\d{2})(\d{2})$/;
/**
 * The zone of that time. The format sets none, so it is the build VM's: UTC on Bitrise's Linux stacks
 * (build 76582's arcade TEST stage started 19:01:13Z and stamped 311041918, 19:18).
 */
export const VERSION_CODE_ZONE = 'UTC';
/** How long after its build time FAD may receive a build; a createTime further off isn't this build's. */
export const MAX_UPLOAD_LAG_MS = 6 * 60 * 60_000;
/**
 * The build time is taken during Gradle, after the checkout: a merge committed less than this before
 * it may not be in the checkout, so an inferred `contains` that close is `uncertain`.
 */
export const CHECKOUT_MARGIN_MS = 60 * 60_000;

const short = (sha: string) => sha.slice(0, 7);
const minute = (iso: string) => `${iso.slice(0, 16)}Z`;

/** A build in words: 'arcade-android-test 10.4.5-test (311041918)'. */
export function buildWords(build: BuildRef): string {
  return `${build.app} ${build.displayVersion} (${build.buildVersion})`;
}

/** The tag fastlane pushed for this build, or null for an app with no tag scheme here. */
export function buildTag(build: BuildRef): string | null {
  const prefix = tagPrefix(build.app);
  return prefix ? `${prefix}/${build.displayVersion}/${build.buildVersion}` : null;
}

function tagPrefix(app: string): string | null {
  const scheme = Object.hasOwn(TAG_SCHEME, app) ? TAG_SCHEME[app as FadApp] : undefined;
  return scheme ? `android/${scheme.app}/${scheme.config}` : null;
}

/**
 * The commit `build` was cut from, by its fastlane tag; null when the repo has no tag for it.
 * The tag's name comes from the release, and a tag of the same build number under another version
 * name is taken too, since the number alone identifies a build of an app.
 */
export async function buildCommit(graph: CommitGraph, build: BuildRef): Promise<BuildCommit | null> {
  const prefix = tagPrefix(build.app);
  if (!prefix) throw new ProvenanceError('BUILD_TAG_UNKNOWN', `${build.app} has no fastlane tag scheme here (${Object.keys(TAG_SCHEME).join(', ')})`);
  const tag = `${prefix}/${build.displayVersion}/${build.buildVersion}`;
  const sha = await graph.tagCommit(tag);
  if (sha) return { tag, sha };
  for (const other of await graph.tagsEndingWith(`${prefix}/`, `/${build.buildVersion}`)) {
    const found = await graph.tagCommit(other);
    if (found) return { tag: other, sha: found };
  }
  return null;
}

/**
 * The time in a build number, as a Date. The year isn't in it, so it's the year that puts the time at
 * or before FAD's createTime and within MAX_UPLOAD_LAG_MS of it; a build number that isn't
 * 3MMddHHmm, or a time that fits no year, is refused (BUILD_TIME_UNKNOWN).
 */
export function decodeVersionCode(buildVersion: string, createTime: string | undefined): Date {
  const parts = VERSION_CODE.exec(buildVersion);
  if (!parts) throw new ProvenanceError('BUILD_TIME_UNKNOWN', `Build number ${buildVersion} isn't aiqa-kmp-sdk's 3MMddHHmm, so no build time can be read from it`);
  const [month, day, hour, min] = parts.slice(1).map(Number) as [number, number, number, number];
  const created = createTime ? Date.parse(createTime) : Number.NaN;
  if (Number.isNaN(created)) throw new ProvenanceError('BUILD_TIME_UNKNOWN', `Build ${buildVersion} has no upload time from FAD (createTime), so the year of its build number can't be told`);
  const year = new Date(created).getUTCFullYear();
  for (const y of [year, year - 1]) {
    const at = new Date(Date.UTC(y, month - 1, day, hour, min));
    const real = at.getUTCMonth() === month - 1 && at.getUTCDate() === day && at.getUTCHours() === hour && at.getUTCMinutes() === min;
    if (real && at.getTime() <= created && created - at.getTime() <= MAX_UPLOAD_LAG_MS) return at;
  }
  throw new ProvenanceError(
    'BUILD_TIME_UNKNOWN',
    `Build number ${buildVersion} reads as ${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}, which is no time at or up to ${MAX_UPLOAD_LAG_MS / 3_600_000} hours before FAD received it (${createTime})`,
  );
}

/** The release branch a version is cut on (platform-create-release.yml): X.Y.0 on release/vX.Y, X.Y.Z on release/vX.Y.Z. FAD's -test suffix is dropped. */
export function releaseBranch(displayVersion: string): string {
  const parts = /^(\d+)\.(\d+)\.(\d+)(?:-test)?$/.exec(displayVersion);
  if (!parts) throw new ProvenanceError('BUILD_BRANCH_UNKNOWN', `Version ${displayVersion} isn't a release version (X.Y.Z, or FAD's X.Y.Z-test), so no release branch can be named for it`);
  const [, major, minor, patch] = parts;
  return patch === '0' ? `release/v${major}.${minor}` : `release/v${major}.${minor}.${patch}`;
}

/** The commit a build was cut from: its fastlane tag when there is one, else inferred from its build number and version. */
export async function resolveBuildCommit(graph: CommitGraph, build: BuildRef): Promise<ResolvedCommit> {
  const tagged = await buildCommit(graph, build);
  if (tagged) return { source: 'tag', ...tagged };
  const at = decodeVersionCode(build.buildVersion, build.createTime);
  const branch = releaseBranch(build.displayVersion);
  const head = await graph.branchHeadAt(branch, at);
  if (!head) throw new ProvenanceError('BUILD_BRANCH_UNKNOWN', `${graph.name} has no commit on ${branch} at or before ${minute(at.toISOString())}, the time in build number ${build.buildVersion}`);
  return { source: 'inferred-versioncode', sha: head.sha, branch, buildTime: at.toISOString(), committedAt: head.committedAt };
}

/** A squash merge's PR number, from its subject's trailing "(#22616)". */
export function prNumber(subject: string): number | null {
  const found = /\(#(\d+)\)\s*$/.exec(subject);
  return found ? Number(found[1]) : null;
}

/** The PR number when one of the release notes ends with "(#<it>)", else null: null is no evidence either way (the notes hold only 30 commits). */
export function notesListPr(notes: readonly string[] | undefined, subject: string): number | null {
  const pr = prNumber(subject);
  if (pr === null || !notes?.length) return null;
  return notes.some((line) => line.trim().endsWith(`(#${pr})`)) ? pr : null;
}

/**
 * Whether `build` contains the commit `mergeRef` (a merge commit's SHA, full or short). From the
 * build's tag when it has one; else by inference from its build number, labelled as such, cautious
 * near the merge and refused when the release notes disagree. Throws ProvenanceError when it can't
 * answer at all.
 */
export async function buildContains(graph: CommitGraph, build: BuildRef, mergeRef: string): Promise<Containment> {
  const merge = await graph.commit(mergeRef);
  if (!merge) throw new ProvenanceError('COMMIT_UNKNOWN', `${graph.name} has no commit ${mergeRef}`);
  const words = buildWords(build);
  const mergeWords = `${short(merge.sha)} "${merge.subject}"`;
  const merged = minute(merge.committedAt);
  const listedPr = notesListPr(build.releaseNotes, merge.subject);
  const commit = await resolveBuildCommit(graph, build);
  const relation = await graph.relation(merge.sha, commit.sha);
  const done = (outcome: Outcome, message: string): Containment => ({
    contains: outcome === 'contains',
    outcome,
    relation,
    commit,
    mergeCommit: merge.sha,
    mergeSubject: merge.subject,
    mergeTime: merge.committedAt,
    notesListPr: listedPr,
    message,
  });

  if (commit.source === 'tag') {
    const cut = `cut from ${short(commit.sha)} (tag ${commit.tag})`;
    if (relation === 'contains') return done('contains', `${words}, ${cut}, contains ${mergeWords}`);
    if (relation === 'predates') return done('predates', `${words} predates ${mergeWords} (merged ${merged}): it was ${cut}, before the merge. Name a build cut after it`);
    return done('diverged', `${words} does not contain ${mergeWords}: it was ${cut}, on another line of history than the merge (develop, or another release branch)`);
  }

  const built = minute(commit.buildTime);
  const basis = `inferred, as fastlane pushed no tag: its build number says it was built at ${built} on ${commit.branch}, whose head then was ${short(commit.sha)}`;
  if (listedPr !== null && relation !== 'contains') {
    return done('conflict', `${words}: its release notes list #${listedPr}, but ${basis}, which ${relation === 'predates' ? 'predates' : 'does not contain'} ${mergeWords} (merged ${merged}). They disagree, so there is no answer. Name a build with a tag, or one cut well after the merge`);
  }
  if (relation === 'predates') return done('predates', `${words} predates ${mergeWords} (merged ${merged}), ${basis}. Name a build cut after the merge`);
  if (relation === 'diverged') return done('diverged', `${words} does not contain ${mergeWords} (merged ${merged}), ${basis}, on another line of history than the merge`);
  const lead = Date.parse(commit.buildTime) - Date.parse(merge.committedAt);
  if (lead < CHECKOUT_MARGIN_MS) {
    return done('uncertain', `Whether ${words} contains ${mergeWords} can't be told: ${basis}, only ${Math.max(0, Math.round(lead / 60_000))} minutes after the merge (${merged}), and its checkout came before that time. Name a build cut at least ${CHECKOUT_MARGIN_MS / 60_000} minutes after the merge`);
  }
  return done('contains', `${words} contains ${mergeWords} (merged ${merged}), ${basis}${listedPr !== null ? `, and its release notes list #${listedPr}` : ''}`);
}

type Fetch = typeof fetch;

export interface GithubGraphOptions {
  /** A token that can read the repo's contents; asked for on every call, so a token command can refresh it. */
  token: () => Promise<string>;
  /** owner/name (default BUILD_REPO). */
  repo?: string;
  fetch?: Fetch;
  /** GitHub's API root (default https://api.github.com). */
  api?: string;
}

/** CommitGraph over GitHub's REST API: refs, tags, commits and compare, one call per question. */
export function githubCommitGraph({ token, repo = BUILD_REPO, fetch: fetchImpl = fetch, api = 'https://api.github.com' }: GithubGraphOptions): CommitGraph {
  const name = `GitHub ${repo}`;
  const path = (ref: string) => ref.split('/').map(encodeURIComponent).join('/');
  /** The JSON at `url`, or null on 404 (and 422, GitHub's answer to a malformed SHA). */
  const get = async <T>(url: string): Promise<T | null> => {
    let res: Response;
    try {
      res = await fetchImpl(`${api}/repos/${repo}/${url}`, {
        headers: { Authorization: `Bearer ${await token()}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'qa-army-platform' },
      });
    } catch (error) {
      throw new ProvenanceError('PROVENANCE_UNAVAILABLE', `${name} could not be reached: ${(error as Error).message}`, true);
    }
    if (res.status === 404 || res.status === 422) return null;
    if (res.status === 401 || res.status === 403) throw new ProvenanceError('PROVENANCE_UNAUTHORIZED', `${name} refused the token (${res.status})`);
    if (!res.ok) throw new ProvenanceError('PROVENANCE_UNAVAILABLE', `${name} answered ${res.status}`, true);
    return (await res.json()) as T;
  };
  return {
    name,
    async commit(ref) {
      const body = await get<{ sha: string; commit: { message: string; committer: { date: string } } }>(`commits/${encodeURIComponent(ref)}`);
      return body ? { sha: body.sha, subject: body.commit.message.split('\n')[0]!.trim(), committedAt: body.commit.committer.date } : null;
    },
    async tagCommit(tag) {
      const ref = await get<{ object: { type: string; sha: string } }>(`git/ref/tags/${path(tag)}`);
      let object = ref?.object;
      // An annotated tag (fastlane's carry the changelog) points at a tag object; follow it to the commit.
      for (let hops = 0; object?.type === 'tag' && hops < 5; hops++) {
        object = (await get<{ object: { type: string; sha: string } }>(`git/tags/${object.sha}`))?.object;
      }
      return object?.type === 'commit' ? object.sha : null;
    },
    async tagsEndingWith(prefix, suffix) {
      const refs = (await get<{ ref: string }[]>(`git/matching-refs/tags/${path(prefix)}`)) ?? [];
      return refs.map((r) => r.ref.replace(/^refs\/tags\//, '')).filter((tag) => tag.endsWith(suffix));
    },
    async relation(commit, head) {
      // base...head: "ahead" or "identical" means base is head or one of its ancestors.
      const body = await get<{ status: string }>(`compare/${commit}...${head}?per_page=1`);
      if (!body) throw new ProvenanceError('COMMIT_UNKNOWN', `${name} can't compare ${short(commit)} with ${short(head)}`);
      if (body.status === 'ahead' || body.status === 'identical') return 'contains';
      if (body.status === 'behind') return 'predates';
      if (body.status === 'diverged') return 'diverged';
      throw new ProvenanceError('PROVENANCE_UNAVAILABLE', `${name} compared ${short(commit)} with ${short(head)} as "${body.status}"`, true);
    },
    async branchHeadAt(branch, at) {
      const body = await get<Array<{ sha: string; commit: { committer: { date: string } } }>>(`commits?sha=${encodeURIComponent(branch)}&until=${encodeURIComponent(at.toISOString())}&per_page=1`);
      const head = body?.[0];
      return head ? { sha: head.sha, committedAt: head.commit.committer.date } : null;
    },
  };
}

/**
 * The worker's commit graph from its environment, or undefined for none: QA_ARMY_GITHUB_TOKEN, or
 * QA_ARMY_GITHUB_TOKEN_COMMAND (a command run per check, as QA_ARMY_FAD_TOKEN_COMMAND is: on a laptop
 * scripts/github-token.sh, which prints the gh login's token), with read access to
 * QA_ARMY_BUILD_REPO (default QA-army/aiqa-kmp-sdk).
 */
export function commitGraphFromEnv(env: NodeJS.ProcessEnv, fetchImpl: Fetch = fetch): CommitGraph | undefined {
  const repo = env.QA_ARMY_BUILD_REPO?.trim() || BUILD_REPO;
  const command = env.QA_ARMY_GITHUB_TOKEN_COMMAND?.trim();
  const fixed = env.QA_ARMY_GITHUB_TOKEN?.trim();
  const token = command ? async () => (await run(command, [], { env, timeout: 30_000 })).stdout.trim() : fixed ? async () => fixed : undefined;
  return token ? githubCommitGraph({ token, repo, fetch: fetchImpl }) : undefined;
}
