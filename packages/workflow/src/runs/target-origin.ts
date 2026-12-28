// SPDX-License-Identifier: MIT
/**
 * The origin an exploration works on when the address it was given redirects. A site that only moves its
 * visitors between "example.com" and "www.example.com", or from http to https, is still the same site.
 * Everything else, a subdomain, another domain or a sign-in provider, is not: null.
 */
export function sameSiteLanding(targetUrl: string, landedUrl: string): string | null {
  let target: URL;
  let landed: URL;
  try {
    target = new URL(targetUrl);
    landed = new URL(landedUrl);
  } catch {
    return null;
  }
  const upgraded = target.protocol === 'http:' && landed.protocol === 'https:';
  if (landed.protocol !== target.protocol && !upgraded) return null;
  if (landed.protocol !== 'http:' && landed.protocol !== 'https:') return null;
  if (landed.port !== target.port || landed.username || landed.password) return null;
  const bare = (url: URL) => url.hostname.toLowerCase().replace(/^www\./, '');
  return bare(landed) === bare(target) ? landed.origin : null;
}
