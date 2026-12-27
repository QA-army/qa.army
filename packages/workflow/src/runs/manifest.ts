// A run's evidence manifest: every item the run kept, with the sha256 and size recorded when it
// was written. Written once the run's evidence is final (collectArtifacts), and checked straight
// away by reading every item back through the store, which refuses bytes that no longer match
// their hash. A run whose evidence isn't all there and intact says so; nothing is dropped quietly.
import { type EvidenceItem, EvidenceIntegrityError, type EvidenceStore } from './evidence.ts';

export const MANIFEST_FILE = 'manifest.json';
export const DEFAULT_CHECK_CONCURRENCY = 16;

export interface EvidenceManifest {
  version: 1;
  runId: string;
  writtenAt: string;
  items: Array<Pick<EvidenceItem, 'name' | 'mediaType' | 'sha256' | 'byteSize' | 'capturedAt'>>;
}

export interface EvidenceCheck {
  /** Every item in the manifest is stored and hashes to its recorded sha256. */
  complete: boolean;
  items: number;
  bytes: number;
  missing: string[];
  /** Items whose stored bytes no longer match their hash. */
  damaged: string[];
  checkedAt: string;
}

/** Writes manifest.json from what the store holds now (the manifest itself left out). */
export async function writeManifest(
  evidence: EvidenceStore,
  teamId: string,
  runId: string,
  now: () => Date = () => new Date(),
  listed?: readonly EvidenceItem[],
): Promise<EvidenceManifest> {
  const source = listed ?? (await evidence.list(teamId, runId));
  const items = source
    .filter((i) => i.name !== MANIFEST_FILE)
    .map(({ name, mediaType, sha256, byteSize, capturedAt }) => ({ name, mediaType, sha256, byteSize, capturedAt }));
  const manifest: EvidenceManifest = { version: 1, runId, writtenAt: now().toISOString(), items };
  await evidence.put(teamId, runId, MANIFEST_FILE, new TextEncoder().encode(JSON.stringify(manifest, null, 2)), { mediaType: 'application/json' });
  return manifest;
}

type ItemCheckOutcome =
  | { kind: 'ok'; byteSize: number }
  | { kind: 'missing'; name: string }
  | { kind: 'damaged'; name: string };

/** Reads every manifest item back: present, the recorded hash, and bytes that still match it. */
export async function checkEvidence(
  evidence: EvidenceStore,
  teamId: string,
  runId: string,
  now: () => Date = () => new Date(),
  concurrency: number = DEFAULT_CHECK_CONCURRENCY,
): Promise<EvidenceCheck> {
  const checkedAt = now().toISOString();
  const stored = await evidence.get(teamId, runId, MANIFEST_FILE).catch(() => null);
  if (!stored) return { complete: false, items: 0, bytes: 0, missing: [MANIFEST_FILE], damaged: [], checkedAt };
  const manifest = JSON.parse(new TextDecoder().decode(stored.bytes)) as EvidenceManifest;
  const total = manifest.items.length;
  const outcomes = new Array<ItemCheckOutcome>(total);
  const rawLimit = Number.isFinite(concurrency) && concurrency >= 1 ? Math.floor(concurrency) : DEFAULT_CHECK_CONCURRENCY;
  const limit = Math.min(rawLimit, total);
  let next = 0;
  let aborted = false;

  const worker = async (): Promise<void> => {
    while (!aborted) {
      const index = next++;
      if (index >= total) return;
      const item = manifest.items[index]!;
      try {
        const got = await evidence.get(teamId, runId, item.name);
        if (!got) outcomes[index] = { kind: 'missing', name: item.name };
        else if (got.sha256 !== item.sha256) outcomes[index] = { kind: 'damaged', name: item.name };
        else outcomes[index] = { kind: 'ok', byteSize: got.byteSize };
      } catch (err) {
        if (err instanceof EvidenceIntegrityError) {
          outcomes[index] = { kind: 'damaged', name: item.name };
        } else {
          aborted = true;
          throw err;
        }
      }
    }
  };

  if (total > 0) {
    await Promise.all(Array.from({ length: limit }, () => worker()));
  }

  const missing: string[] = [];
  const damaged: string[] = [];
  let bytes = 0;
  for (const outcome of outcomes) {
    if (outcome.kind === 'missing') missing.push(outcome.name);
    else if (outcome.kind === 'damaged') damaged.push(outcome.name);
    else bytes += outcome.byteSize;
  }
  return { complete: missing.length === 0 && damaged.length === 0, items: total, bytes, missing, damaged, checkedAt };
}
