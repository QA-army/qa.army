// Stateless specialist Midscene vision runner (`qaarmy-midscene`): executes web Tests using
// `@midscene/web` (`PlaywrightAgent`) over local Chromium or ODR cloud browsers without Bedrock
// AgentCore or Nova Act. Writes the same `steps.json`, step PNGs, and `video.mp4` contract as `E2eDeviceEngine`.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { StepResult, TestOutput, TestStep } from '@qa-army-platform/contracts';
import { chromium, PlaywrightAgent, type Browser, type BrowserContext, type Page } from '@qa-army/runner/midscene';
import type { DeviceFarm, FarmSession } from '../../devices/farm.ts';
import { notePageRequests } from '../../devices/local-chromium/page-requests.ts';
import { previewBuild } from '../../devices/local-chromium/farm.ts';
import type { EvidenceFacts } from '../../status/run-status.ts';
import { type Engine, type EngineContext, EngineError, type EngineResult, type RunJob } from '../engine.ts';
import { type EvidenceStore, redactLogLine } from '../evidence.ts';
import { SignInSiteError, signInSites, withSavedPassword } from '../sign-in-scope.ts';
import { liveViewHiddenFor, resolveEffectiveCapturePolicy } from '../e2e/device-engine.ts';
import { pushNewest, startLiveActivityPublisher } from '../live-activity.ts';
import { publishSessionLiveCapability, startPageLiveFramePublisher } from '../live-frame.ts';
import { CONSOLE_NDJSON_FILE, NETWORK_NDJSON_FILE, VIDEO_FILE } from '../e2e/evidence.ts';
import { scrubSecrets } from '../e2e/substeps.ts';
import {
  recordBoundedStepActivity,
  replayOffsetFrom,
  truncateActivityText,
  type SessionEndpointResolver,
  type StepActivityType,
  type StepAttemptActivity,
  type StepAttemptFailureCode,
  type StepAttemptInput,
  type StepAttemptStatus,
  type StepAttemptSummary,
  type StepJudgedFrom,
  type StepLiveActivity,
  type StepRunEventV2,
  type StepRunnerContext,
  type StepRunnerPort,
  type StepSubstepFacts,
  type StepSubstepSource,
} from '../session-handle.ts';
import {
  STEPS_FILE,
  toOutputSteps,
  toStepResults,
  type StepActivity,
  type StepStatus,
  type StepType,
  type StoredStep,
  type StoredSteps,
} from '../steps.ts';

const execFileAsync = promisify(execFile);

/** Max in-flight per-step PNG uploads for one MidsceneDeviceEngine run. */
export const MIDSCENE_STEP_PNG_PUT_CONCURRENCY = 4;

/**
 * Starts evidence puts without waiting for each one, capped so a long Test cannot open
 * unbounded uploads. Rejections are retained for `flush()`; the settlement handler keeps a
 * late failure from becoming an unhandled rejection before `steps.json` is written.
 */
class BoundedEvidencePutQueue {
  readonly #limit: number;
  #active = 0;
  readonly #waiters: Array<() => void> = [];
  readonly #pending: Promise<void>[] = [];
  #failure: unknown;

  constructor(limit: number) {
    this.#limit = Math.max(1, Math.floor(limit));
  }

  enqueue(task: () => Promise<unknown>): void {
    const started = this.#run(task);
    this.#pending.push(
      started.then(
        () => undefined,
        (err: unknown) => {
          this.#failure ??= err;
        },
      ),
    );
  }

  async #run(task: () => Promise<unknown>): Promise<void> {
    while (this.#active >= this.#limit) {
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
      });
    }
    this.#active += 1;
    try {
      await task();
    } finally {
      this.#active -= 1;
      this.#waiters.shift()?.();
    }
  }

  throwIfFailed(): void {
    if (this.#failure !== undefined) throw this.#failure;
  }

  async flush(): Promise<void> {
    await Promise.all(this.#pending);
    this.throwIfFailed();
  }
}

export interface MidsceneAgentLike {
  aiAct(prompt: string, opt?: { abortSignal?: AbortSignal }): Promise<unknown>;
  aiAssert(assertion: string, msg?: string, opt?: unknown): Promise<unknown>;
  aiBoolean?(prompt: string, opt?: { abortSignal?: AbortSignal }): Promise<boolean>;
  destroy(): Promise<void> | void;
}

export interface MidsceneDeviceEngineOptions {
  readonly farm: DeviceFarm;
  readonly evidence: EvidenceStore;
  readonly workDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly backend?: string;
  readonly ffmpeg?: string;
  readonly user?: (ref: string) => { email: string; password: string; otp?: string; origins?: readonly string[] } | undefined | Promise<{ email: string; password: string; otp?: string; origins?: readonly string[] } | undefined>;
  readonly needsUser?: ((job: RunJob) => boolean) | boolean;
  readonly createAgent?: (page: Page, modelConfig: Record<string, string>) => MidsceneAgentLike;
  readonly launcher?: Pick<typeof chromium, 'launch' | 'connectOverCDP'>;
  /** When true and connecting over CDP, attach to `browser.contexts()[0]` and its active non-closed page without closing them on exit. */
  readonly reuseExistingPage?: boolean;
}

export interface AttachedMidsceneCdpPage {
  readonly browser: Browser;
  readonly browserContext: BrowserContext;
  readonly page: Page;
  /** True when attached to an existing host-owned context/page that must remain open after CDP disconnect. */
  readonly reusedExisting: boolean;
  /** Disconnects the CDP client without closing the host-owned context/page when `reusedExisting` is true. */
  disconnect(): Promise<void>;
}

/**
 * Connects Midscene to a Chromium CDP endpoint. When `reuseExistingPage` is true, attaches directly
 * to `browser.contexts()[0]` and its active non-closed page (`pages().at(-1)`) instead of creating
 * a fresh blank context, and disconnects only the CDP transport on exit.
 */
export async function attachMidsceneCdpPage(
  launcher: Pick<typeof chromium, 'connectOverCDP'>,
  cdpEndpoint: string,
  options: {
    readonly reuseExistingPage?: boolean;
    readonly viewport?: { readonly width: number; readonly height: number };
    readonly extraHTTPHeaders?: Readonly<Record<string, string>>;
  } = {},
): Promise<AttachedMidsceneCdpPage> {
  const browser = await launcher.connectOverCDP(cdpEndpoint);
  const existingContexts = typeof browser.contexts === 'function' ? browser.contexts() : [];
  const existingContext = options.reuseExistingPage ? existingContexts[0] : undefined;

  if (options.reuseExistingPage && existingContext) {
    const pages = typeof existingContext.pages === 'function' ? existingContext.pages() : [];
    const activePages = pages.filter((p) => typeof p.isClosed !== 'function' || !p.isClosed());
    const page = activePages.at(-1) ?? (await existingContext.newPage());
    let disconnected = false;
    return {
      browser,
      browserContext: existingContext,
      page,
      reusedExisting: true,
      async disconnect() {
        if (disconnected) return;
        disconnected = true;
        // For connectOverCDP clients, browser.close() disconnects the CDP transport without closing the remote context/page.
        await browser.close().catch(() => {});
      },
    };
  }

  const browserContext = await browser.newContext({
    viewport: options.viewport ?? { width: 1440, height: 900 },
    ...(options.extraHTTPHeaders ? { extraHTTPHeaders: { ...options.extraHTTPHeaders } } : {}),
  });
  const page = await browserContext.newPage();
  let disconnected = false;
  return {
    browser,
    browserContext,
    page,
    reusedExisting: false,
    async disconnect() {
      if (disconnected) return;
      disconnected = true;
      await browserContext.close().catch(() => {});
      await browser.close().catch(() => {});
    },
  };
}

export function resolveMidsceneModelConfig(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const apiKey = env.MIDSCENE_MODEL_API_KEY?.trim();
  const modelName = env.MIDSCENE_MODEL_NAME?.trim();
  const baseUrl = env.MIDSCENE_MODEL_BASE_URL?.trim();
  const modelFamily = env.MIDSCENE_MODEL_FAMILY?.trim();
  if (apiKey && modelName) {
    return {
      MIDSCENE_MODEL_API_KEY: apiKey,
      MIDSCENE_MODEL_NAME: modelName,
      ...(baseUrl ? { MIDSCENE_MODEL_BASE_URL: baseUrl } : {}),
      ...(modelFamily ? { MIDSCENE_MODEL_FAMILY: modelFamily } : {}),
    };
  }

  const localUrl = env.QA_ARMY_LOCAL_MODEL_URL?.trim();
  const localName = env.QA_ARMY_LOCAL_MODEL_NAME?.trim();
  const localFamily = env.QA_ARMY_LOCAL_MODEL_FAMILY?.trim();
  if (localUrl && localName) {
    return {
      MIDSCENE_MODEL_API_KEY: 'local',
      MIDSCENE_MODEL_BASE_URL: localUrl,
      MIDSCENE_MODEL_NAME: localName,
      ...(localFamily ? { MIDSCENE_MODEL_FAMILY: localFamily } : {}),
    };
  }

  const geminiKey = env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();
  if (geminiKey) {
    return {
      MIDSCENE_MODEL_API_KEY: geminiKey,
      MIDSCENE_MODEL_BASE_URL: baseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai',
      MIDSCENE_MODEL_NAME: env.MIDSCENE_GEMINI_MODEL?.trim() || modelName || 'gemini-2.5-flash',
      MIDSCENE_MODEL_FAMILY: modelFamily || 'gemini',
    };
  }

  const openaiKey = env.OPENAI_API_KEY?.trim();
  if (openaiKey && modelName) {
    return {
      MIDSCENE_MODEL_API_KEY: openaiKey,
      ...(env.OPENAI_BASE_URL?.trim() ? { MIDSCENE_MODEL_BASE_URL: env.OPENAI_BASE_URL.trim() } : {}),
      MIDSCENE_MODEL_NAME: modelName,
      ...(modelFamily ? { MIDSCENE_MODEL_FAMILY: modelFamily } : {}),
    };
  }

  throw new EngineError(
    'MIDSCENE_MODEL_UNCONFIGURED',
    'Midscene vision runner requires MIDSCENE_MODEL_API_KEY+MIDSCENE_MODEL_NAME, QA_ARMY_LOCAL_MODEL_*, or GEMINI_API_KEY.',
    { stage: 'setup', retryable: false },
  );
}

const MIDSCENE_SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAOklEQVR42mO45+NAEnLruUMSYhi1YNSCUQtGLRi1YEhYELAlhST04YQNSWjUglELRi0YtWDUgiFhAQCR4HRb8WkrnwAAAABJRU5ErkJggg==';
const MIDSCENE_SAMPLE_JPEG_BYTES = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
  0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
  0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
  0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27,
  0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x09, 0xff, 0xc4, 0x00, 0x14,
  0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0x00, 0xff, 0xd9,
]);
const MIDSCENE_SAMPLE_PDF_TEXT =
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer << /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n';

function buildMidsceneUploadSpec(instruction: string): { readonly filename: string; readonly bytes: Buffer } {
  const lower = instruction.toLowerCase();
  if (/\.csv\b|\bcsv\b|\bspreadsheet\b/.test(lower)) {
    return { filename: 'sample.csv', bytes: Buffer.from('name,value\nsample,1\n', 'utf8') };
  }
  if (/\.json\b|\bjson\b/.test(lower)) {
    return { filename: 'sample.json', bytes: Buffer.from('{"sample":true}\n', 'utf8') };
  }
  if (/\.pdf\b|\bpdf\b|\bdocument\b|\breceipt\b|\binvoice\b/.test(lower)) {
    return { filename: 'sample.pdf', bytes: Buffer.from(MIDSCENE_SAMPLE_PDF_TEXT, 'utf8') };
  }
  if (/\.jpe?g\b|\bjpe?g\b/.test(lower)) {
    return { filename: 'sample.jpg', bytes: Buffer.from(MIDSCENE_SAMPLE_JPEG_BYTES) };
  }
  if (/\.png\b|\bpng\b|\bimage\b|\bphoto\b|\bpicture\b|\bavatar\b|\blogo\b/.test(lower)) {
    return { filename: 'sample.png', bytes: Buffer.from(MIDSCENE_SAMPLE_PNG_BASE64, 'base64') };
  }
  return { filename: 'sample.txt', bytes: Buffer.from('QA.army sample upload fixture\n', 'utf8') };
}

async function performMidsceneFileUpload(
  page: Page,
  agent: MidsceneAgentLike,
  fixtureDir: string,
  title: string,
  selector: string | undefined,
  abortSignal: AbortSignal | undefined,
): Promise<{ readonly method: string; readonly filename: string }> {
  const spec = buildMidsceneUploadSpec(title);
  const fixturePath = join(fixtureDir, spec.filename);
  await writeFile(fixturePath, spec.bytes);

  if (selector) {
    await page.locator(selector).setInputFiles(fixturePath);
    return { method: 'midscene.setInputFiles', filename: spec.filename };
  }

  const chooserPromises: Promise<void>[] = [];
  const onChooser = (chooser: { setFiles: (files: string | string[]) => Promise<void> }) => {
    chooserPromises.push(Promise.resolve().then(() => chooser.setFiles(fixturePath)));
  };
  const pageEvents = page as unknown as {
    on?: (event: string, listener: typeof onChooser) => void;
    off?: (event: string, listener: typeof onChooser) => void;
  };
  pageEvents.on?.('filechooser', onChooser);
  try {
    await agent.aiAct(
      `Trigger the file upload control for "${title}" (file "${spec.filename}" will be attached automatically).`,
      { abortSignal },
    );
    if (chooserPromises.length > 0) {
      await Promise.all(chooserPromises);
    } else {
      const inputs = page.locator('input[type="file"]');
      if ((await inputs.count()) > 0) {
        await inputs.first().setInputFiles(fixturePath);
      } else {
        throw new Error(`No file input or file chooser opened for "${title}"`);
      }
    }
  } finally {
    if (chooserPromises.length > 0) {
      await Promise.allSettled(chooserPromises);
    }
    pageEvents.off?.('filechooser', onChooser);
  }
  await waitAfterNav(page);
  return { method: chooserPromises.length > 0 ? 'midscene.filechooser' : 'midscene.setInputFiles', filename: spec.filename };
}

function scrubText(value: string, secrets: readonly (string | undefined)[]): string {
  let out = value;
  for (const secret of secrets) {
    if (secret && secret.length > 0) out = out.replaceAll(secret, '[REDACTED]');
  }
  return out.slice(0, 1000);
}

function stepTypeOfPlan(step: TestStep): StepType {
  if (step.type === 'assert') return 'ASSERT';
  if (step.type === 'screenshot') return 'SCREENSHOT';
  return 'ACT';
}

function parseDirectOpenUrl(title: string, baseTargetUrl: string | null): string | null {
  const match = /^\s*open\s+(https?:\/\/\S+)\s*\.?$/i.exec(title);
  if (!match?.[1] || !baseTargetUrl) return null;
  try {
    const dest = new URL(match[1]);
    const allowed = new URL(baseTargetUrl);
    return dest.origin === allowed.origin ? dest.href : null;
  } catch {
    return null;
  }
}

async function waitAfterNav(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
}

export function isMidsceneInfraError(reason: string): boolean {
  return /target (page|context|browser).*closed|browser.*closed|cdp|econnrefused|etimedout|enotfound|fetch failed|rate limit|quota|\b(401|403|429|500|502|503|504)\b|api key|unauthorized/i.test(
    reason,
  );
}

export class MidsceneDeviceEngine implements Engine {
  readonly name = 'midscene-playwright';
  readonly #o: MidsceneDeviceEngineOptions;

  constructor(options: MidsceneDeviceEngineOptions) {
    this.#o = options;
  }

  async preflight(): Promise<void> {
    resolveMidsceneModelConfig(this.#o.env ?? process.env);
    await this.#o.farm.preflight?.();
  }

  async sweep(runId: string): Promise<void> {
    await this.#o.farm.sweep(runId);
  }

  async execute(job: RunJob, context: EngineContext): Promise<EngineResult> {
    if (job.platform !== 'web') {
      throw new EngineError('PLATFORM_UNSUPPORTED', `Midscene runner supports web runs only (got ${job.platform})`, {
        stage: 'dispatch',
      });
    }
    const env = this.#o.env ?? process.env;
    const modelConfig = resolveMidsceneModelConfig(env);
    const needUser =
      typeof this.#o.needsUser === 'function'
        ? this.#o.needsUser(job)
        : this.#o.needsUser !== false &&
          (Boolean(job.e2e) || [...(job.setup ?? []), ...job.steps].some((s) => !s.disabled && s.type === 'login'));
    const user = needUser && context.userRef && this.#o.user ? await this.#o.user(context.userRef) : undefined;
    if (needUser && !user) {
      throw new EngineError('TEST_USER_UNAVAILABLE', 'No Test Account credentials were provisioned for this Midscene run', {
        stage: 'setup',
      });
    }

    const capturePolicy = resolveEffectiveCapturePolicy(job);
    const hideLiveView = liveViewHiddenFor(capturePolicy);
    const disableVideo = capturePolicy === 'ENTIRE_ATTEMPT_NO_VIDEO';
    const session: FarmSession = await this.#o.farm.prepare(job, previewBuild(job));
    if (!hideLiveView) {
      await publishSessionLiveCapability(this.#o.evidence, job, context, session);
    }
    const device = session.device;
    const backend = this.#o.backend ?? 'PR preview';
    const attemptStartedMs = Date.now();
    const attemptDir = join(this.#o.workDir, 'midscene', job.runId, `attempt-${context.attempt ?? 1}-${attemptStartedMs}`);
    const videoDir = join(attemptDir, 'video');
    await mkdir(videoDir, { recursive: true });

    const secrets = [
      user?.password,
      user?.otp,
      user?.email,
      session.env.QAARMY_VERCEL_BYPASS_SECRET,
      session.env.QAARMY_CDP_ENDPOINT,
    ];

    const buildFacts = { app: 'web', appId: 'web', displayVersion: 'preview', buildVersion: '0', createTime: new Date(0).toISOString() };
    const facts = (modelCalls: number): EvidenceFacts => ({
      mocked: { backend: session.network ? null : false, device: device.kind !== 'real', data: false },
      mockedDetail: device.kind !== 'real' ? [`device: ${device.provider} ${device.kind}`] : [],
      retries: 0,
      modelCalls,
    });

    await context.record?.({
      facts: facts(0),
      input: {
        plainLanguage: true,
        ...(job.setup?.length ? { setup: job.setup } : {}),
        device: { provider: device.provider, name: device.name, os: device.os, kind: device.kind },
        ...(session.network ? { network: session.network } : {}),
        build: { ...buildFacts, appUrl: session.appRef },
        backend,
      },
    });

    const launcher = this.#o.launcher ?? chromium;
    const bypassSecret = session.env.QAARMY_VERCEL_BYPASS_SECRET;
    const cdpEndpoint = session.env.QAARMY_CDP_ENDPOINT;
    const extraHTTPHeaders = bypassSecret ? { 'x-vercel-protection-bypass': bypassSecret } : undefined;

    let browser: Browser | undefined;
    let browserContext: BrowserContext | undefined;
    let attachedCdp: AttachedMidsceneCdpPage | undefined;
    let agent: MidsceneAgentLike | undefined;
    let livePublisher: { stop(): Promise<void> } | undefined;
    let activityPublisher: { stop(): Promise<void> } | undefined;
    let modelCalls = 0;
    const stepPngBuffers: Buffer[] = [];
    const stepPngPuts = new BoundedEvidencePutQueue(MIDSCENE_STEP_PNG_PUT_CONCURRENCY);
    const queueStepPngPut = (name: string, bytes: Buffer) => {
      stepPngPuts.enqueue(() => this.#o.evidence.put(job.teamId, job.runId, name, bytes, { mediaType: 'image/png' }));
    };
    const storedSteps: StoredStep[] = [];
    let haltedFailure: string | null = null;
    let haltedVerdict: 'FAILED' | 'BLOCKED' = 'FAILED';
    const runStartMs = Date.now();
    const consoleLines: string[] = [];
    const networkLines: string[] = [];
    let consoleSeq = 0;
    let networkSeq = 0;
    let reqCounter = 0;
    let pageCounter = 0;
    const reqTrack = new WeakMap<object, { id: string; startedMs: number }>();
    const safePathUrl = (raw: string) => {
      try {
        const u = new URL(raw);
        return `${u.origin}${u.pathname}`;
      } catch {
        return '';
      }
    };
    const nextReqId = () => `req_${createHash('sha256').update(`${runStartMs}:${++reqCounter}`).digest('hex').slice(0, 24)}`;
    let debuggerUploadPromise: Promise<void> | undefined;
    const uploadDebuggerLogs = (): Promise<void> => {
      if (!debuggerUploadPromise) {
        const consoleBytes = new TextEncoder().encode(consoleLines.length > 0 ? `${consoleLines.join('\n')}\n` : '');
        const networkBytes = new TextEncoder().encode(networkLines.length > 0 ? `${networkLines.join('\n')}\n` : '');
        debuggerUploadPromise = Promise.all([
          this.#o.evidence
            .put(job.teamId, job.runId, CONSOLE_NDJSON_FILE, consoleBytes, { mediaType: 'application/x-ndjson' })
            .catch(() => {}),
          this.#o.evidence
            .put(job.teamId, job.runId, NETWORK_NDJSON_FILE, networkBytes, { mediaType: 'application/x-ndjson' })
            .catch(() => {}),
        ]).then(() => undefined);
      }
      return debuggerUploadPromise;
    };

    try {
      context.signal.throwIfAborted();
      let page: Page;
      const reuseExistingPage = Boolean(this.#o.reuseExistingPage || session.env.QAARMY_REUSE_EXISTING_PAGE === '1');
      if (cdpEndpoint) {
        attachedCdp = await attachMidsceneCdpPage(launcher, cdpEndpoint, {
          reuseExistingPage,
          viewport: job.viewport ?? { width: 1440, height: 900 },
          extraHTTPHeaders,
        });
        browser = attachedCdp.browser;
        browserContext = attachedCdp.browserContext;
        page = attachedCdp.page;
      } else {
        const proxyServer = session.env.QAARMY_PROXY_SERVER;
        browser = await launcher.launch({
          headless: true,
          ...(proxyServer ? { proxy: { server: proxyServer, bypass: '<-loopback>' }, args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] } : {}),
        });
        browserContext = await browser.newContext({
          viewport: job.viewport ?? { width: 1440, height: 900 },
          ...(!disableVideo ? { recordVideo: { dir: videoDir, size: { width: 800, height: 450 } } } : {}),
          ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        });
        if (session.env.QAARMY_UNREACHED_FILE) notePageRequests(browserContext, session.env.QAARMY_UNREACHED_FILE);
        page = await browserContext.newPage();
      }
      if (!hideLiveView) {
        livePublisher = await startPageLiveFramePublisher({
          context: browserContext as unknown as Parameters<typeof startPageLiveFramePublisher>[0]['context'],
          page: page as unknown as Parameters<typeof startPageLiveFramePublisher>[0]['page'],
          evidence: this.#o.evidence,
          teamId: job.teamId,
          runId: job.runId,
          attempt: context.attempt ?? 1,
        });
        activityPublisher = startLiveActivityPublisher({
          read: () => ({ console: consoleLines, network: networkLines }),
          evidence: this.#o.evidence,
          teamId: job.teamId,
          runId: job.runId,
        });
      }
      const attachedPages = new WeakSet<object>();
      const attachPageListeners = (targetPage: Page) => {
        if (!targetPage || typeof targetPage.on !== 'function' || attachedPages.has(targetPage)) return;
        attachedPages.add(targetPage);
        const pageId = `page_${++pageCounter}`;
        targetPage.on('console', (msg) => {
          const loc = msg.location();
          pushNewest(consoleLines, JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'console',
            sequence: ++consoleSeq,
            observed_at: new Date().toISOString(),
            monotonic_ms: Math.max(0, Date.now() - runStartMs),
            kind: 'console',
            page_id: pageId,
            correlation: {},
            payload: { level: msg.type(), text: scrubText(redactLogLine(msg.text()), secrets), source: loc?.url ? safePathUrl(loc.url) : 'page' },
          }), 2000);
        });
        targetPage.on('pageerror', (err) => {
          pushNewest(consoleLines, JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'console',
            sequence: ++consoleSeq,
            observed_at: new Date().toISOString(),
            monotonic_ms: Math.max(0, Date.now() - runStartMs),
            kind: 'console',
            page_id: pageId,
            correlation: {},
            payload: { level: 'error', text: scrubText(redactLogLine(err?.message ?? String(err)), secrets), source: 'pageerror' },
          }), 2000);
        });
        targetPage.on('request', (req) => {
          const id = nextReqId();
          const monotonicMs = Math.max(0, Date.now() - runStartMs);
          reqTrack.set(req, { id, startedMs: monotonicMs });
          pushNewest(networkLines, JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'network',
            sequence: ++networkSeq,
            observed_at: new Date().toISOString(),
            monotonic_ms: monotonicMs,
            kind: 'network.request',
            page_id: pageId,
            correlation: { request_id: id },
            payload: { url: safePathUrl(req.url()), method: req.method(), resource_type: req.resourceType() },
          }), 4000);
        });
        targetPage.on('response', (res) => {
          const req = res.request();
          const monotonicMs = Math.max(0, Date.now() - runStartMs);
          const tracked = reqTrack.get(req);
          const id = tracked?.id ?? nextReqId();
          const headers = res.headers();
          pushNewest(networkLines, JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'network',
            sequence: ++networkSeq,
            observed_at: new Date().toISOString(),
            monotonic_ms: monotonicMs,
            kind: 'network.response',
            page_id: pageId,
            correlation: { request_id: id },
            payload: {
              url: safePathUrl(res.url()),
              method: req.method(),
              status: res.status(),
              resource_type: req.resourceType(),
              ...(headers['content-type'] ? { mime_type: headers['content-type'].split(';')[0]!.trim() } : {}),
              ...(tracked ? { duration_ms: Math.max(0, monotonicMs - tracked.startedMs) } : {}),
            },
          }), 4000);
        });
        targetPage.on('requestfailed', (req) => {
          const monotonicMs = Math.max(0, Date.now() - runStartMs);
          const tracked = reqTrack.get(req);
          const id = tracked?.id ?? nextReqId();
          pushNewest(networkLines, JSON.stringify({
            schema_version: 'browser-debugger-record.v1',
            stream: 'network',
            sequence: ++networkSeq,
            observed_at: new Date().toISOString(),
            monotonic_ms: monotonicMs,
            kind: 'network.failed',
            page_id: pageId,
            correlation: { request_id: id },
            payload: {
              url: safePathUrl(req.url()),
              method: req.method(),
              resource_type: req.resourceType(),
              outcome: 'TRANSPORT_FAILED',
              ...(req.failure()?.errorText ? { error: scrubText(redactLogLine(req.failure()!.errorText), secrets) } : {}),
              ...(tracked ? { duration_ms: Math.max(0, monotonicMs - tracked.startedMs) } : {}),
            },
          }), 4000);
        });
      };
      attachPageListeners(page);
      if (typeof (browserContext as { pages?: () => Page[] }).pages === 'function') {
        for (const existingPage of (browserContext as { pages: () => Page[] }).pages()) {
          attachPageListeners(existingPage);
        }
      }
      if (typeof (browserContext as { on?: (event: string, fn: (page: Page) => void) => void }).on === 'function') {
        (browserContext as { on: (event: string, fn: (page: Page) => void) => void }).on('page', attachPageListeners);
      }
      agent = this.#o.createAgent
        ? this.#o.createAgent(page, modelConfig)
        : (new PlaywrightAgent(page, {
            modelConfig: modelConfig as never,
            generateReport: false,
            autoPrintReportMsg: false,
            cache: false,
            replanningCycleLimit: 12,
          }) as unknown as MidsceneAgentLike);

      const plannedSteps: readonly TestStep[] = [...(job.setup ?? []), ...job.steps];
      const setupSteps = job.setup?.length ?? 0;
      let stoppedExecution = false;

      for (const [index, step] of plannedSteps.entries()) {
        const position = index + 1;
        const type = stepTypeOfPlan(step);
        const title = step.title?.trim() || `Step ${position}`;

        if (step.disabled) {
          storedSteps.push({
            position,
            type,
            command: step.type,
            title,
            summary: 'Disabled saved Test step was skipped.',
            status: 'SKIPPED',
            startedAtMs: null,
            durationMs: 0,
            activities: [],
            screenshot: null,
            failureScreenshot: null,
            evidence: [],
          });
          continue;
        }

        if (stoppedExecution) {
          storedSteps.push({
            position,
            type,
            command: step.type,
            title,
            summary: 'Skipped after an earlier step stopped the Run.',
            status: 'SKIPPED',
            startedAtMs: null,
            durationMs: 0,
            activities: [],
            screenshot: null,
            failureScreenshot: null,
            evidence: [],
          });
          continue;
        }

        context.signal.throwIfAborted();
        stepPngPuts.throwIfFailed();
        context.onProgress?.(`Midscene step ${position}/${plannedSteps.length}: ${title.slice(0, 80)}`);
        const startedAtMs = Date.now();
        let status: StepStatus = 'PASSED';
        let summary = title;
        const activities: StepActivity[] = [];
        const evidenceNames: string[] = [];
        let screenshotName: string | null = null;
        let failureScreenshotName: string | null = null;

        try {
          if (step.type === 'login') {
            if (page.url() === 'about:blank' && job.targetUrl) {
              await page.goto(job.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
              await waitAfterNav(page);
            }
            if (!user) throw new EngineError('TEST_USER_UNAVAILABLE', 'Missing credentials for login step', { stage: 'execute' });
            modelCalls++;
            await withSavedPassword(page, user.password, signInSites(job.targetUrl, user.origins), (password) => agent!.aiAct(
              `Sign in using email "${user.email}" and password "${password}". Click Sign in / Log in / Continue when filled.`,
              { abortSignal: context.signal },
          ));
            await waitAfterNav(page);
            const rawShot = await page.screenshot({ type: 'png' });
            stepPngBuffers.push(rawShot);
            screenshotName = `step-${position}-1.png`;
            queueStepPngPut(screenshotName, rawShot);
            evidenceNames.push(screenshotName);
            summary = 'Signed in with managed Test Account.';
          } else if (step.type === 'screenshot') {
            if (page.url() === 'about:blank' && job.targetUrl) {
              await page.goto(job.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
              await waitAfterNav(page);
            }
            const rawShot = await page.screenshot({ type: 'png' });
            stepPngBuffers.push(rawShot);
            screenshotName = `step-${position}-1.png`;
            queueStepPngPut(screenshotName, rawShot);
            evidenceNames.push(screenshotName);
            summary = title || 'Captured screenshot.';
          } else if (step.type === 'files') {
            if (page.url() === 'about:blank' && job.targetUrl) {
              await page.goto(job.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
              await waitAfterNav(page);
            }
            const rawSelector = (step as { selector?: unknown }).selector;
            const selector = typeof rawSelector === 'string' && rawSelector.trim() ? rawSelector.trim() : undefined;
            if (!selector) modelCalls++;
            const uploadRes = await performMidsceneFileUpload(
              page,
              agent,
              attemptDir,
              title,
              selector,
              context.signal,
            );
            const rawShot = await page.screenshot({ type: 'png' });
            stepPngBuffers.push(rawShot);
            screenshotName = `step-${position}-1.png`;
            queueStepPngPut(screenshotName, rawShot);
            evidenceNames.push(screenshotName);
            activities.push({
              kind: 'action',
              type: 'TYPE',
              command: uploadRes.method,
              summary: scrubText(title, secrets),
              status: 'PASSED',
              startedAtMs,
              durationMs: Math.max(0, Date.now() - startedAtMs),
            });
          } else if (step.type === 'assert') {
            if (page.url() === 'about:blank' && job.targetUrl) {
              await page.goto(job.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
              await waitAfterNav(page);
            }
            const rawShot = await page.screenshot({ type: 'png' });
            stepPngBuffers.push(rawShot);
            screenshotName = `step-${position}-judged.png`;
            queueStepPngPut(screenshotName, rawShot);
            evidenceNames.push(screenshotName);

            modelCalls++;
            let matched = false;
            let judgeReason = '';
            try {
              if (agent.aiBoolean) {
                matched = await agent.aiBoolean(title, { abortSignal: context.signal });
                judgeReason = matched ? 'Assertion verified visually by Midscene.' : `Assertion failed visually: ${title}`;
              } else {
                await agent.aiAssert(title, undefined, { abortSignal: context.signal });
                matched = true;
                judgeReason = 'Assertion verified visually by Midscene.';
              }
            } catch (assertErr) {
              if (context.signal.aborted) throw assertErr;
              const rawMsg = assertErr instanceof Error ? assertErr.message : String(assertErr);
              if (isMidsceneInfraError(rawMsg)) throw assertErr;
              matched = false;
              judgeReason = scrubText(rawMsg, secrets);
            }

            status = matched ? 'PASSED' : 'FAILED';
            if (!matched) {
              failureScreenshotName = screenshotName;
              stoppedExecution = true;
              haltedFailure = judgeReason.trim() || title;
            }
            summary = matched ? title : haltedFailure!;
            activities.push({
              kind: 'assertion',
              type: 'ASSERT',
              command: 'midscene.aiAssert',
              summary: scrubText(title, secrets),
              expectation: scrubText(title, secrets),
              reason: scrubText(judgeReason, secrets),
              status,
              startedAtMs,
              durationMs: Math.max(0, Date.now() - startedAtMs),
            });
          } else {
            const directUrl = parseDirectOpenUrl(title, job.targetUrl);
            if (directUrl) {
              await page.goto(directUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
              await waitAfterNav(page);
            } else {
              if (page.url() === 'about:blank' && job.targetUrl) {
                await page.goto(job.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
                await waitAfterNav(page);
              }
              modelCalls++;
              await agent.aiAct(title, { abortSignal: context.signal });
              await waitAfterNav(page);
            }
            const rawShot = await page.screenshot({ type: 'png' });
            stepPngBuffers.push(rawShot);
            screenshotName = `step-${position}-1.png`;
            queueStepPngPut(screenshotName, rawShot);
            evidenceNames.push(screenshotName);
            activities.push({
              kind: 'action',
              type: directUrl ? 'NAVIGATE' : 'CLICK',
              command: directUrl ? 'page.goto' : 'midscene.aiAct',
              summary: scrubText(title, secrets),
              status: 'PASSED',
              startedAtMs,
              durationMs: Math.max(0, Date.now() - startedAtMs),
            });
          }
        } catch (stepErr) {
          if (context.signal.aborted) {
            throw new EngineError('CANCELLED', 'The run was cancelled', { stage: 'execute' });
          }
          const reason = scrubText(stepErr instanceof Error ? stepErr.message : String(stepErr), secrets);
          const failShot = await page.screenshot({ type: 'png' }).catch(() => null);
          if (failShot) {
            stepPngBuffers.push(failShot);
            failureScreenshotName = `step-${position}-error-1.png`;
            queueStepPngPut(failureScreenshotName, failShot);
            evidenceNames.push(failureScreenshotName);
            screenshotName ??= failureScreenshotName;
          }
          if (isMidsceneInfraError(reason)) {
            throw new EngineError('MIDSCENE_INFRA_ERROR', `Step ${position} infra error: ${reason}`, {
              stage: 'execute',
              retryable: true,
            });
          }
          // The step could not be carried out: replanning budget, a timeout, nothing to act on. No assertion was
          // evaluated, so the Run is BLOCKED, as MidsceneStepRunner reports it. Only a judged assertion is FAILED.
          status = 'ERROR';
          stoppedExecution = true;
          // An error with an empty or whitespace-only message must still stop the Run with words:
          // an empty reason would read as PASS below, and whitespace would leave the step without a reason.
          const message = reason.trim() || `Step ${position} stopped without an error message`;
          haltedFailure = message;
          haltedVerdict = 'BLOCKED';
          summary = message;
        }

        const durationMs = Math.max(0, Date.now() - startedAtMs);
        storedSteps.push({
          position,
          type,
          command: step.type,
          title: scrubText(title, secrets),
          summary: scrubText(summary, secrets),
          status,
          startedAtMs,
          durationMs,
          activities: scrubSecrets(activities, secrets),
          screenshot: screenshotName,
          failureScreenshot: failureScreenshotName,
          evidence: evidenceNames,
        });
      }

      // Close Playwright resources before transcoding WebM -> video.mp4 so the recording flushes completely.
      // When attached to an existing host-owned CDP page (`reusedExisting`), disconnect transport ONLY.
      await Promise.all([livePublisher?.stop().catch(() => {}), activityPublisher?.stop()]);
      livePublisher = undefined;
      await Promise.resolve(agent?.destroy()).catch(() => {});
      agent = undefined;
      if (attachedCdp) {
        await attachedCdp.disconnect();
        attachedCdp = undefined;
        browserContext = undefined;
        browser = undefined;
      } else {
        await browserContext.close().catch(() => {});
        browserContext = undefined;
        await browser.close().catch(() => {});
        browser = undefined;
      }

      const stepsDoc: StoredSteps = {
        version: 1,
        flow: `midscene:${job.testId ?? job.runId}`,
        steps: storedSteps.map((step) => (step.position > setupSteps ? { ...step, testStep: step.position - setupSteps - 1 } : step)),
        ...(context.attempt ? { attempt: context.attempt } : {}),
        verdict: true,
      };
      const stepsBytes = new TextEncoder().encode(JSON.stringify(stepsDoc));
      // Step PNGs named in steps.json must already be stored; a failed put still fails the Run.
      await stepPngPuts.flush();
      const teardownResults = await Promise.allSettled([
        !disableVideo ? this.#persistReplay(job, attemptDir, videoDir, stepPngBuffers, context) : Promise.resolve(),
        uploadDebuggerLogs(),
        this.#o.evidence.put(job.teamId, job.runId, STEPS_FILE, stepsBytes, { mediaType: 'application/json' }),
      ]);
      for (const settled of teardownResults) {
        if (settled.status === 'rejected') {
          throw settled.reason;
        }
      }

      await context.record?.({ facts: facts(modelCalls) });
      const verdict = haltedFailure ? haltedVerdict : 'PASS';
      const stepResults: StepResult[] = toStepResults(storedSteps, haltedFailure);
      for (const stepResult of stepResults) await context.onStepResult(stepResult);

      const where = `on ${backend} (Midscene PlaywrightAgent, ${device.name}, ${device.os})`;
      const output: TestOutput = {
        featureName: job.testTitle,
        result: verdict,
        description: verdict === 'PASS' ? `Passed ${where}` : `${haltedFailure ?? verdict} ${where}`,
        screenshots: [],
        issues: [],
        steps: toOutputSteps(storedSteps, haltedFailure),
      };
      return { output, stepResults };
    } finally {
      await stepPngPuts.flush().catch(() => {});
      await Promise.all([livePublisher?.stop().catch(() => {}), activityPublisher?.stop()]);
      await uploadDebuggerLogs().catch(() => {});
      await Promise.resolve(agent?.destroy()).catch(() => {});
      if (attachedCdp) {
        await attachedCdp.disconnect();
        attachedCdp = undefined;
      } else {
        await browserContext?.close().catch(() => {});
        await browser?.close().catch(() => {});
      }
      await Promise.all([
        rm(attemptDir, { recursive: true, force: true }).catch(() => {}),
        this.#o.evidence.clearLiveView?.(job.teamId, job.runId).catch(() => {}),
        this.#o.farm.sweep(job.runId).catch(() => {}),
      ]);
    }
  }

  async #persistReplay(
    job: RunJob,
    attemptDir: string,
    videoDir: string,
    stepPngs: readonly Buffer[],
    context: EngineContext,
  ): Promise<void> {
    const ffmpeg = this.#o.ffmpeg ?? 'ffmpeg';
    const mp4Path = join(attemptDir, 'replay.mp4');
    const videoFiles = (await readdir(videoDir).catch(() => [] as string[])).filter((f) => f.endsWith('.webm'));
    const webmPath = videoFiles[0] ? join(videoDir, videoFiles[0]) : null;
    const webmSize = webmPath ? await stat(webmPath).then((s) => s.size, () => 0) : 0;

    if (webmPath && webmSize > 0) {
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-loglevel',
          'error',
          '-i',
          webmPath,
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
          mp4Path,
        ],
        { timeout: 180_000, signal: context.signal },
      ).catch(() => {});
    }

    let mp4Bytes = await readFile(mp4Path).catch(() => null);
    if ((!mp4Bytes || mp4Bytes.byteLength === 0) && stepPngs.length > 0) {
      const framesDir = join(attemptDir, 'frames');
      await mkdir(framesDir, { recursive: true });
      const lines: string[] = [];
      for (const [idx, buf] of stepPngs.entries()) {
        const frame = join(framesDir, `frame-${idx}.png`);
        await writeFile(frame, buf);
        lines.push(`file '${frame.replace(/'/g, "'\\''")}'`, 'duration 1.5');
      }
      const last = join(framesDir, `frame-${stepPngs.length - 1}.png`);
      lines.push(`file '${last.replace(/'/g, "'\\''")}'`);
      const concat = join(attemptDir, 'concat.txt');
      await writeFile(concat, `${lines.join('\n')}\n`, 'utf8');
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-loglevel',
          'error',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          concat,
          '-vf',
          'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black,fps=2,format=yuv420p',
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
          mp4Path,
        ],
        { timeout: 180_000, signal: context.signal },
      ).catch(() => {});
      mp4Bytes = await readFile(mp4Path).catch(() => null);
    }

    if (mp4Bytes && mp4Bytes.byteLength > 0) {
      const saved = await this.#o.evidence.put(job.teamId, job.runId, VIDEO_FILE, mp4Bytes, { mediaType: 'video/mp4' });
      let sha256: string | undefined = saved?.sha256;
      if (!sha256 && context.attempt) {
        const items = await this.#o.evidence.list(job.teamId, job.runId);
        sha256 = items.find((i) => i.name === VIDEO_FILE)?.sha256;
      }
      if (sha256 && context.attempt) {
        await context.record?.({ externalRef: { recording: { attempt: context.attempt, sha256 } } });
      }
    }
  }
}

export interface MidsceneStepRunnerOptions {
  readonly endpointResolver: SessionEndpointResolver;
  readonly evidence: EvidenceStore;
  readonly env?: NodeJS.ProcessEnv;
  readonly user?: MidsceneDeviceEngineOptions['user'];
  readonly createAgent?: MidsceneDeviceEngineOptions['createAgent'];
  readonly launcher?: Pick<typeof chromium, 'connectOverCDP'>;
  readonly recordFallbackFrame?: (sessionId: string, pngBytes: Buffer) => void;
  readonly now?: () => number;
}

interface ExtractedMidsceneMeta {
  readonly reasoning?: string;
  readonly tokens?: { readonly input: number; readonly output: number };
}

function extractMidsceneCallMeta(raw: unknown, secrets: readonly (string | undefined)[]): ExtractedMidsceneMeta {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const rawReasoning =
    typeof obj.reasoning === 'string'
      ? obj.reasoning
      : typeof obj.thought === 'string'
        ? obj.thought
        : typeof obj.summary === 'string'
          ? obj.summary
          : undefined;
  const reasoning = rawReasoning?.trim() ? scrubText(rawReasoning.trim(), secrets) : undefined;

  const usage = (obj.tokens ?? obj.usage) as Record<string, unknown> | undefined;
  let tokens: { readonly input: number; readonly output: number } | undefined;
  if (usage && typeof usage === 'object') {
    const input =
      typeof usage.input === 'number'
        ? usage.input
        : typeof usage.prompt_tokens === 'number'
          ? usage.prompt_tokens
          : typeof usage.inputTokens === 'number'
            ? usage.inputTokens
            : undefined;
    const output =
      typeof usage.output === 'number'
        ? usage.output
        : typeof usage.completion_tokens === 'number'
          ? usage.completion_tokens
          : typeof usage.outputTokens === 'number'
            ? usage.outputTokens
            : undefined;
    if (
      typeof input === 'number' &&
      Number.isFinite(input) &&
      input >= 0 &&
      typeof output === 'number' &&
      Number.isFinite(output) &&
      output >= 0
    ) {
      tokens = { input: Math.round(input), output: Math.round(output) };
    }
  }
  return {
    ...(reasoning ? { reasoning } : {}),
    ...(tokens ? { tokens } : {}),
  };
}

function classifyMidsceneFailureCode(step: TestStep, reason: string): StepAttemptFailureCode {
  if (step.type === 'assert') return 'ASSERTION_FAILED';
  if (/timeout|timed out|exceeded.*timeout/i.test(reason)) return 'STEP_TIMEOUT';
  if (/budget|replan|max.*cycle|max.*step|limit/i.test(reason)) return 'STEP_BUDGET_EXHAUSTED';
  if (/policy|denied|origin|forbidden/i.test(reason)) return 'POLICY_DENIED';
  return 'NOT_ACTIONABLE';
}

function buildMidsceneSubstepPayload(
  summary: string,
  facts: StepSubstepFacts,
  extra: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    summary,
    source: facts.source,
    ...(facts.tag ? { tag: facts.tag } : {}),
    ...(facts.code ? { code: facts.code } : {}),
    ...(facts.tookMs !== undefined ? { took_ms: facts.tookMs } : {}),
    ...(facts.tokens ? { tokens: facts.tokens } : {}),
    ...(facts.liveActivity ? { live_activity: facts.liveActivity } : {}),
    ...(facts.reasoning ? { reasoning: facts.reasoning } : {}),
    ...(facts.decision ? { decision: facts.decision } : {}),
    ...extra,
  };
}

/**
 * Per-step Midscene vision runner (`StepRunnerPort`) that attaches over CDP to an existing live
 * `SessionHandle` page (`browser.contexts()[0]`, active non-closed page), executes exactly one step
 * without closing the page/context on exit, and streams `run-event.v2` `step.state` + `SubstepFacts`.
 */
export class MidsceneStepRunner implements StepRunnerPort {
  readonly runner = 'midscene' as const;
  readonly #o: MidsceneStepRunnerOptions;
  readonly #now: () => number;

  constructor(options: MidsceneStepRunnerOptions) {
    this.#o = options;
    this.#now = options.now ?? (() => Date.now());
  }

  async runStep(input: StepAttemptInput, context: StepRunnerContext = {}): Promise<StepAttemptSummary> {
    const { session, job, step, stepId, stepOrdinal, attempt } = input;
    const stepType = stepTypeOfPlan(step);
    const title = step.title?.trim() || `Step ${stepOrdinal}`;
    const startedEpochMs = this.#now();
    // The step's own time limit ends its model calls the way a cancel does, but it is the step that is over, not the Run.
    const deadline = context.timeoutMs ? AbortSignal.timeout(context.timeoutMs) : undefined;
    const signal = deadline ? AbortSignal.any([deadline, ...(context.signal ? [context.signal] : [])]) : context.signal;
    const replayStartOffsetMs = replayOffsetFrom(session.recordingStartEpochMs, startedEpochMs);
    const stepSnapshot = {
      step: {
        position: stepOrdinal,
        title,
        type: stepType,
        enabled: !step.disabled,
      },
      runner: 'midscene',
      ...(input.escalationReason ? { escalation_reason: input.escalationReason } : {}),
    };

    const emit = async (event: Omit<StepRunEventV2, 'schemaVersion' | 'runId' | 'attempt'>) => {
      await context.onEvent?.({
        schemaVersion: 'run-event.v2',
        runId: job.runId,
        attempt,
        ...event,
      });
    };

    if (step.disabled) {
      await emit({
        eventId: `${stepId}:a${attempt}:skipped`,
        elapsedMs: replayStartOffsetMs,
        replayOffsetMs: replayStartOffsetMs,
        kind: 'step.state',
        type: 'SKIPPED',
        phase: 'COMPLETED',
        outcome: 'SKIPPED',
        correlation: { stepId, actionId: null, assertionId: null },
        safePayload: stepSnapshot,
      });
      return {
        stepId,
        stepOrdinal,
        attempt,
        runner: 'midscene',
        status: 'SKIPPED',
        durationMs: 0,
        modelCalls: 0,
        replayStartOffsetMs,
        replayEndOffsetMs: replayStartOffsetMs,
      };
    }

    const env = this.#o.env ?? process.env;
    const modelConfig = resolveMidsceneModelConfig(env);
    const user = step.type === 'login' && input.userRef && this.#o.user ? await this.#o.user(input.userRef) : undefined;
    if (step.type === 'login' && !user) {
      throw new EngineError('TEST_USER_UNAVAILABLE', 'No Test Account credentials were provisioned for this Midscene step', {
        stage: 'setup',
      });
    }

    const resolved = await this.#o.endpointResolver.resolveEndpoint(session.endpointRef);
    const secrets = [user?.password, user?.otp, user?.email, resolved.vercelBypassSecret, resolved.cdpEndpoint];
    const launcher = this.#o.launcher ?? chromium;

    let attached: AttachedMidsceneCdpPage | undefined;
    let agent: MidsceneAgentLike | undefined;
    let modelCalls = 0;
    let substepSeq = 0;
    const activityCollector = new Map<string, StepAttemptActivity>();
    const midsceneJudgedFrom: StepJudgedFrom = { screenshot: true, dom: false, degraded: null, logs: null };

    const emitSubstep = async (opts: {
      readonly id: string;
      readonly kind: 'action' | 'assertion';
      readonly type: string;
      readonly phase: 'STARTED' | 'COMPLETED';
      readonly outcome: 'PASSED' | 'FAILED' | 'BLOCKED' | 'ERROR' | 'SKIPPED' | null;
      readonly summary: string;
      readonly liveActivity?: StepLiveActivity;
      readonly tookMs?: number;
      readonly tokens?: { readonly input: number; readonly output: number };
      readonly reasoning?: string;
      readonly code?: string;
      readonly extra?: Readonly<Record<string, unknown>>;
    }) => {
      const nowMs = this.#now();
      const offsetMs = replayOffsetFrom(session.recordingStartEpochMs, nowMs);
      const canonicalSource: StepSubstepSource =
        opts.kind === 'assertion'
          ? 'check'
          : opts.liveActivity === 'observe'
            ? 'observation'
            : opts.liveActivity === 'model'
              ? 'model'
              : 'engine';
      const canonicalTag =
        opts.kind === 'assertion'
          ? 'check'
          : opts.liveActivity === 'observe'
            ? 'screen'
            : opts.liveActivity === 'model'
              ? 'model'
              : 'action';
      const facts: StepSubstepFacts = {
        source: canonicalSource,
        tag: canonicalTag,
        ...(opts.code ? { code: opts.code } : {}),
        ...(opts.tookMs !== undefined ? { tookMs: opts.tookMs } : {}),
        ...(opts.tokens ? { tokens: opts.tokens } : {}),
        ...(opts.liveActivity ? { liveActivity: opts.liveActivity } : {}),
        ...(opts.reasoning ? { reasoning: opts.reasoning } : {}),
      };
      const judgedFrom = opts.kind === 'assertion' ? midsceneJudgedFrom : undefined;
      const command =
        opts.kind === 'assertion'
          ? 'midscene.assert'
          : opts.type === 'NAVIGATE'
            ? 'midscene.goto'
            : opts.type === 'CAPTURE_SCREENSHOT'
              ? 'midscene.screenshot'
              : 'midscene.act';
      const activityStatus: StepAttemptActivity['status'] =
        opts.outcome === 'FAILED'
          ? 'FAILED'
          : opts.outcome === 'SKIPPED'
            ? 'SKIPPED'
            : opts.outcome === 'ERROR' || opts.outcome === 'BLOCKED'
              ? 'ERROR'
              : 'PASSED';
      const expectation =
        typeof opts.extra?.expectation === 'string' ? truncateActivityText(opts.extra.expectation, 200) : undefined;
      const actualSummary =
        typeof opts.extra?.actual_summary === 'string' ? truncateActivityText(opts.extra.actual_summary, 200) : undefined;
      const extraReason =
        typeof opts.extra?.reason === 'string' ? truncateActivityText(opts.extra.reason, 200) : undefined;
      recordBoundedStepActivity(activityCollector, opts.id, {
        kind: opts.kind,
        type: opts.type as StepActivityType,
        command,
        summary: opts.summary,
        status: activityStatus,
        source: canonicalSource,
        tag: canonicalTag,
        ...(opts.code ? { code: opts.code } : {}),
        ...(opts.tookMs !== undefined ? { tookMs: opts.tookMs } : {}),
        ...(opts.tokens ? { tokens: opts.tokens } : {}),
        ...(opts.liveActivity ? { liveActivity: opts.liveActivity } : {}),
        ...(opts.reasoning ? { reasoning: opts.reasoning } : {}),
        ...(extraReason ? { reason: extraReason } : {}),
        ...(expectation ? { expectation } : {}),
        ...(actualSummary ? { actualSummary } : {}),
        ...(judgedFrom ? { judgedFrom } : {}),
        replayOffsetMs: offsetMs,
      });
      await emit({
        eventId: `${stepId}:a${attempt}:sub:${++substepSeq}:${opts.phase.toLowerCase()}`,
        elapsedMs: offsetMs,
        replayOffsetMs: offsetMs,
        kind: opts.kind,
        type: opts.type,
        phase: opts.phase,
        outcome: opts.outcome,
        correlation: {
          stepId,
          actionId: opts.kind === 'action' ? opts.id : null,
          assertionId: opts.kind === 'assertion' ? opts.id : null,
        },
        safePayload: buildMidsceneSubstepPayload(opts.summary, facts, {
          ...opts.extra,
          ...(judgedFrom ? { judged_from: judgedFrom } : {}),
        }),
        substepFacts: facts,
      });
    };

    try {
      context.signal?.throwIfAborted();
      attached = await attachMidsceneCdpPage(launcher, resolved.cdpEndpoint, {
        reuseExistingPage: true,
        viewport: session.viewport,
        extraHTTPHeaders: resolved.extraHTTPHeaders,
      });
      const { page } = attached;

      await emit({
        eventId: `${stepId}:a${attempt}:started`,
        elapsedMs: replayStartOffsetMs,
        replayOffsetMs: replayStartOffsetMs,
        kind: 'step.state',
        type: 'STARTED',
        phase: 'STARTED',
        outcome: null,
        correlation: { stepId, actionId: null, assertionId: null },
        safePayload: stepSnapshot,
      });

      context.onProgress?.(`Midscene step ${stepOrdinal} (attempt ${attempt}): ${title.slice(0, 80)}`);

      agent = this.#o.createAgent
        ? this.#o.createAgent(page, modelConfig)
        : (new PlaywrightAgent(page, {
            modelConfig: modelConfig as never,
            generateReport: false,
            autoPrintReportMsg: false,
            cache: false,
            replanningCycleLimit: 12,
          }) as unknown as MidsceneAgentLike);

      let status: StepAttemptStatus = 'PASSED';
      let failureCode: StepAttemptFailureCode | undefined;
      let reason: string | undefined;
      let screenshotKey: string | undefined;

      const captureEvidence = async (suffix: string): Promise<string | undefined> => {
        const rawShot = await page.screenshot({ type: 'png' }).catch(() => null);
        if (!rawShot) return undefined;
        const key = `step-${stepOrdinal}-a${attempt}-${suffix}.png`;
        this.#o.recordFallbackFrame?.(session.sessionId, rawShot);
        try {
          await this.#o.evidence.put(job.teamId, job.runId, key, rawShot, { mediaType: 'image/png' });
          return key;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          // Synthetic DiscoveryRunWorkflow explore turns may run without a prcheck_run_records owner row.
          if (/PR check evidence owner not found/i.test(msg)) return undefined;
          throw err;
        }
      };

      const ensureLoadedIfBlank = async () => {
        const currentUrl = typeof page.url === 'function' ? page.url() : '';
        if ((!currentUrl || currentUrl === 'about:blank') && job.targetUrl) {
          await page.goto(job.targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
          await waitAfterNav(page);
        }
      };

      try {
        if (step.type === 'login') {
          await ensureLoadedIfBlank();
          if (!user) throw new EngineError('TEST_USER_UNAVAILABLE', 'Missing credentials for login step', { stage: 'execute' });
          const actId = `${stepId}:a${attempt}:login`;
          await emitSubstep({
            id: actId,
            kind: 'action',
            type: 'TYPE',
            phase: 'STARTED',
            outcome: null,
            summary: 'Signing in with managed Test Account',
            liveActivity: 'action',
          });
          const callStart = this.#now();
          modelCalls += 1;
          const callRes = await withSavedPassword(page, user.password, signInSites(job.targetUrl, user.origins), (password) => agent!.aiAct(
            `Sign in using email "${user.email}" and password "${password}". Click Sign in / Log in / Continue when filled.`,
            { abortSignal: signal },
          ));
          await waitAfterNav(page);
          const meta = extractMidsceneCallMeta(callRes, secrets);
          screenshotKey = await captureEvidence('ok');
          await emitSubstep({
            id: actId,
            kind: 'action',
            type: 'TYPE',
            phase: 'COMPLETED',
            outcome: 'PASSED',
            summary: 'Signed in with managed Test Account.',
            liveActivity: 'action',
            tookMs: Math.max(0, this.#now() - callStart),
            tokens: meta.tokens,
            reasoning: meta.reasoning ?? 'Midscene completed sign-in flow on live page.',
          });
        } else if (step.type === 'screenshot') {
          await ensureLoadedIfBlank();
          const actId = `${stepId}:a${attempt}:screenshot`;
          const callStart = this.#now();
          screenshotKey = await captureEvidence('ok');
          await emitSubstep({
            id: actId,
            kind: 'action',
            type: 'CAPTURE_SCREENSHOT',
            phase: 'COMPLETED',
            outcome: 'PASSED',
            summary: scrubText(title, secrets),
            liveActivity: 'observe',
            tookMs: Math.max(0, this.#now() - callStart),
            reasoning: 'Captured live page screenshot.',
          });
        } else if (step.type === 'files') {
          await ensureLoadedIfBlank();
          const actId = `${stepId}:a${attempt}:files`;
          const rawSelector = (step as { selector?: unknown }).selector;
          const selector = typeof rawSelector === 'string' && rawSelector.trim() ? rawSelector.trim() : undefined;
          await emitSubstep({
            id: actId,
            kind: 'action',
            type: 'TYPE',
            phase: 'STARTED',
            outcome: null,
            summary: scrubText(title, secrets),
            liveActivity: selector ? 'action' : 'model',
          });
          const callStart = this.#now();
          const fixtureDir = await mkdtemp(join(tmpdir(), 'qa-midscene-files-'));
          let uploadRes: { readonly method: string; readonly filename: string };
          try {
            if (!selector) modelCalls += 1;
            uploadRes = await performMidsceneFileUpload(page, agent, fixtureDir, title, selector, signal);
          } finally {
            await rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
          }
          screenshotKey = await captureEvidence('ok');
          await emitSubstep({
            id: actId,
            kind: 'action',
            type: 'TYPE',
            phase: 'COMPLETED',
            outcome: 'PASSED',
            summary: scrubText(title, secrets),
            liveActivity: 'action',
            tookMs: Math.max(0, this.#now() - callStart),
            reasoning: `Attached sandboxed fixture "${uploadRes.filename}" via ${uploadRes.method}.`,
          });
        } else if (step.type === 'assert') {
          await ensureLoadedIfBlank();
          const assertId = `${stepId}:a${attempt}:assert`;
          await emitSubstep({
            id: assertId,
            kind: 'assertion',
            type: 'ASSERT',
            phase: 'STARTED',
            outcome: null,
            summary: scrubText(title, secrets),
            liveActivity: 'observe',
            extra: { expectation: scrubText(title, secrets) },
          });
          const judgedShot = await page.screenshot({ type: 'png' }).catch(() => null);
          const judgedKey = judgedShot ? `step-${stepOrdinal}-a${attempt}-judged.png` : undefined;
          if (judgedShot) this.#o.recordFallbackFrame?.(session.sessionId, judgedShot);
          const judgedUpload = (async (): Promise<string | undefined> => {
            if (!judgedShot || !judgedKey) return undefined;
            try {
              await this.#o.evidence.put(job.teamId, job.runId, judgedKey, judgedShot, { mediaType: 'image/png' });
              return judgedKey;
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              // Synthetic DiscoveryRunWorkflow explore turns may run without a prcheck_run_records owner row.
              if (/PR check evidence owner not found/i.test(msg)) return undefined;
              throw err;
            }
          })();
          const judgedUploadSettled = judgedUpload.then(
            (key) => ({ ok: true as const, key }),
            (err: unknown) => ({ ok: false as const, err }),
          );
          const settleJudgedUpload = async (): Promise<void> => {
            const uploaded = await judgedUploadSettled;
            if (!uploaded.ok) throw uploaded.err;
            screenshotKey = uploaded.key;
          };
          const callStart = this.#now();
          modelCalls += 1;
          let matched = false;
          let judgeReason = '';
          let meta: ExtractedMidsceneMeta = {};
          try {
            if (agent.aiBoolean) {
              const boolRes = await agent.aiBoolean(title, { abortSignal: signal });
              matched = Boolean(boolRes);
              judgeReason = matched ? 'Assertion verified visually by Midscene.' : `Assertion failed visually: ${title}`;
            } else {
              const assertRes = await agent.aiAssert(title, undefined, { abortSignal: signal });
              meta = extractMidsceneCallMeta(assertRes, secrets);
              matched = true;
              judgeReason = meta.reasoning ?? 'Assertion verified visually by Midscene.';
            }
          } catch (assertErr) {
            await settleJudgedUpload();
            if (signal?.aborted) throw assertErr;
            const rawMsg = assertErr instanceof Error ? assertErr.message : String(assertErr);
            if (isMidsceneInfraError(rawMsg)) throw assertErr;
            matched = false;
            judgeReason = scrubText(rawMsg, secrets);
          }
          await settleJudgedUpload();

          status = matched ? 'PASSED' : 'FAILED';
          if (!matched) {
            failureCode = 'ASSERTION_FAILED';
            reason = judgeReason || scrubText(title, secrets);
          }
          await emitSubstep({
            id: assertId,
            kind: 'assertion',
            type: 'ASSERT',
            phase: 'COMPLETED',
            outcome: matched ? 'PASSED' : 'FAILED',
            summary: scrubText(title, secrets),
            liveActivity: 'model',
            tookMs: Math.max(0, this.#now() - callStart),
            tokens: meta.tokens,
            reasoning: meta.reasoning ?? scrubText(judgeReason, secrets),
            ...(failureCode ? { code: failureCode } : {}),
            extra: {
              expectation: scrubText(title, secrets),
              actual_summary: scrubText(judgeReason, secrets),
              reason: scrubText(judgeReason, secrets),
            },
          });
        } else {
          const directUrl = parseDirectOpenUrl(title, job.targetUrl);
          const actId = `${stepId}:a${attempt}:act`;
          await emitSubstep({
            id: actId,
            kind: 'action',
            type: directUrl ? 'NAVIGATE' : 'CLICK',
            phase: 'STARTED',
            outcome: null,
            summary: scrubText(title, secrets),
            liveActivity: directUrl ? 'action' : 'model',
          });
          const callStart = this.#now();
          let meta: ExtractedMidsceneMeta = {};
          if (directUrl) {
            await page.goto(directUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
            await waitAfterNav(page);
            meta = { reasoning: `Navigated directly to ${directUrl}` };
          } else {
            await ensureLoadedIfBlank();
            modelCalls += 1;
            const actRes = await agent.aiAct(title, { abortSignal: signal });
            await waitAfterNav(page);
            meta = extractMidsceneCallMeta(actRes, secrets);
          }
          screenshotKey = await captureEvidence('ok');
          await emitSubstep({
            id: actId,
            kind: 'action',
            type: directUrl ? 'NAVIGATE' : 'CLICK',
            phase: 'COMPLETED',
            outcome: 'PASSED',
            summary: scrubText(title, secrets),
            liveActivity: 'action',
            tookMs: Math.max(0, this.#now() - callStart),
            tokens: meta.tokens,
            reasoning: meta.reasoning ?? `Midscene executed "${scrubText(title, secrets)}" on live page.`,
          });
        }
      } catch (stepErr) {
        if (context.signal?.aborted) {
          throw new EngineError('CANCELLED', 'The step was cancelled', { stage: 'execute' });
        }
        const scrubbedReason = deadline?.aborted
          ? `Step timed out after ${context.timeoutMs}ms`
          : scrubText(stepErr instanceof Error ? stepErr.message : String(stepErr), secrets);
        screenshotKey ??= await captureEvidence('error');
        if (isMidsceneInfraError(scrubbedReason)) {
          throw new EngineError('MIDSCENE_INFRA_ERROR', `Step ${stepOrdinal} infra error: ${scrubbedReason}`, {
            stage: 'execute',
            retryable: true,
          });
        }
        failureCode = stepErr instanceof SignInSiteError ? stepErr.code : classifyMidsceneFailureCode(step, scrubbedReason);
        status = failureCode === 'ASSERTION_FAILED' ? 'FAILED' : 'BLOCKED';
        reason = scrubbedReason;
        await emitSubstep({
          id: `${stepId}:a${attempt}:failed`,
          kind: step.type === 'assert' ? 'assertion' : 'action',
          type: step.type === 'assert' ? 'ASSERT' : 'CLICK',
          phase: 'COMPLETED',
          outcome: status,
          summary: scrubText(title, secrets),
          liveActivity: 'action',
          tookMs: Math.max(0, this.#now() - startedEpochMs),
          reasoning: scrubbedReason,
          code: failureCode,
          extra: { reason: scrubbedReason },
        });
      }

      const endedEpochMs = this.#now();
      const durationMs = Math.max(0, endedEpochMs - startedEpochMs);
      const replayEndOffsetMs = replayOffsetFrom(session.recordingStartEpochMs, endedEpochMs);
      const observedUrl = typeof page.url === 'function' ? page.url() : undefined;

      await emit({
        eventId: `${stepId}:a${attempt}:completed`,
        elapsedMs: replayEndOffsetMs,
        replayOffsetMs: replayEndOffsetMs,
        kind: 'step.state',
        type: 'COMPLETED',
        phase: 'COMPLETED',
        outcome: status,
        correlation: { stepId, actionId: null, assertionId: null },
        safePayload: {
          ...stepSnapshot,
          ...(failureCode ? { failure_code: failureCode } : {}),
          ...(reason ? { reason } : {}),
        },
      });

      const activities = [...activityCollector.values()];
      return {
        stepId,
        stepOrdinal,
        attempt,
        runner: 'midscene',
        status,
        ...(failureCode ? { failureCode } : {}),
        ...(reason ? { reason } : {}),
        ...(observedUrl ? { observedUrl } : {}),
        durationMs,
        modelCalls,
        replayStartOffsetMs,
        replayEndOffsetMs,
        ...(screenshotKey ? { screenshotKey } : {}),
        ...(activities.length > 0 ? { activities } : {}),
      };
    } finally {
      await Promise.resolve(agent?.destroy()).catch(() => {});
      await attached?.disconnect();
    }
  }
}
