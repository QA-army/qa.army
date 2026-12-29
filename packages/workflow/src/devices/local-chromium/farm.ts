// The Web lane's farm (devices/farm.ts): a Chromium browser that e2e's web engine starts on this worker
// for each attempt (https://e2e.com/docs/web). It owns, as every farm does, how the engine's session
// reaches its device (the e2e target and the run's target URL) and its own evidence: e2e records a Web
// attempt as WebM, one file per page (https://e2e.com/docs/debugging), and the reference engine keeps
// only an MP4 as the run's video (runs/e2e/evidence.ts VIDEO_FILE), so collect() turns the attempt's
// recording into that MP4 with ffmpeg and keeps the original WebM beside it, under its report digest.
// e2e closes its own browser at the end of each attempt (the report's attempt.cleanup). A worker that
// dies mid-attempt does not: the reference runner starts e2e in its own process group (suite-engine.ts
// spawnRunner, detached), so e2e and its Chromium outlive the worker and keep running (and calling the
// model) beside the attempt Temporal schedules again. pgidRecordingSpawn records each runner's process
// group beside its log, and prepare() and sweep() stop any group of the run still alive, as a device
// farm sweeps a session a crash left open. No vendor credential is involved.
import { execFile } from 'node:child_process';
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { FetchedBuild } from '../../qa-army/builds.ts';
import { EngineError, type RunJob } from '../../runs/engine.ts';
import { screenshotReplayFilter, viewportFromRunJob, webViewportEnv } from '../../runs/web-viewport.ts';
import type { EvidenceStore } from '../../runs/evidence.ts';
import { VIDEO_FILE } from '../../runs/e2e/evidence.ts';
import type { SpawnRunner } from '../../runs/e2e/suite-engine.ts';
import type { DeviceFarm, FarmCollectInput, FarmDevice, FarmSession } from '../farm.ts';

/**
 * Runs ffmpeg and always waits for the child process to exit (`close`) before settling,
 * even when `signal` aborts it, so temp-file cleanup never races with a live ffmpeg process.
 */
function runFfmpeg(file: string, args: readonly string[], options: { timeout: number; signal?: AbortSignal }): Promise<void> {
  return new Promise((resolveRun, rejectRun) => {
    if (options.signal?.aborted) {
      rejectRun(new Error('ffmpeg aborted before start'));
      return;
    }
    let settled = false;
    let aborted = false;
    let killTimer: NodeJS.Timeout | undefined;
    const child = execFile(file, args, { timeout: options.timeout }, () => {});
    const onAbort = () => {
      aborted = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // already exited
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
      }, 2_000);
      killTimer.unref?.();
    };
    const cleanup = () => {
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectRun(error);
    });
    child.once('close', (code, sig) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (aborted) rejectRun(new Error(`ffmpeg aborted (${sig ?? code ?? 'stopped'})`));
      else if (code === 0) resolveRun();
      else rejectRun(new Error(`ffmpeg exited ${code ?? sig ?? 'unknown'}`));
    });
  });
}

/** The e2e target in e2e/web/e2e.config.ts. */
export const WEB_TARGET = 'web-chromium';
/** The attempt's original recording, kept beside the MP4 so its bytes match the e2e report's sha256. */
export const WEB_RECORDING_FILE = 'recording.webm';
/** Beside the attempt's runner.log (<workDir>/<runId>/<attempt>/): the runner's process group. */
export const RUNNER_PGID_FILE = 'runner.pgid';
/** How long a left-over runner gets to stop on SIGTERM before its group is killed. */
const STOP_GRACE_MS = 5_000;

/**
 * The reference spawnRunner, with the runner's process group written down first: a shell, the leader of
 * the new group (spawnRunner spawns detached), writes its own PID (= the group's ID) and execs the
 * runner in place, so the PID, the group, the pipes and the exit code stay the runner's own.
 */
export function pgidRecordingSpawn(spawnRunner: SpawnRunner): SpawnRunner {
  return (command, args, options) =>
    spawnRunner('/bin/sh', ['-c', 'printf %s "$$" > "$0" && exec "$@"', join(dirname(options.logFile), RUNNER_PGID_FILE), command, ...args], options);
}

const groupAlive = (pgid: number): boolean => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
};

const VERCEL_BYPASS_SECRET_RE = /^[A-Za-z0-9]{32}$/;

export interface PreviewHeadersResult {
  readonly targetOrigin: string;
  readonly vercelBypassSecret?: string;
}

export type PreviewHeaderResolver = (job: {
  readonly runId: string;
  readonly teamId: string;
  readonly projectId: string;
  readonly targetUrl: string;
}) => Promise<PreviewHeadersResult | null>;

/**
 * Resolves and validates an origin-scoped Vercel preview bypass secret.
 * Returns undefined unless the resolved origin exactly matches targetUrl's origin
 * and the token matches the 32-character alphanumeric Vercel bypass secret format.
 */
export async function resolveValidatedVercelBypassSecret(
  resolver: PreviewHeaderResolver | undefined,
  job: {
    readonly runId: string;
    readonly teamId: string;
    readonly projectId: string;
    readonly targetUrl: string;
  },
): Promise<string | undefined> {
  if (!resolver) return undefined;
  const resolved = await resolver(job);
  if (!resolved?.vercelBypassSecret) return undefined;
  let targetOrigin: string;
  try {
    targetOrigin = new URL(job.targetUrl).origin;
  } catch {
    return undefined;
  }
  if (resolved.targetOrigin !== targetOrigin) return undefined;
  if (!VERCEL_BYPASS_SECRET_RE.test(resolved.vercelBypassSecret)) return undefined;
  return resolved.vercelBypassSecret;
}

export interface LocalChromiumFarmOptions {
  /** The e2e project the engine runs (<e2eRoot>/e2e/mobile, which the Web worker points at e2e/web). */
  projectDir: string;
  evidence: EvidenceStore;
  /** ffmpeg on PATH by default, as for the reference's recording previews. */
  ffmpeg?: string;
  /** The engine's workDir, where pgidRecordingSpawn writes each attempt's runner group. Unset: nothing is stopped. */
  workDir?: string;
  /** Optional origin-scoped preview bypass header resolver for protected Vercel previews. */
  resolvePreviewHeaders?: PreviewHeaderResolver;
  /** The proxy a Run's browser must use. Unset: the browser connects by itself. */
  proxyServer?: (runId: string) => Promise<string>;
}

/** The web "build": the PR preview the run targets. Nothing is installed; the URL is the artifact. */
export function previewBuild(job: Pick<RunJob, 'targetUrl'>): FetchedBuild {
  return { app: 'web', appId: 'web', displayVersion: 'preview', buildVersion: '0', createTime: new Date(0).toISOString(), path: job.targetUrl ?? '', sha256: '' };
}

export class LocalChromiumFarm implements DeviceFarm {
  readonly name = 'local-chromium';
  readonly #o: LocalChromiumFarmOptions;

  constructor(options: LocalChromiumFarmOptions) {
    this.#o = options;
  }

  async preflight(): Promise<void> {}

  async prepare(job: RunJob, _build: FetchedBuild): Promise<FarmSession> {
    // A runner of this run a lost worker left behind: a new attempt is starting, so that one is over.
    await this.#stopRunners(job.runId);
    if (job.platform !== 'web') throw new EngineError('PLATFORM_UNSUPPORTED', `The Web lane runs web tests only (this one is ${job.platform})`, { stage: 'dispatch' });
    if (!job.targetUrl) throw new EngineError('TARGET_URL_MISSING', 'The run has no target URL, so the Web lane has nothing to open', { stage: 'dispatch' });
    const bypassSecret = await resolveValidatedVercelBypassSecret(this.#o.resolvePreviewHeaders, {
      runId: job.runId,
      teamId: job.teamId,
      projectId: job.projectId,
      targetUrl: job.targetUrl,
    });
    const device: FarmDevice = { provider: 'e2e web (Playwright Chromium)', name: 'Chromium', os: `${platform()} ${arch()}`, kind: 'real' };
    const viewport = viewportFromRunJob(job);
    const proxyServer = await this.#o.proxyServer?.(job.runId);
    return {
      target: WEB_TARGET,
      env: {
        QAARMY_TARGET_URL: job.targetUrl,
        ...(viewport ? { QAARMY_VIEWPORT: webViewportEnv(viewport) } : {}),
        ...(bypassSecret ? { QAARMY_VERCEL_BYPASS_SECRET: bypassSecret } : {}),
        ...(proxyServer ? { QAARMY_PROXY_SERVER: proxyServer } : {}),
      },
      device,
      appRef: job.targetUrl,
    };
  }

  /** The attempt's WebM (the newest attempt of this run), kept as is and as the run's MP4, with a screenshot-to-MP4 fallback when no WebM exists (e.g. remote ODR CDP). Never changes the verdict. */
  async collect(job: RunJob, input: FarmCollectInput): Promise<FarmDevice | void> {
    const runDir = join(this.#o.projectDir, '.e2e', 'qaarmy', job.runId);
    const attempts = (await readdir(runDir).catch(() => [] as string[])).filter((name) => name.startsWith('attempt-'));
    const newest = (await Promise.all(attempts.map(async (name) => ({ name, at: (await stat(join(runDir, name))).mtimeMs })))).sort((a, b) => b.at - a.at)[0];
    if (!newest) return;
    const outDir = join(runDir, newest.name);
    const report = JSON.parse(await readFile(join(outDir, 'report.json'), 'utf8').catch(() => '{}')) as {
      run?: {
        results?: {
          kind?: string;
          attempts?: {
            steps?: { artifacts?: string[] }[];
            artifacts?: { kind?: string; path?: string; sha256?: string }[];
          }[];
        }[];
      };
    };
    const attempt = report.run?.results?.find((r) => r.kind === 'test')?.attempts?.at(-1);
    const video = attempt?.artifacts?.find((a) => a.kind === 'video' && a.path?.endsWith('.webm'));
    const webm = video?.path ? join(outDir, 'results', video.path) : null;
    const original = webm ? await readFile(webm).catch(() => null) : null;
    if (original && webm) {
      const mp4 = join(outDir, 'replay.mp4');
      const transcodeAbort = new AbortController();
      const forwardAbort = () => transcodeAbort.abort(input.signal.reason);
      if (input.signal.aborted) forwardAbort();
      else input.signal.addEventListener('abort', forwardAbort, { once: true });
      const transcode = async (): Promise<boolean> => {
        try {
          await runFfmpeg(
            this.#o.ffmpeg ?? 'ffmpeg',
            [
              '-y',
              '-loglevel',
              'error',
              '-i',
              webm,
              '-c:v',
              'libx264',
              '-preset',
              'ultrafast',
              '-crf',
              '28',
              '-threads',
              '2',
              '-pix_fmt',
              'yuv420p',
              '-movflags',
              '+faststart',
              '-an',
              mp4,
            ],
            { timeout: 240_000, signal: transcodeAbort.signal },
          );
          const mp4Bytes = await readFile(mp4);
          if (mp4Bytes.byteLength > 0) {
            await this.#o.evidence.put(job.teamId, job.runId, VIDEO_FILE, mp4Bytes, { mediaType: 'video/mp4' });
            return true;
          }
          return false;
        } catch (error) {
          console.warn(`qa-army worker: run ${job.runId} kept its WebM; the MP4 replay could not be made: ${String(error).slice(0, 200)}`);
          return false;
        } finally {
          await rm(mp4, { force: true });
        }
      };
      try {
        const webmPromise = this.#o.evidence.put(job.teamId, job.runId, WEB_RECORDING_FILE, original, { mediaType: 'video/webm' });
        webmPromise.catch(() => transcodeAbort.abort());
        const [webmResult, mp4Result] = await Promise.allSettled([webmPromise, transcode()]);
        if (webmResult.status === 'rejected') throw webmResult.reason;
        if (mp4Result.status === 'rejected') throw mp4Result.reason;
        if (mp4Result.value) return;
      } finally {
        input.signal.removeEventListener('abort', forwardAbort);
      }
    }

    const resultsDir = resolve(outDir, 'results');
    const seen = new Set<string>();
    const pngs: string[] = [];
    const addPng = async (candidate: string) => {
      const abs = resolve(resultsDir, candidate);
      const rel = relative(resultsDir, abs);
      if (rel.startsWith('..') || isAbsolute(rel)) return;
      if (!abs.toLowerCase().endsWith('.png') || seen.has(abs)) return;
      const isFile = await stat(abs).then((s) => s.isFile(), () => false);
      if (!isFile) return;
      seen.add(abs);
      pngs.push(abs);
    };

    for (const step of attempt?.steps ?? []) {
      for (const path of step.artifacts ?? []) {
        if (typeof path === 'string') await addPng(path);
      }
    }
    for (const artifact of attempt?.artifacts ?? []) {
      if (artifact.kind === 'screenshot' && typeof artifact.path === 'string') {
        await addPng(artifact.path);
      }
    }
    const scanResults = async (dir: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      for (const entry of entries) {
        const next = join(dir, entry.name);
        if (entry.isDirectory()) await scanResults(next);
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) await addPng(next);
      }
    };
    await scanResults(resultsDir);

    if (pngs.length === 0) return;

    const escapeConcat = (filePath: string) => filePath.replace(/'/g, "'\\''");
    const concatLines = pngs.flatMap((filePath) => [`file '${escapeConcat(filePath)}'`, 'duration 1.5']);
    concatLines.push(`file '${escapeConcat(pngs.at(-1)!)}'`);
    const concatFile = join(outDir, 'concat.txt');
    const mp4 = join(outDir, 'replay.mp4');
    try {
      await writeFile(concatFile, `${concatLines.join('\n')}\n`, 'utf8');
      await runFfmpeg(
        this.#o.ffmpeg ?? 'ffmpeg',
        [
          '-y',
          '-loglevel',
          'error',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          concatFile,
          '-vf',
          screenshotReplayFilter(viewportFromRunJob(job)),
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '28',
          '-threads',
          '2',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          '-an',
          mp4,
        ],
        { timeout: 120_000, signal: input.signal },
      );
      await this.#o.evidence.put(job.teamId, job.runId, VIDEO_FILE, await readFile(mp4), { mediaType: 'video/mp4' });
    } catch (error) {
      console.warn(`qa-army worker: run ${job.runId} could not build screenshot MP4 replay: ${String(error).slice(0, 200)}`);
    } finally {
      await rm(concatFile, { force: true });
      await rm(mp4, { force: true });
    }
  }

  async sweep(runId: string): Promise<void> {
    await this.#stopRunners(runId);
  }

  async sweepRunnerProcesses(runId: string): Promise<void> {
    await this.#stopRunners(runId);
  }

  /** Stops every recorded runner group of the run still alive: SIGTERM (e2e closes its browser), then SIGKILL. */
  async #stopRunners(runId: string): Promise<string[]> {
    if (!this.#o.workDir) return [];
    const runDir = join(this.#o.workDir, runId);
    const stopped: string[] = [];
    for (const attempt of await readdir(runDir).catch(() => [] as string[])) {
      const file = join(runDir, attempt, RUNNER_PGID_FILE);
      const pgid = Number(await readFile(file, 'utf8').catch(() => ''));
      if (!Number.isInteger(pgid) || pgid <= 1) continue;
      if (groupAlive(pgid)) {
        try {
          process.kill(-pgid, 'SIGTERM');
        } catch {
          // gone already
        }
        for (const until = Date.now() + STOP_GRACE_MS; groupAlive(pgid) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 100));
        if (groupAlive(pgid)) {
          try {
            process.kill(-pgid, 'SIGKILL');
          } catch {
            // gone already
          }
        }
        stopped.push(attempt);
        console.warn(`qa-army worker: run ${runId}: stopped the e2e runner a lost attempt left running (${attempt}, process group ${pgid})`);
      }
      // A group that has ended is never signalled again: its ID may be reused.
      await rm(file, { force: true });
    }
    return stopped;
  }

  /** The worker's Test Account pool and any parent preview bypass / CDP / ODR secrets never reach e2e: the engine/farm injects per-run values after this. */
  scrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return Object.fromEntries(
      Object.entries(env).filter(
        ([key]) =>
          key !== 'QA_ARMY_TEST_USERS'
          && !key.startsWith('QA_ARMY_USER_')
          && key !== 'QAARMY_VERCEL_BYPASS_SECRET'
          && key !== 'QAARMY_CDP_ENDPOINT'
          && key !== 'QA_ARMY_ODR_BROWSER_POOLS'
          && key !== 'HYPERBROWSER_API_KEY'
          && key !== 'BROWSERBASE_API_KEY'
          && key !== 'BROWSERBASE_PROJECT_ID'
          && key !== 'STEEL_API_KEY'
          && key !== 'KERNEL_API_KEY',
      ),
    );
  }
}
