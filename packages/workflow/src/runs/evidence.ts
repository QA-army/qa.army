// What a run leaves behind besides its verdict: the parsed steps, its screenshots and its
// redacted device log, kept per team and run so the run page can show them.
//
// - Every name is checked against one pattern, and LocalEvidenceStore also checks that the
//   resolved path stays inside its directory, so a name can never reach another file.
// - Nothing here decides what is safe to keep. Callers redact first: redactLogLine for log
//   text, and the e2e engines keep only what e2e's report already redacted (secrets are masked).
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

/** A file name: lowercase letters, digits, '.' and '-', starting with a letter or digit. */
export const EVIDENCE_NAME = /^[a-z0-9][a-z0-9.-]{0,80}$/;
/** Team and run ids are UUIDs; anything shaped like a path segment beyond that is refused. */
export const OWNER_ID = /^[A-Za-z0-9-]{1,64}$/;

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  json: 'application/json',
  mp4: 'video/mp4',
  txt: 'text/plain; charset=utf-8',
};

export interface EvidenceMeta {
  /** Defaults from the extension: .png, .json, .mp4, .txt, else application/octet-stream. */
  mediaType?: string;
  /** ISO time the evidence was captured; defaults to when it was stored. */
  capturedAt?: string;
}

export interface EvidenceItem {
  name: string;
  mediaType: string;
  sha256: string;
  byteSize: number;
  capturedAt: string;
}

export interface StoredEvidence extends EvidenceItem {
  bytes: Uint8Array;
}

export interface LiveFramePayload {
  readonly attempt: number;
  readonly sequence: number;
  readonly offsetMs: number;
  readonly width: number;
  readonly height: number;
  readonly mediaType: 'image/png';
  readonly sha256: string;
  readonly bytes: Uint8Array;
  readonly capturedAt: string;
}

export interface LiveCapabilityPayload {
  readonly attempt: number;
  readonly provider: 'hyperbrowser' | 'kernel' | 'browserbase' | 'steel';
  readonly sessionId: string;
  readonly url: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly expiresAt: string;
}

/** One redacted `browser-debugger-record.v1`, as stored in console.ndjson and network.ndjson. */
export type LiveActivityRecord = Readonly<Record<string, unknown>>;

export interface LiveActivityPayload {
  /** Counts up for every snapshot of the Run. */
  readonly revision: number;
  readonly console: readonly LiveActivityRecord[];
  readonly network: readonly LiveActivityRecord[];
}

export interface EvidenceStore {
  /** Stores (or replaces) one file. Throws on a name outside EVIDENCE_NAME. */
  put(teamId: string, runId: string, name: string, bytes: Uint8Array, meta?: EvidenceMeta): Promise<EvidenceItem>;
  /**
   * The file, or null when there is none or the name is not one this store could hold. Throws
   * EvidenceIntegrityError when its bytes don't match the sha256 recorded at put.
   */
  get(teamId: string, runId: string, name: string): Promise<StoredEvidence | null>;
  /** Everything stored for the run, by name, with the sha256 recorded when each was written. */
  list(teamId: string, runId: string): Promise<EvidenceItem[]>;
  /** Publishes an ephemeral live-view frame sidecar outside the finalized evidence manifest. */
  putLiveFrame?(teamId: string, runId: string, frame: LiveFramePayload): Promise<void | boolean>;
  /** Reads the latest ephemeral live-view frame sidecar, or null when none exists. */
  getLiveFrame?(teamId: string, runId: string): Promise<LiveFramePayload | null>;
  /** Publishes an ephemeral provider live-view capability sidecar outside the finalized evidence manifest. */
  putLiveCapability?(teamId: string, runId: string, capability: LiveCapabilityPayload): Promise<void>;
  /** Replaces the newest console and network records of a running Run. False when nobody could see them. */
  putLiveActivity?(teamId: string, runId: string, activity: LiveActivityPayload): Promise<boolean>;
  /** Clears ephemeral live-view sidecars when an attempt finishes. */
  clearLiveView?(teamId: string, runId: string): Promise<void>;
}

/**
 * A stored file whose bytes no longer hash to the sha256 recorded when it was written: tampered
 * with or damaged. It is never served; the run's evidence is then incomplete.
 */
export class EvidenceIntegrityError extends Error {
  readonly evidenceName: string;
  constructor(name: string, recorded: string, actual: string) {
    super(`Evidence ${name} failed its integrity check: recorded sha256 ${recorded.slice(0, 12)}…, stored bytes hash to ${actual.slice(0, 12)}…`);
    this.name = 'EvidenceIntegrityError';
    this.evidenceName = name;
  }
}

/** Throws EvidenceIntegrityError when a recorded hash exists and the bytes don't match it. */
export function checkIntegrity(name: string, recorded: string | undefined | null, actual: string): void {
  if (recorded && recorded !== actual) throw new EvidenceIntegrityError(name, recorded, actual);
}

export function isEvidenceName(name: unknown): name is string {
  return typeof name === 'string' && EVIDENCE_NAME.test(name) && !name.includes('..');
}

export function checkName(name: string): void {
  if (!isEvidenceName(name)) throw new Error(`Evidence names must match ${EVIDENCE_NAME} with no '..' (got ${JSON.stringify(name)})`);
}

export function checkOwner(teamId: string, runId: string): void {
  if (!OWNER_ID.test(teamId) || !OWNER_ID.test(runId)) throw new Error('Evidence belongs to a team id and run id, both UUID-shaped');
}

export function mediaTypeOf(name: string): string {
  return MEDIA_TYPES[name.slice(name.lastIndexOf('.') + 1)] ?? 'application/octet-stream';
}

export function describe(name: string, bytes: Uint8Array, meta: EvidenceMeta | undefined, now: () => Date): EvidenceItem {
  return {
    name,
    mediaType: meta?.mediaType ?? mediaTypeOf(name),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    byteSize: bytes.byteLength,
    capturedAt: meta?.capturedAt ?? now().toISOString(),
  };
}

export const byName = (a: EvidenceItem, b: EvidenceItem) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** For tests and the default app: evidence lives as long as the process. Copies in and out. */
export class MemoryEvidenceStore implements EvidenceStore {
  readonly #runs = new Map<string, Map<string, StoredEvidence>>();
  readonly #liveFrames = new Map<string, LiveFramePayload>();
  readonly #liveCapabilities = new Map<string, LiveCapabilityPayload>();
  readonly #now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.#now = now;
  }

  async put(teamId: string, runId: string, name: string, bytes: Uint8Array, meta?: EvidenceMeta): Promise<EvidenceItem> {
    checkOwner(teamId, runId);
    checkName(name);
    const key = `${teamId}/${runId}`;
    const files = this.#runs.get(key) ?? new Map<string, StoredEvidence>();
    const item = describe(name, bytes, meta, this.#now);
    files.set(name, { ...item, bytes: Uint8Array.from(bytes) });
    this.#runs.set(key, files);
    return item;
  }

  async get(teamId: string, runId: string, name: string): Promise<StoredEvidence | null> {
    if (!isEvidenceName(name) || !OWNER_ID.test(teamId) || !OWNER_ID.test(runId)) return null;
    const found = this.#runs.get(`${teamId}/${runId}`)?.get(name);
    return found ? { ...found, bytes: Uint8Array.from(found.bytes) } : null;
  }

  async list(teamId: string, runId: string): Promise<EvidenceItem[]> {
    const files = this.#runs.get(`${teamId}/${runId}`);
    return [...(files?.values() ?? [])].map(({ bytes: _bytes, ...item }) => item).sort(byName);
  }

  async putLiveFrame(teamId: string, runId: string, frame: LiveFramePayload): Promise<void> {
    checkOwner(teamId, runId);
    this.#liveFrames.set(`${teamId}/${runId}`, { ...frame, bytes: Uint8Array.from(frame.bytes) });
  }

  async getLiveFrame(teamId: string, runId: string): Promise<LiveFramePayload | null> {
    if (!OWNER_ID.test(teamId) || !OWNER_ID.test(runId)) return null;
    const found = this.#liveFrames.get(`${teamId}/${runId}`);
    return found ? { ...found, bytes: Uint8Array.from(found.bytes) } : null;
  }

  async putLiveCapability(teamId: string, runId: string, capability: LiveCapabilityPayload): Promise<void> {
    checkOwner(teamId, runId);
    this.#liveCapabilities.set(`${teamId}/${runId}`, { ...capability });
  }

  async getLiveCapability(teamId: string, runId: string): Promise<LiveCapabilityPayload | null> {
    if (!OWNER_ID.test(teamId) || !OWNER_ID.test(runId)) return null;
    const found = this.#liveCapabilities.get(`${teamId}/${runId}`);
    return found ? { ...found } : null;
  }

  async clearLiveView(teamId: string, runId: string): Promise<void> {
    if (!OWNER_ID.test(teamId) || !OWNER_ID.test(runId)) return;
    const key = `${teamId}/${runId}`;
    this.#liveFrames.delete(key);
    this.#liveCapabilities.delete(key);
  }
}

/**
 * Files under <dir>/<teamId>/<runId>/<name>, each with its description in
 * <dir>/<teamId>/<runId>/.meta/<name>.json. '.meta' can never be an evidence name (names start
 * with a letter or digit), so the two never collide. Writes go to a temporary file first and are
 * renamed into place, so a reader never sees half a file.
 */
export class LocalEvidenceStore implements EvidenceStore {
  readonly #root: string;
  readonly #now: () => Date;

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.#root = resolve(dir);
    this.#now = now;
  }

  /** The run's directory, or null when the ids would not stay inside the root. */
  #runDir(teamId: string, runId: string): string | null {
    if (!OWNER_ID.test(teamId) || !OWNER_ID.test(runId)) return null;
    const dir = resolve(this.#root, teamId, runId);
    return dir.startsWith(this.#root + sep) ? dir : null;
  }

  #file(runDir: string, name: string): string | null {
    if (!isEvidenceName(name)) return null;
    const file = resolve(runDir, name);
    return file.startsWith(runDir + sep) ? file : null;
  }

  async put(teamId: string, runId: string, name: string, bytes: Uint8Array, meta?: EvidenceMeta): Promise<EvidenceItem> {
    checkOwner(teamId, runId);
    checkName(name);
    const runDir = this.#runDir(teamId, runId);
    const file = runDir && this.#file(runDir, name);
    if (!runDir || !file) throw new Error(`Evidence ${name} would be stored outside ${this.#root}`);
    const item = describe(name, bytes, meta, this.#now);
    await mkdir(join(runDir, '.meta'), { recursive: true });
    await writeAtomically(file, bytes);
    await writeAtomically(join(runDir, '.meta', `${name}.json`), Buffer.from(JSON.stringify(item)));
    return item;
  }

  async get(teamId: string, runId: string, name: string): Promise<StoredEvidence | null> {
    const runDir = this.#runDir(teamId, runId);
    const file = runDir && this.#file(runDir, name);
    if (!runDir || !file) return null;
    let bytes: Buffer;
    try {
      bytes = await readFile(file);
    } catch {
      return null;
    }
    const meta = await this.#meta(runDir, name);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    checkIntegrity(name, meta?.sha256, sha256);
    return {
      name,
      mediaType: meta?.mediaType ?? mediaTypeOf(name),
      sha256,
      byteSize: bytes.byteLength,
      capturedAt: meta?.capturedAt ?? (await stat(file)).mtime.toISOString(),
      bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    };
  }

  async list(teamId: string, runId: string): Promise<EvidenceItem[]> {
    const runDir = this.#runDir(teamId, runId);
    if (!runDir) return [];
    let entries: string[];
    try {
      entries = (await readdir(runDir, { withFileTypes: true })).filter((e) => e.isFile() && isEvidenceName(e.name)).map((e) => e.name);
    } catch {
      return [];
    }
    const items: EvidenceItem[] = [];
    for (const name of entries) {
      const meta = await this.#meta(runDir, name);
      if (meta) {
        items.push(meta);
        continue;
      }
      const found = await this.get(teamId, runId, name); // written by hand, or before its description
      if (found) items.push({ name, mediaType: found.mediaType, sha256: found.sha256, byteSize: found.byteSize, capturedAt: found.capturedAt });
    }
    return items.sort(byName);
  }

  async putLiveFrame(teamId: string, runId: string, frame: LiveFramePayload): Promise<void> {
    checkOwner(teamId, runId);
    const runDir = this.#runDir(teamId, runId);
    if (!runDir) throw new Error(`Live frame would be stored outside ${this.#root}`);
    const liveDir = join(runDir, '.live');
    await mkdir(liveDir, { recursive: true });
    const { bytes: _bytes, ...meta } = frame;
    await writeAtomically(join(liveDir, 'frame.png'), frame.bytes);
    await writeAtomically(join(liveDir, 'frame.json'), Buffer.from(JSON.stringify(meta)));
  }

  async getLiveFrame(teamId: string, runId: string): Promise<LiveFramePayload | null> {
    const runDir = this.#runDir(teamId, runId);
    if (!runDir) return null;
    const liveDir = join(runDir, '.live');
    try {
      const [metaRaw, bytes] = await Promise.all([
        readFile(join(liveDir, 'frame.json'), 'utf8'),
        readFile(join(liveDir, 'frame.png')),
      ]);
      const meta = JSON.parse(metaRaw) as Omit<LiveFramePayload, 'bytes'>;
      if (meta.mediaType !== 'image/png' || typeof meta.sha256 !== 'string') return null;
      const actualSha = createHash('sha256').update(bytes).digest('hex');
      if (actualSha !== meta.sha256) return null;
      return {
        ...meta,
        bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      };
    } catch {
      return null;
    }
  }

  async putLiveCapability(teamId: string, runId: string, capability: LiveCapabilityPayload): Promise<void> {
    checkOwner(teamId, runId);
    const runDir = this.#runDir(teamId, runId);
    if (!runDir) throw new Error(`Live capability would be stored outside ${this.#root}`);
    const liveDir = join(runDir, '.live');
    await mkdir(liveDir, { recursive: true });
    await writeAtomically(join(liveDir, 'capability.json'), Buffer.from(JSON.stringify(capability)));
  }

  async clearLiveView(teamId: string, runId: string): Promise<void> {
    const runDir = this.#runDir(teamId, runId);
    if (!runDir) return;
    await rm(join(runDir, '.live'), { recursive: true, force: true }).catch(() => {});
  }

  /** The stored description, if it is there and well formed. The hash is recomputed on get anyway. */
  async #meta(runDir: string, name: string): Promise<EvidenceItem | null> {
    try {
      const value = JSON.parse(await readFile(join(runDir, '.meta', `${name}.json`), 'utf8')) as Partial<EvidenceItem>;
      const ok =
        value.name === name &&
        typeof value.mediaType === 'string' &&
        typeof value.sha256 === 'string' &&
        Number.isSafeInteger(value.byteSize) &&
        typeof value.capturedAt === 'string';
      return ok ? (value as EvidenceItem) : null;
    } catch {
      return null;
    }
  }
}

async function writeAtomically(file: string, bytes: Uint8Array): Promise<void> {
  const temporary = `${file}.${randomUUID()}.partial`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

// ---- Log redaction ----

const REDACTED = '[redacted]';

/**
 * Header names whose values are credentials, as they appear in OkHttp-style logs
 * ("authorization: Bearer …") and in JSON ("\"cookie\":\"…\"").
 */
const SECRET_HEADER =
  /(["']?)\b(authorization|proxy-authorization|x-api-key|api-key|x-auth-token|x-access-token|x-amz-security-token|cookie|set-cookie)\1(\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]*)/gi;
/** Bearer and Basic credentials wherever they appear, header or not. */
const AUTH_SCHEME = /\b(Bearer|Basic)(\s+)[A-Za-z0-9\-._~+/]+=*/gi;
/** password=…, "token":"…", client_secret: … and the like. The name may carry a prefix (accessToken, x-api-key). */
const SECRET_ASSIGNMENT =
  /(["']?)\b([A-Za-z0-9_-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|credential|session[_-]?id))\1(\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;"'}\]]+)/gi;
/**
 * passcode=…, "otp":"…", pin: …, verificationCode=… and one-time codes. Whole words only, unlike
 * SECRET_ASSIGNMENT's names: "pin" sits inside ordinary words (shipping, spinner), so no prefix or suffix.
 */
const CODE_ASSIGNMENT =
  /(["']?)\b(passcode|otp|pin|verification[_-]?code|one[_-]?time[_-]?(?:pass)?code)\b\1(\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;"'}\]]+)/gi;
/** A JWT: base64url header starting {" (eyJ), payload and optional signature. */
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g;
/** Values an assignment can hold that are never a secret: Maestro's view dumps say "password: false". */
const NOT_A_SECRET = /^["']?(true|false|null|undefined|none|nil)["']?$/i;
/** A lowercase, letters-only, multi-word identifier (a feature flag name): not a secret, even next to "key". */
const IDENTIFIER = /^[a-z]+(?:[-_][a-z]+){2,}$/;
/** A long hex or base64 value right after a key, token or secret word, whatever the separator. */
const KEYED_BLOB =
  /\b(key|token|secret|signature|sig|auth|session|credential|nonce|hmac)s?\b([^A-Za-z0-9\r\n]{1,5})([A-Za-z0-9+/_-]{32,}={0,2})/gi;

/**
 * One log line with credentials replaced by [redacted]: authorization, cookie and API-key header
 * values, Bearer and Basic credentials, password/token/secret and passcode/OTP/PIN/verification-code
 * assignments, JWTs, and long hex or base64 values next to a key, token or secret word. Conservative on purpose: a line that only
 * looks like it might hold a secret loses that value, and nothing else on the line changes.
 */
export function redactLogLine(text: string): string {
  return text
    .replace(SECRET_HEADER, (_m, quote: string, name: string, separator: string, value: string) => `${quote}${name}${quote}${separator}${hidden(value)}`)
    .replace(AUTH_SCHEME, (_m, scheme: string, space: string) => `${scheme}${space}${REDACTED}`)
    .replace(SECRET_ASSIGNMENT, assignment)
    .replace(CODE_ASSIGNMENT, assignment)
    .replace(JWT, REDACTED)
    .replace(KEYED_BLOB, (match, word: string, separator: string, value: string) => (IDENTIFIER.test(value) ? match : `${word}${separator}${REDACTED}`));
}

/** A name = value match with its value hidden, unless it is already hidden or never a secret. */
function assignment(match: string, quote: string, name: string, separator: string, value: string): string {
  // A header value redacted above can match again here (x-api-key: [redacted]); leave it.
  return value.replace(/^["']/, '').startsWith('[redacted') || NOT_A_SECRET.test(value) ? match : `${quote}${name}${quote}${separator}${hidden(value)}`;
}

/** The redacted form of a value, keeping its quotes so JSON stays JSON. */
function hidden(value: string): string {
  if (value.startsWith('"')) return `"${REDACTED}"`;
  if (value.startsWith("'")) return `'${REDACTED}'`;
  return REDACTED;
}
