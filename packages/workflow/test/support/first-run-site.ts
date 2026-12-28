// SPDX-License-Identifier: MIT
// A small local shop used to exercise a first exploration end to end: real HTTP, real Chromium, no model.
// The primary button on every page changes nothing, except on /pricing, where "Buy now" leads to a waitlist.
import { createServer, type Server } from 'node:http';

const NAV = [
  ['/', 'Home'],
  ['/pricing', 'Pricing'],
  ['/features', 'Features'],
  ['/docs', 'Docs'],
  ['/contact', 'Contact'],
] as const;

const PAGES: Record<string, { title: string; body: string }> = {
  '/': { title: 'Acme', body: '<h1>Ship faster with Acme</h1><button type="button" data-primary>Start free trial</button>' },
  '/pricing': { title: 'Pricing', body: '<h1>Pricing</h1><p>Pro, $20 a month</p><a href="/waitlist" data-primary>Buy now</a>' },
  '/waitlist': { title: 'Waitlist', body: '<h1>Join the waitlist</h1><p>Checkout opens soon.</p><button type="button" data-primary>Notify me</button>' },
  '/features': { title: 'Features', body: '<h1>Features</h1><button type="button" data-primary>Watch demo</button>' },
  '/docs': { title: 'Docs', body: '<h1>Docs</h1><button type="button" data-primary>Search docs</button>' },
  '/contact': { title: 'Contact', body: '<h1>Contact</h1><button type="button" data-primary>Chat with us</button>' },
};

export const SITE_ROUTES = NAV.map(([route]) => route).filter((route) => route !== '/');

/** Browsers send every name under .localhost to this machine, so one server can stand in for several sites. */
const REDIRECTS: Record<string, string> = { localhost: 'www.localhost', 'partner.localhost': 'login.localhost' };

/** `privateUrl`: an address no exploration may reach. Every page loads it, and /internal redirects to it. */
export async function startFirstRunSite(privateUrl?: string): Promise<{ origin: string; originOf(host: string): string; close(): Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const [host, port] = (req.headers.host ?? '').split(':');
    const elsewhere = REDIRECTS[host!];
    if (elsewhere) {
      res.writeHead(301, { location: `http://${elsewhere}:${port}${req.url}` }).end();
      return;
    }
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (privateUrl && path === '/internal') {
      res.writeHead(302, { location: privateUrl }).end();
      return;
    }
    const page = PAGES[path];
    const nav = NAV.map(([href, label]) => `<a href="${href}">${label}</a>`).join(' ');
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>${page?.title ?? 'Not found'}</title><nav>${nav}</nav><main>${page?.body ?? '<h1>Not found</h1>'}</main>${privateUrl ? `<img src="${privateUrl}"><script>fetch(${JSON.stringify(privateUrl)}).catch(() => {})</script>` : ''}`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture site has no port');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    originOf: (host) => `http://${host}:${address.port}`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}
