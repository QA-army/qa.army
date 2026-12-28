// SPDX-License-Identifier: MIT
// Pure zero-dependency PostHog signal normalizers & BugEvidencePacket contracts shared across
// @qa-army-platform/contracts, @qa-army/workflow, @qa-army/runner, and downstream cloud services.
import { createHash } from 'node:crypto';

export type BugKind =
  | 'ASSERTION_FAILED'
  | 'HTTP_5XX'
  | 'UNCAUGHT_EXCEPTION'
  | 'LATENCY_REGRESSION'
  | 'MEMORY_REGRESSION'
  | 'LAYOUT_INSTABILITY'
  | 'EXPLORE_FINDING'
  | 'PERSONA_AUDIT';

export type BugCategory = 'FUNCTIONAL' | 'LATENCY_CPU' | 'MEMORY' | 'CONSOLE_5XX';
export type BugSeverity = 'P0' | 'P1' | 'P2' | 'P3';

export interface BugPerformanceMetrics {
  inpMs?: number;
  totalBlockingTimeMs?: number;
  stepSettleMs?: number;
  apiTtfbMs?: number;
  slowestRequest?: {
    method: string;
    path: string;
    status: number;
    durationMs: number;
  };
  loafCulpritScript?: string;
  clsScore?: number;
  layoutThrashMs?: number;
}

export interface BugMemoryMetrics {
  jsHeapUsedMb?: number;
  peakHeapMb?: number;
  retainedHeapDeltaMb?: number;
  domNodes?: number;
  domNodesDelta?: number;
  jsEventListeners?: number;
}

export interface BugEvidencePacket {
  schemaVersion: 'bug-evidence-packet.v1';
  kind: BugKind;
  category: BugCategory;
  severity: BugSeverity;
  title: string;
  summary?: string;
  fingerprint: string;
  stepId?: string;
  stepSequence: number;
  stepLabel: string;
  observedUrlPath?: string;
  replayOffsetMs?: number;
  replayWindowMs?: number[];
  performance?: BugPerformanceMetrics;
  memory?: BugMemoryMetrics;
  consoleLines: string[];
  networkLines: string[];
  screenshotEvidenceId?: string;
  videoEvidenceId?: string;
}

export type PostHogSignalKind = 'ERROR_TRACKING' | 'RAGE_CLICK' | 'DEAD_CLICK' | 'FUNNEL_DROP';

export interface NormalizedPostHogSignal {
  readonly kind: PostHogSignalKind;
  readonly fingerprint: string;
  readonly idempotencyKey: string;
  readonly title: string;
  readonly summary: string;
  readonly routePath: string;
  readonly severity: BugSeverity;
  readonly occurredAt?: string;
  readonly eventCount?: number;
  readonly dropRatePercent?: number;
  readonly replayId?: string;
  readonly issueId?: string;
  readonly release?: string;
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
}

export const POSTHOG_MAX_EXCERPT_CHARS = 4000;
const MAX_TITLE_CHARS = 240;
const MAX_ROUTE_CHARS = 512;
const MAX_GOAL_CHARS = 2000;

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi;
const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g;
const POSTHOG_TOKEN_PATTERN = /\bph[cxs]_[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/gi;
const VENDOR_KEY_PATTERN =
  /\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[0-9A-Z]{16})\b/g;
const DASH_KEY_PATTERN = /\bsk-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/g;
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi;
const SENSITIVE_QUERY_PARAM_PATTERN =
  /([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|secret|password|passwd|pwd|auth|code|session|session_id|signature|sig|email|X-Amz-[A-Za-z0-9-]+)=)[^&\s"'<>]+/gi;
const SECRET_ASSIGNMENT_PATTERN =
  /(["']?)\b([A-Za-z0-9_-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|credential|authorization|cookie|set-cookie|session[_-]?id|x-amz-signature))\1(\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;"'}\]]+)/gi;
const NOT_SECRET_LITERAL = /^["']?(?:true|false|null|undefined|none|nil|\[redacted[^\]]*\])["']?$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function asNonNegInt(value: unknown): number | undefined {
  const n = asFiniteNumber(value);
  return n !== undefined && n >= 0 ? Math.round(n) : undefined;
}

function clampText(text: string, maxLen: number): string {
  const limit = Math.max(0, Math.min(maxLen, POSTHOG_MAX_EXCERPT_CHARS));
  if (text.length <= limit) return text;
  if (limit <= 1) return text.slice(0, limit);
  return `${text.slice(0, limit - 1)}…`;
}

/**
 * Strips emails, bearer/basic auth headers, JWTs, API keys, private keys, X-Amz query/header
 * tokens, secret assignments, and prompt-injection delimiters/tags/roles from untrusted PostHog
 * excerpts while enforcing a hard <= 4000-char ceiling.
 */
export function scrubPostHogExcerpt(raw: string, maxLen = POSTHOG_MAX_EXCERPT_CHARS): string {
  const cleaned = String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/<<<+/g, '[lt-fence]')
    .replace(/>>>+/g, '[gt-fence]')
    .replace(/<\/?\s*(?:system|assistant|developer|user|tool|untrusted_page_data)\b[^>]*>/gi, '[redacted-tag]')
    .replace(/^\s*(?:system|assistant|developer)\s*:/gim, '[untrusted-role]:')
    .replace(/ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/gi, '[neutralized-directive]')
    .replace(PRIVATE_KEY_PATTERN, '[redacted-private-key]')
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(AUTH_SCHEME_PATTERN, (_m, scheme: string) => `${scheme} [redacted]`)
    .replace(JWT_PATTERN, '[redacted-jwt]')
    .replace(POSTHOG_TOKEN_PATTERN, '[redacted-token]')
    .replace(VENDOR_KEY_PATTERN, '[redacted-token]')
    .replace(DASH_KEY_PATTERN, '[redacted-token]')
    .replace(SENSITIVE_QUERY_PARAM_PATTERN, '$1[redacted]')
    .replace(SECRET_ASSIGNMENT_PATTERN, (match, quote: string, name: string, sep: string, value: string) => {
      if (NOT_SECRET_LITERAL.test(value)) return match;
      const masked = value.startsWith('"') ? '"[redacted]"' : value.startsWith("'") ? "'[redacted]'" : '[redacted]';
      return `${quote}${name}${quote}${sep}${masked}`;
    })
    .trim();
  return clampText(cleaned, maxLen);
}

/**
 * Normalizes a PostHog URL or pathname into a safe, bounded relative route path (`^/`),
 * stripping origins, query parameters, and dynamic UUID/numeric/entity IDs.
 */
export function normalizePostHogRoutePath(rawUrlOrPath: unknown): string {
  const raw = asNonEmptyString(rawUrlOrPath);
  if (!raw) return '/';
  try {
    const parsed = /^https?:\/\//i.test(raw)
      ? new URL(raw)
      : raw.startsWith('//')
        ? new URL(`https:${raw}`)
        : new URL(raw.startsWith('/') ? raw : `/${raw}`, 'https://qa.invalid');
    const normalized = (parsed.pathname || '/')
      .replace(/\/{2,}/g, '/')
      .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/:uuid')
      .replace(/\/(?:prj|wsp|run|tst|bug|fix|prv|sig|phc)_[a-f0-9]{12,32}(?=\/|$)/gi, '/:id')
      .replace(/\/\d+(?=\/|$)/g, '/:num');
    const safe = normalized.startsWith('/') ? normalized : `/${normalized}`;
    return safe.slice(0, MAX_ROUTE_CHARS);
  } catch {
    return '/';
  }
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function computeSignalFingerprint(kind: PostHogSignalKind, routePath: string, signature: string): string {
  const cleanSig = scrubPostHogExcerpt(signature, 240).toLowerCase() || 'unknown';
  return sha256Hex(`POSTHOG::${kind}::${routePath}::${cleanSig}`);
}

function propsOf(record: Record<string, unknown>): Record<string, unknown> {
  return isRecord(record.properties) ? record.properties : record;
}

function extractRoute(record: Record<string, unknown>, props: Record<string, unknown>): string {
  const candidate =
    asNonEmptyString(props.$pathname) ??
    asNonEmptyString(record.pathname) ??
    asNonEmptyString(props.pathname) ??
    asNonEmptyString(record.route) ??
    asNonEmptyString(props.route) ??
    asNonEmptyString(props.$current_url) ??
    asNonEmptyString(record.$current_url) ??
    asNonEmptyString(record.url) ??
    asNonEmptyString(props.url);
  return normalizePostHogRoutePath(candidate);
}

function extractOccurredAt(record: Record<string, unknown>, props: Record<string, unknown>): string | undefined {
  const raw =
    asNonEmptyString(record.last_seen) ??
    asNonEmptyString(record.lastSeen) ??
    asNonEmptyString(record.timestamp) ??
    asNonEmptyString(props.timestamp) ??
    asNonEmptyString(record.first_seen) ??
    asNonEmptyString(record.created_at);
  if (!raw) return undefined;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

function extractStackExcerpt(rawList: unknown): string | undefined {
  if (!Array.isArray(rawList) || rawList.length === 0) return undefined;
  const first = rawList[0];
  if (!isRecord(first)) return undefined;
  const type = asNonEmptyString(first.type);
  const value = asNonEmptyString(first.value);
  const stack = isRecord(first.stacktrace) && Array.isArray(first.stacktrace.frames) ? first.stacktrace.frames : [];
  const topFrames = stack
    .slice(-3)
    .reverse()
    .map((frame) => {
      if (!isRecord(frame)) return '';
      const fn = asNonEmptyString(frame.function) ?? 'anonymous';
      const file = asNonEmptyString(frame.filename) ?? asNonEmptyString(frame.module) ?? '';
      const line = asNonNegInt(frame.lineno);
      return file ? `${fn} (${file}${line !== undefined ? `:${line}` : ''})` : fn;
    })
    .filter(Boolean);
  const parts: string[] = [];
  if (type || value) parts.push([type, value].filter(Boolean).join(': '));
  if (topFrames.length > 0) parts.push(`Frames: ${topFrames.join(' <- ')}`);
  return parts.length > 0 ? parts.join('\n') : undefined;
}

/**
 * Normalizes a PostHog Error Tracking issue or `$exception` event payload.
 * Returns null for non-matching shapes or resolved/suppressed/ignored issues.
 */
export function normalizePostHogErrorIssue(issue: unknown): NormalizedPostHogSignal | null {
  if (!isRecord(issue)) return null;
  const unwrapped = isRecord(issue.issue) ? issue.issue : issue;
  const props = propsOf(unwrapped);

  const status = asNonEmptyString(unwrapped.status)?.toLowerCase();
  if (status === 'resolved' || status === 'suppressed' || status === 'ignored') {
    return null;
  }

  const eventName = asNonEmptyString(unwrapped.event);
  const exceptionList = props.$exception_list ?? unwrapped.$exception_list ?? unwrapped.exception_list;
  const firstException = Array.isArray(exceptionList) && isRecord(exceptionList[0]) ? exceptionList[0] : undefined;

  const issueId =
    asNonEmptyString(unwrapped.id) ??
    asNonEmptyString(unwrapped.issue_id) ??
    asNonEmptyString(props.$exception_issue_id);
  const exceptionType =
    asNonEmptyString(unwrapped.name) ??
    asNonEmptyString(unwrapped.type) ??
    asNonEmptyString(props.$exception_type) ??
    asNonEmptyString(firstException?.type);
  const exceptionMsg =
    asNonEmptyString(unwrapped.description) ??
    asNonEmptyString(unwrapped.message) ??
    asNonEmptyString(unwrapped.value) ??
    asNonEmptyString(props.$exception_message) ??
    asNonEmptyString(firstException?.value);
  const rawFingerprint =
    asNonEmptyString(unwrapped.fingerprint) ??
    asNonEmptyString(props.$exception_fingerprint);

  const looksLikeError =
    eventName === '$exception' ||
    exceptionType !== undefined ||
    exceptionMsg !== undefined ||
    rawFingerprint !== undefined ||
    Array.isArray(exceptionList) ||
    isRecord(unwrapped.aggregations);
  if (!looksLikeError || (!exceptionType && !exceptionMsg && !issueId)) {
    return null;
  }

  const routePath = extractRoute(unwrapped, props);
  const aggs = isRecord(unwrapped.aggregations) ? unwrapped.aggregations : {};
  const occurrences =
    asNonNegInt(aggs.occurrences) ??
    asNonNegInt(unwrapped.occurrences) ??
    asNonNegInt(unwrapped.count) ??
    1;
  const usersCount =
    asNonNegInt(aggs.users) ??
    asNonNegInt(unwrapped.users_count) ??
    asNonNegInt(unwrapped.users);
  const level = (asNonEmptyString(unwrapped.level) ?? asNonEmptyString(props.$exception_level) ?? 'error').toLowerCase();
  const handled = props.$exception_handled === true || unwrapped.handled === true;

  let severity: BugSeverity = 'P1';
  if (level === 'fatal' || (!handled && (occurrences >= 50 || (usersCount ?? 0) >= 10))) {
    severity = 'P0';
  } else if (level === 'warning' || level === 'info') {
    severity = 'P2';
  }

  const cleanType = scrubPostHogExcerpt(exceptionType ?? 'RuntimeError', 120);
  const cleanMsg = scrubPostHogExcerpt(exceptionMsg ?? '', 300);
  const title = clampText(
    cleanMsg && !cleanMsg.startsWith(cleanType) ? `${cleanType}: ${cleanMsg}` : cleanType || cleanMsg,
    MAX_TITLE_CHARS,
  );

  const stackExcerpt = extractStackExcerpt(exceptionList);
  const summaryParts = [
    cleanMsg ? `Error: ${cleanMsg}` : `Issue: ${cleanType}`,
    `Route: ${routePath}`,
    `Occurrences: ${occurrences}${usersCount !== undefined ? `, Users affected: ${usersCount}` : ''}`,
    ...(stackExcerpt ? [stackExcerpt] : []),
  ];
  const summary = scrubPostHogExcerpt(summaryParts.join('\n'), POSTHOG_MAX_EXCERPT_CHARS);

  const signature = rawFingerprint ?? `${cleanType}:${cleanMsg || issueId || 'error'}`;
  const fingerprint = computeSignalFingerprint('ERROR_TRACKING', routePath, signature);
  const idempotencyKey = `ph:err:${issueId ? scrubPostHogExcerpt(issueId, 64) : fingerprint.slice(0, 32)}`;
  const occurredAt = extractOccurredAt(unwrapped, props);
  const release = asNonEmptyString(props.$release) ?? asNonEmptyString(unwrapped.release);

  return {
    kind: 'ERROR_TRACKING',
    fingerprint,
    idempotencyKey,
    title,
    summary,
    routePath,
    severity,
    ...(occurredAt ? { occurredAt } : {}),
    eventCount: occurrences,
    ...(issueId ? { issueId: scrubPostHogExcerpt(issueId, 128) } : {}),
    ...(release ? { release: scrubPostHogExcerpt(release, 128) } : {}),
    metadata: {
      level,
      handled,
      ...(usersCount !== undefined ? { usersCount } : {}),
      ...(rawFingerprint ? { posthogFingerprint: scrubPostHogExcerpt(rawFingerprint, 128) } : {}),
    },
  };
}

/**
 * Normalizes a PostHog Session Replay friction row or `$rageclick` / `$deadclick` event.
 */
export function normalizePostHogReplayFriction(row: unknown): NormalizedPostHogSignal | null {
  if (!isRecord(row)) return null;
  const props = propsOf(row);

  const eventHint =
    asNonEmptyString(row.event) ??
    asNonEmptyString(row.kind) ??
    asNonEmptyString(row.friction_type) ??
    asNonEmptyString(row.frictionType) ??
    asNonEmptyString(row.type) ??
    '';
  const rageClicks = asNonNegInt(row.rage_clicks ?? row.rageClicks ?? props.rage_clicks);
  const deadClicks = asNonNegInt(row.dead_clicks ?? row.deadClicks ?? props.dead_clicks);

  const isRage = /rage/i.test(eventHint) || (rageClicks !== undefined && rageClicks > 0);
  const isDead = /dead/i.test(eventHint) || (deadClicks !== undefined && deadClicks > 0);
  if (!isRage && !isDead) return null;

  const kind: PostHogSignalKind = isDead && !isRage ? 'DEAD_CLICK' : 'RAGE_CLICK';
  const routePath = extractRoute(row, props);
  const rawSelector =
    asNonEmptyString(row.selector) ??
    asNonEmptyString(props.$el_selector) ??
    asNonEmptyString(props.selector);
  const rawElText =
    asNonEmptyString(row.element_text) ??
    asNonEmptyString(row.elementText) ??
    asNonEmptyString(props.$el_text) ??
    asNonEmptyString(row.text);
  const tagName = asNonEmptyString(row.tag_name) ?? asNonEmptyString(props.$el_tag_name);

  const selector = rawSelector ? scrubPostHogExcerpt(rawSelector, 160) : undefined;
  const elText = rawElText ? scrubPostHogExcerpt(rawElText, 120) : undefined;
  const targetLabel = elText ? `"${elText}"` : selector ?? tagName ?? 'interactive element';

  const count =
    (kind === 'DEAD_CLICK' ? deadClicks : rageClicks) ??
    asNonNegInt(row.count) ??
    asNonNegInt(row.occurrences) ??
    1;
  const usersCount = asNonNegInt(row.users ?? row.users_count);
  const replayId =
    asNonEmptyString(row.replay_id) ??
    asNonEmptyString(row.replayId) ??
    asNonEmptyString(row.session_id) ??
    asNonEmptyString(row.$session_id) ??
    asNonEmptyString(props.$session_id);

  const severity: BugSeverity = count >= 10 || (usersCount ?? 0) >= 5 ? 'P1' : 'P2';
  const label = kind === 'DEAD_CLICK' ? 'Dead click' : 'Rage click';
  const title = clampText(`${label} on ${targetLabel} at ${routePath}`, MAX_TITLE_CHARS);
  const summary = scrubPostHogExcerpt(
    [
      `${label} friction detected on ${routePath}.`,
      `Target: ${targetLabel}${selector ? ` (selector: ${selector})` : ''}`,
      `Events: ${count}${usersCount !== undefined ? `, Users: ${usersCount}` : ''}`,
      ...(replayId ? [`Replay session: ${scrubPostHogExcerpt(replayId, 80)}`] : []),
    ].join('\n'),
    POSTHOG_MAX_EXCERPT_CHARS,
  );

  const fingerprint = computeSignalFingerprint(kind, routePath, selector ?? elText ?? tagName ?? 'element');
  const idempotencyKey = `ph:${kind === 'DEAD_CLICK' ? 'dead' : 'rage'}:${fingerprint.slice(0, 32)}`;
  const occurredAt = extractOccurredAt(row, props);

  return {
    kind,
    fingerprint,
    idempotencyKey,
    title,
    summary,
    routePath,
    severity,
    ...(occurredAt ? { occurredAt } : {}),
    eventCount: count,
    ...(replayId ? { replayId: scrubPostHogExcerpt(replayId, 128) } : {}),
    metadata: {
      ...(selector ? { selector } : {}),
      ...(tagName ? { tagName: scrubPostHogExcerpt(tagName, 40) } : {}),
      ...(usersCount !== undefined ? { usersCount } : {}),
    },
  };
}

/**
 * Normalizes a PostHog Funnel drop insight or step conversion drop row.
 */
export function normalizePostHogFunnelDrop(row: unknown): NormalizedPostHogSignal | null {
  if (!isRecord(row)) return null;
  const props = propsOf(row);

  const funnelName =
    asNonEmptyString(row.funnel_name) ??
    asNonEmptyString(row.funnelName) ??
    asNonEmptyString(row.name) ??
    asNonEmptyString(row.insight_name);
  const stepName =
    asNonEmptyString(row.step_name) ??
    asNonEmptyString(row.stepName) ??
    asNonEmptyString(row.to_step) ??
    asNonEmptyString(row.toStep);
  const fromStep = asNonEmptyString(row.from_step) ?? asNonEmptyString(row.fromStep);
  const insightId = asNonEmptyString(row.insight_id) ?? asNonEmptyString(row.insightId) ?? asNonEmptyString(row.id);

  const entered = asNonNegInt(row.entered_count ?? row.enteredCount ?? row.total_count ?? row.totalCount);
  const converted = asNonNegInt(row.converted_count ?? row.convertedCount);
  let dropRate = asFiniteNumber(row.drop_rate ?? row.dropRate);
  if (dropRate === undefined) {
    const convRate = asFiniteNumber(row.conversion_rate ?? row.conversionRate);
    if (convRate !== undefined) {
      dropRate = Math.max(0, 100 - convRate);
    } else if (entered !== undefined && entered > 0 && converted !== undefined) {
      dropRate = Math.max(0, ((entered - converted) / entered) * 100);
    }
  }
  const dropOffCount =
    asNonNegInt(row.drop_off_count ?? row.dropOffCount) ??
    (entered !== undefined && converted !== undefined ? Math.max(0, entered - converted) : undefined);

  if ((!funnelName && !stepName && !fromStep) || dropRate === undefined || dropRate <= 0) {
    return null;
  }

  const roundedDrop = Math.round(Math.min(100, Math.max(0, dropRate)) * 100) / 100;
  const routePath = extractRoute(row, props);
  const cleanFunnel = scrubPostHogExcerpt(funnelName ?? 'Funnel', 100);
  const cleanStep = scrubPostHogExcerpt(stepName ?? fromStep ?? routePath, 100);
  const transitionLabel = fromStep && stepName ? `${scrubPostHogExcerpt(fromStep, 60)} -> ${cleanStep}` : cleanStep;

  let severity: BugSeverity = 'P2';
  if (roundedDrop >= 80 && (entered ?? 0) >= 20) {
    severity = 'P0';
  } else if (roundedDrop >= 50) {
    severity = 'P1';
  }

  const title = clampText(`Funnel drop (${roundedDrop}%) in ${cleanFunnel}: ${transitionLabel}`, MAX_TITLE_CHARS);
  const summary = scrubPostHogExcerpt(
    [
      `Funnel "${cleanFunnel}" dropped ${roundedDrop}% at step "${transitionLabel}".`,
      `Route: ${routePath}`,
      ...(entered !== undefined ? [`Entered: ${entered}`] : []),
      ...(dropOffCount !== undefined ? [`Dropped: ${dropOffCount}`] : []),
    ].join('\n'),
    POSTHOG_MAX_EXCERPT_CHARS,
  );

  const sigKey = `${insightId ?? cleanFunnel}:${transitionLabel}`;
  const fingerprint = computeSignalFingerprint('FUNNEL_DROP', routePath, sigKey);
  const idempotencyKey = `ph:funnel:${fingerprint.slice(0, 32)}`;
  const occurredAt = extractOccurredAt(row, props);

  return {
    kind: 'FUNNEL_DROP',
    fingerprint,
    idempotencyKey,
    title,
    summary,
    routePath,
    severity,
    ...(occurredAt ? { occurredAt } : {}),
    ...(dropOffCount !== undefined ? { eventCount: dropOffCount } : {}),
    dropRatePercent: roundedDrop,
    metadata: {
      funnelName: cleanFunnel,
      stepName: cleanStep,
      ...(insightId ? { insightId: scrubPostHogExcerpt(insightId, 64) } : {}),
      ...(entered !== undefined ? { enteredCount: entered } : {}),
    },
  };
}

function normalizeCandidateItem(item: unknown): NormalizedPostHogSignal | null {
  if (!isRecord(item)) return null;
  const unwrapped = isRecord(item.data) && !item.event && !item.id && !item.name ? item.data : item;
  if (!isRecord(unwrapped)) return null;

  const eventName = asNonEmptyString(unwrapped.event) ?? asNonEmptyString(unwrapped.kind) ?? '';
  if (eventName === '$exception' || eventName === 'ERROR_TRACKING' || isRecord(unwrapped.issue) || isRecord(unwrapped.aggregations)) {
    return normalizePostHogErrorIssue(unwrapped);
  }
  if (/rage|dead/i.test(eventName) || unwrapped.rage_clicks !== undefined || unwrapped.dead_clicks !== undefined) {
    return normalizePostHogReplayFriction(unwrapped);
  }
  if (
    eventName === 'FUNNEL_DROP' ||
    unwrapped.drop_rate !== undefined ||
    unwrapped.dropRate !== undefined ||
    unwrapped.conversion_rate !== undefined ||
    unwrapped.conversionRate !== undefined ||
    unwrapped.funnel_name !== undefined ||
    unwrapped.funnelName !== undefined
  ) {
    return normalizePostHogFunnelDrop(unwrapped);
  }

  return (
    normalizePostHogErrorIssue(unwrapped) ??
    normalizePostHogReplayFriction(unwrapped) ??
    normalizePostHogFunnelDrop(unwrapped)
  );
}

/**
 * Normalizes an arbitrary PostHog webhook payload (single event, `{ data, hook }`,
 * `{ batch: [...] }`, `{ results: [...] }`, or array) into deduplicated signals.
 */
export function normalizePostHogWebhook(payload: unknown): NormalizedPostHogSignal[] {
  if (!payload) return [];
  const items: unknown[] = [];
  if (Array.isArray(payload)) {
    items.push(...payload);
  } else if (isRecord(payload)) {
    if (Array.isArray(payload.batch)) items.push(...payload.batch);
    else if (Array.isArray(payload.events)) items.push(...payload.events);
    else if (Array.isArray(payload.results)) items.push(...payload.results);
    else if (Array.isArray(payload.issues)) items.push(...payload.issues);
    else items.push(payload);
  } else {
    return [];
  }

  const out: NormalizedPostHogSignal[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const normalized = normalizeCandidateItem(item);
    if (!normalized || seen.has(normalized.idempotencyKey)) continue;
    seen.add(normalized.idempotencyKey);
    out.push(normalized);
  }
  return out;
}

/**
 * Converts a normalized PostHog signal into a bounded, same-origin Scout goal for
 * DiscoveryRunWorkflow / RunScoutWorkflow reproduction.
 */
export function buildScoutGoalFromPostHogSignal(sig: NormalizedPostHogSignal): {
  goal: string;
  startRoute: string;
  fingerprint: string;
  severity: BugSeverity;
} {
  const startRoute = normalizePostHogRoutePath(sig.routePath);
  const actionVerb =
    sig.kind === 'ERROR_TRACKING'
      ? 'Reproduce the runtime error and capture failing console/network/UI evidence'
      : sig.kind === 'RAGE_CLICK'
        ? 'Reproduce the rage-click UI friction and verify whether the control responds'
        : sig.kind === 'DEAD_CLICK'
          ? 'Reproduce the dead-click non-responsive interaction and verify expected state transition'
          : 'Walk through the funnel step and verify the user can progress without blocking errors';

  const rawGoal = [
    `[${sig.kind} ${sig.severity}] ${sig.title}`,
    actionVerb,
    `Start route: ${startRoute}`,
    sig.summary,
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    goal: scrubPostHogExcerpt(rawGoal, MAX_GOAL_CHARS),
    startRoute,
    fingerprint: sig.fingerprint,
    severity: sig.severity,
  };
}
