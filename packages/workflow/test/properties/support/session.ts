// A browser session without a browser: its pages emit what a test makes them emit.
import { EventEmitter } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LocalChromiumSessionManager, type LocalChromiumSessionManagerOptions } from '../../../src/devices/local-chromium/session-manager.ts';
import type { RunJob } from '../../../src/runs/engine.ts';
import { png } from './png.ts';
import { type LiveActivityPayload, type LiveFramePayload, MemoryEvidenceStore } from '../../../src/runs/evidence.ts';

const PICTURE = png(320, 200);

export class WatchedEvidence extends MemoryEvidenceStore {
  readonly frames: LiveFramePayload[] = [];
  readonly activity: LiveActivityPayload[] = [];
  async putLiveFrame(_team: string, _run: string, frame: LiveFramePayload): Promise<boolean> {
    this.frames.push(frame);
    return true;
  }
  async putLiveActivity(_team: string, _run: string, activity: LiveActivityPayload): Promise<boolean> {
    this.activity.push(activity);
    return true;
  }
  async text(name: string, runId = 'run'): Promise<string | null> {
    const kept = await this.get('team', runId, name);
    return kept && new TextDecoder().decode(kept.bytes);
  }
}

/** A tab. `say` is a console line of the site, `request` one it makes. */
export class FakePage extends EventEmitter {
  address = 'about:blank';
  isClosed = () => false;
  url = () => this.address;
  goto = async (url: string) => void (this.address = url);
  waitForLoadState = async () => {};
  screenshot = async () => PICTURE;
  evaluate = async () => ({});
  /** Its console and its requests, as Playwright tells them. */
  say(text: string, level = 'log'): void {
    this.emit('console', { type: () => level, text: () => text, location: () => ({ url: this.address }) });
  }
  request(url: string): void {
    this.emit('request', { url: () => url, method: () => 'GET', resourceType: () => 'fetch' });
  }
}

export class FakeContext extends EventEmitter {
  readonly tabs: FakePage[] = [new FakePage()];
  pages = () => this.tabs;
  newPage = async () => this.open();
  close = async () => {};
  open(): FakePage {
    const page = new FakePage();
    this.tabs.push(page);
    this.emit('page', page);
    return page;
  }
}

export const webJob = (over: Partial<RunJob> = {}): RunJob =>
  ({ runId: 'run', teamId: 'team', projectId: 'prj', testId: 't', testTitle: 'T', steps: [{ type: 'act', title: 'Open the menu' }], platform: 'web', deviceModel: null, executionMode: 'fast', targetUrl: 'https://app.example/', ...over }) as RunJob;

export interface Launched {
  recordVideo?: unknown;
  viewport?: { width: number; height: number };
}

/** A session manager whose browsers are FakeContexts. `webm` is what the browser recorded, when it was asked to. */
export function fakeSessions(workDir: string, evidence: MemoryEvidenceStore, options: Partial<LocalChromiumSessionManagerOptions> & { webm?: string | null } = {}) {
  const contexts: FakeContext[] = [];
  const launched: Launched[] = [];
  const watched: boolean[] = [];
  const { webm = null, ...rest } = options;
  const manager = new LocalChromiumSessionManager({
    workDir,
    evidence,
    workerId: 'w1',
    startLiveFramePublisher: async () => {
      watched[launched.length - 1] = true;
      return { stop: async () => {} };
    },
    acquireBrowser: async (root, _ref, launchOptions) => {
      const context = new FakeContext();
      contexts.push(context);
      launched.push(launchOptions as Launched);
      watched.push(false);
      launchOptions?.onContext?.(context as never);
      return {
        id: `lease-${contexts.length}`,
        handle: () => ({ cdpEndpoint: `ws://127.0.0.1:9222/devtools/browser/${contexts.length}` }),
        release: async () => {
          if (webm !== null && launchOptions?.recordVideo) {
            await mkdir(join(root, 'video'), { recursive: true });
            await writeFile(join(root, 'video', 'session.webm'), webm);
          }
          return { closure: { status: 'verified' as const } };
        },
      } as never;
    },
    ...rest,
  });
  return { manager, contexts, launched, watched };
}
