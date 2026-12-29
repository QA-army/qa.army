// A local Chromium that reaches the network only through the given proxy. `web()` has no proxy option, so the
// browser is started here and handed over by its DevTools address, as a hosted browser would be.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserProvider } from '@e2e-dev/web';
import { type BrowserContext, chromium } from 'playwright-core';
import { notePageRequests } from '../../../src/devices/local-chromium/page-requests.ts';

async function devToolsAddress(profile: string): Promise<string> {
  for (const until = Date.now() + 10_000; ; await delay(50)) {
    const match = /^(\d+)\n(\/devtools\/browser\/\S+)/.exec(await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => ''));
    if (match) return `ws://127.0.0.1:${match[1]}${match[2]}`;
    if (Date.now() > until) throw new Error('Chromium gave no DevTools address');
  }
}

export function guardedChromium(proxyServer: string, unreachedFile = process.env.QAARMY_UNREACHED_FILE): BrowserProvider {
  const open = new Map<string, BrowserContext>();
  return {
    name: 'local-chromium',
    async acquire({ signal }) {
      signal.throwIfAborted();
      const profile = await mkdtemp(join(tmpdir(), 'qa-web-'));
      let context: BrowserContext | undefined;
      try {
        context = await chromium.launchPersistentContext(profile, {
          headless: true,
          chromiumSandbox: process.platform !== 'linux',
          // Loopback included, and WebRTC too: nothing may go around the proxy.
          proxy: { server: proxyServer, bypass: '<-loopback>' },
          args: ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
        });
        if (unreachedFile) notePageRequests(context, unreachedFile);
        const cdpEndpoint = await devToolsAddress(profile);
        open.set(profile, context);
        return { id: profile, cdpEndpoint };
      } catch (error) {
        await context?.close().catch(() => {});
        await rm(profile, { recursive: true, force: true });
        throw error;
      }
    },
    async release({ id }) {
      await open.get(id)?.close().catch(() => {});
      open.delete(id);
      await rm(id, { recursive: true, force: true });
    },
  };
}
