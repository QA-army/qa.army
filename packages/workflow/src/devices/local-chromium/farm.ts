// The Web lane's farm (devices/farm.ts): a Chromium browser that e2e's web engine starts on this worker
// for each attempt (https://e2e.com/docs/web). It owns, as every farm does, how the engine's session
// reaches its device (the e2e target and the run's target URL) and its own evidence: e2e records a Web
// attempt as WebM, one file per page (https://e2e.com/docs/debugging), and the reference engine keeps
// only an MP4 as the run's video (runs/e2e/evidence.ts VIDEO_FILE), so collect() turns the attempt's
// recording into that MP4 with ffmpeg and keeps the original WebM beside it, under its report digest.
// e2e closes its own browser at the end of each attempt (the report's attempt.cleanup), so there is
// no session to sweep. No vendor credential is involved.
import { execFile } from 'node:child_process';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FetchedBuild } from '../../qa-army/builds.ts';
import { EngineError, type RunJob } from '../../runs/engine.ts';
import type { EvidenceStore } from '../../runs/evidence.ts';
import { VIDEO_FILE } from '../../runs/e2e/evidence.ts';
import type { DeviceFarm, FarmCollectInput, FarmDevice, FarmSession } from '../farm.ts';

const run = promisify(execFile);

/** The e2e target in e2e/web/e2e.config.ts. */
export const WEB_TARGET = 'web-chromium';
/** The attempt's original recording, kept beside the MP4 so its bytes match the e2e report's sha256. */
export const WEB_RECORDING_FILE = 'recording.webm';

export interface LocalChromiumFarmOptions {
  /** The e2e project the engine runs (<e2eRoot>/e2e/mobile, which the Web worker points at e2e/web). */
  projectDir: string;
  evidence: EvidenceStore;
  /** ffmpeg on PATH by default, as for the reference's recording previews. */
  ffmpeg?: string;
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
    if (job.platform !== 'web') throw new EngineError('PLATFORM_UNSUPPORTED', `The Web lane runs web tests only (this one is ${job.platform})`, { stage: 'dispatch' });
    if (!job.targetUrl) throw new EngineError('TARGET_URL_MISSING', 'The run has no target URL, so the Web lane has nothing to open', { stage: 'dispatch' });
    const device: FarmDevice = { provider: 'e2e web (Playwright Chromium)', name: 'Chromium', os: `${platform()} ${arch()}`, kind: 'real' };
    return { target: WEB_TARGET, env: { QAARMY_TARGET_URL: job.targetUrl }, device, appRef: job.targetUrl };
  }

  /** The attempt's WebM (the newest attempt of this run), kept as is and as the run's MP4. Never changes the verdict. */
  async collect(job: RunJob, input: FarmCollectInput): Promise<FarmDevice | void> {
    const runDir = join(this.#o.projectDir, '.e2e', 'qaarmy', job.runId);
    const attempts = (await readdir(runDir).catch(() => [] as string[])).filter((name) => name.startsWith('attempt-'));
    const newest = (await Promise.all(attempts.map(async (name) => ({ name, at: (await stat(join(runDir, name))).mtimeMs })))).sort((a, b) => b.at - a.at)[0];
    if (!newest) return;
    const outDir = join(runDir, newest.name);
    const report = JSON.parse(await readFile(join(outDir, 'report.json'), 'utf8').catch(() => '{}')) as {
      run?: { results?: { kind?: string; attempts?: { artifacts?: { kind?: string; path?: string; sha256?: string }[] }[] }[] };
    };
    const attempt = report.run?.results?.find((r) => r.kind === 'test')?.attempts?.at(-1);
    const video = attempt?.artifacts?.find((a) => a.kind === 'video' && a.path?.endsWith('.webm'));
    if (!video?.path) return;
    const webm = join(outDir, 'results', video.path);
    const original = await readFile(webm).catch(() => null);
    if (!original) return;
    await this.#o.evidence.put(job.teamId, job.runId, WEB_RECORDING_FILE, original, { mediaType: 'video/webm' });
    const mp4 = join(outDir, 'replay.mp4');
    try {
      await run(this.#o.ffmpeg ?? 'ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', mp4], { timeout: 120_000, signal: input.signal });
      await this.#o.evidence.put(job.teamId, job.runId, VIDEO_FILE, await readFile(mp4), { mediaType: 'video/mp4' });
    } catch (error) {
      console.warn(`qa-army worker: run ${job.runId} kept its WebM; the MP4 replay could not be made: ${String(error).slice(0, 200)}`);
    } finally {
      await rm(mp4, { force: true });
    }
  }

  async sweep(_runId: string): Promise<void> {}

  scrubEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return env;
  }
}
