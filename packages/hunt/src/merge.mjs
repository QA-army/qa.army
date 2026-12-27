// SPDX-License-Identifier: AGPL-3.0-only
// Merge: findings that describe one defect (same page, same broken behavior) become one candidate
// that keeps the clearest reproduction and every charter that hit it. Matching is deterministic,
// so a regrade of the same explorations merges the same way.
import { createHash } from 'node:crypto';

const STOPWORDS = new Set(
  'a an the and or of to in on at for with without is are was were be been not no does do did it its this that when after before from by as into than then shows show shown page'.split(' '),
);

/** Same-origin path with ids folded, so /issues/12 and /issues/31 are one page. */
export function normalizePath(value, targetUrl) {
  let path = String(value ?? '/').trim() || '/';
  try {
    const url = new URL(path, targetUrl ?? 'http://local.invalid/');
    path = url.pathname;
  } catch {
    path = path.split(/[?#]/)[0];
  }
  path = path
    .toLowerCase()
    .replace(/\/[0-9]+(?=\/|$)/g, '/:id')
    .replace(/\/[0-9a-f]{8,}(?=\/|$)/g, '/:id')
    .replace(/\/+$/, '');
  return path || '/';
}

export function titleTokens(title) {
  return new Set(
    String(title ?? '')
      .toLowerCase()
      .replace(/["'`“”‘’]/g, '')
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 1 && !STOPWORDS.has(t))
      .map(stem),
  );
}

/** A light suffix strip, so "deleted", "deleting" and "delete" compare equal. */
export function stem(token) {
  let t = token;
  if (t.length > 5 && t.endsWith('ing')) t = t.slice(0, -3);
  else if (t.length > 4 && t.endsWith('ed')) t = t.slice(0, -2);
  else if (t.length > 4 && t.endsWith('es')) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
  if (t.length > 4 && t.endsWith('e')) t = t.slice(0, -1);
  return t;
}

export function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 1;
  let both = 0;
  for (const t of a) if (b.has(t)) both++;
  return both / (a.size + b.size - both);
}

export function fingerprint(path, title) {
  return createHash('sha256').update(`${path}\u0000${[...titleTokens(title)].sort().join(' ')}`).digest('hex').slice(0, 16);
}

/**
 * Merges raw explore findings into candidates, most severe first. Each candidate keeps the
 * finding with the longest reproduction as its representative.
 * @param {readonly any[]} findings explore findings, each tagged with charter, credential and persona
 * @param {{ targetUrl?: string, threshold?: number, existing?: readonly any[] }} [options]
 */
export function mergeFindings(findings, { targetUrl, threshold = 0.55, existing = [] } = {}) {
  /** @type {any[]} */
  const candidates = existing.map((c) => ({ ...c, charters: [...c.charters], tokens: titleTokens(c.title) }));
  for (const f of findings) {
    const title = String(f?.title ?? '').trim();
    if (!title) continue;
    const path = normalizePath(f.path, targetUrl);
    const tokens = titleTokens(title);
    const match = candidates.find((c) => c.normalizedPath === path && jaccard(c.tokens, tokens) >= threshold);
    const reproduction = Array.isArray(f.reproduction) ? f.reproduction.map(String).filter(Boolean) : [];
    if (match) {
      if (f.charter && !match.charters.includes(f.charter)) match.charters.push(f.charter);
      match.severity = Math.max(match.severity, Number(f.severity) || 1);
      if (f.kind === 'issue') match.kind = 'issue';
      if (reproduction.length > match.reproduction.length) {
        Object.assign(match, {
          title,
          expected: String(f.expected ?? match.expected),
          actual: String(f.actual ?? match.actual),
          reproduction,
          path: f.path ?? match.path,
          credential: f.credential ?? match.credential,
          artifactId: f.artifactId ?? match.artifactId,
          tokens,
        });
      }
      continue;
    }
    candidates.push({
      id: `fnd_${fingerprint(path, title)}`,
      title,
      kind: f.kind === 'warning' ? 'warning' : 'issue',
      severity: Math.min(Math.max(Number(f.severity) || 1, 1), 5),
      expected: String(f.expected ?? ''),
      actual: String(f.actual ?? ''),
      reproduction,
      path: f.path ?? '/',
      normalizedPath: path,
      credential: f.credential ?? null,
      artifactId: f.artifactId ?? null,
      charters: f.charter ? [f.charter] : [],
      status: 'candidate',
      tokens,
    });
  }
  candidates.sort((a, b) => b.severity - a.severity || (a.kind === b.kind ? 0 : a.kind === 'issue' ? -1 : 1));
  return candidates.map(({ tokens: _tokens, ...rest }) => rest);
}
