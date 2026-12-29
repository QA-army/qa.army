// SPDX-License-Identifier: MIT
// Which hosts the page that a browser shows now could not reach. The address guard's proxy sees hosts only. The browser
// knows which page asked, and whether it asked for the page itself or for something on it.
import { renameSync, truncateSync, writeFileSync } from 'node:fs';
import type { BrowserContext, Page } from '@qa-army/runner/midscene';

type Request = Parameters<Parameters<BrowserContext['route']>[1]>[1];

export interface UnreachedHost {
  readonly host: string;
  /** The page itself was sent there, and not a frame, a script or a request on it. */
  readonly page: boolean;
}

export interface PageRequests {
  /** What the page that is open now could not reach. */
  current(): readonly UnreachedHost[];
  /** A new step starts. What an earlier step's page missed counts only while that page stays open at the same address. */
  nextStep(): void;
}

interface Missed extends UnreachedHost {
  readonly request?: Request;
  step: number;
  address: string;
}

interface OpenPage {
  readonly page: Page;
  /** The newest request for the page itself. */
  navigation?: Request;
  navigating: boolean;
  missed: Missed[];
}

/** The address without its query. A fragment counts when an app keeps its route there. */
function addressOf(page: Page): string {
  const [address = '', fragment = ''] = page.url().split('#');
  return address.split('?')[0]! + (/^!?\//.test(fragment) ? `#${fragment}` : '');
}

export function watchPageRequests(context: BrowserContext, onChange: () => void = () => {}): PageRequests {
  const open: OpenPage[] = [];
  let step = 0;

  const add = (page: Page): OpenPage => {
    const known = open.find((entry) => entry.page === page);
    if (known) return known;
    const entry: OpenPage = { page, navigating: false, missed: [] };
    open.push(entry);
    page.on('framenavigated', (frame) => {
      if (frame.parentFrame()) return;
      // A route change inside an app asks for no new page and keeps what its page missed.
      if (entry.navigating) entry.missed = entry.missed.filter((one) => one.request === entry.navigation);
      entry.navigating = false;
      onChange();
    });
    page.on('websocket', (socket) => socket.on('socketerror', () => miss(page, socket.url())));
    page.on('close', () => {
      // The last page keeps its facts: a browser closes before its Run is judged.
      if (!open.some((other) => other !== entry && other.navigation)) return;
      open.splice(open.indexOf(entry), 1);
      onChange();
    });
    return entry;
  };

  const miss = (page: Page, url: string, request?: Request) => {
    const entry = add(page);
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    const itself = request !== undefined && request === entry.navigation;
    if (entry.missed.some((one) => one.host === host && one.page === itself && one.step === step && (!itself || one.request === request))) return;
    entry.missed.push({ host, page: itself, step, address: addressOf(page), ...(request ? { request } : {}) });
    onChange();
  };

  const onRequest = (request: Request, seen: (page: Page) => void) => {
    try {
      seen(request.frame().page());
    } catch {
      // A service worker's request, or a page that is already gone, belongs to no open page.
    }
  };
  context.on('request', (request) => onRequest(request, (page) => {
    if (!request.isNavigationRequest() || request.frame().parentFrame()) return;
    Object.assign(add(page), { navigation: request, navigating: true });
  }));
  // An https address fails to load. An http address gets the proxy's own 403.
  context.on('requestfailed', (request) => onRequest(request, (page) => miss(page, request.url(), request)));
  context.on('response', (response) => {
    if (response.status() === 403) onRequest(response.request(), (page) => miss(page, response.url(), response.request()));
  });
  context.on('page', add);
  for (const page of context.pages()) add(page);

  const shown = () => open.findLast((entry) => entry.navigation);
  return {
    current() {
      const entry = shown();
      if (!entry) return [];
      const address = addressOf(entry.page);
      return entry.missed.filter((one) => one.step === step || one.address === address).map(({ host, page }) => ({ host, page }));
    },
    nextStep() {
      // An app may move to another route while it loads, so the address is the one its step ended on.
      for (const entry of open) for (const one of entry.missed) if (one.step === step) one.address = addressOf(entry.page);
      step += 1;
    },
  };
}

/**
 * Keeps a file up to date with what the browser's page could not reach, for a worker that does not hold the browser.
 * It never throws: browser events call it, and an error there would stop the whole process.
 */
export function notePageRequests(context: BrowserContext, file: string): void {
  const note = () => {
    try {
      // Renamed into place: the browser's process can be stopped at any moment.
      writeFileSync(`${file}.part`, JSON.stringify(requests.current()));
      renameSync(`${file}.part`, file);
    } catch {
      // An older note would be wrong now. An empty one reads as "not known", the same as none.
      try {
        truncateSync(file);
      } catch {}
    }
  };
  const requests = watchPageRequests(context, note);
  note();
}
