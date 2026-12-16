// SPDX-License-Identifier: MIT
export function sha256Hex(input: string | Uint8Array): string;
export function assertCacheSecretFree(text: string, label?: string): void;
export function packE2eCacheDir(
  cacheDir: string,
  metadata?: {
    readonly testId?: string | null;
    readonly testVersion?: number | null;
    readonly skipSecretFiles?: boolean;
  },
): Promise<{
  readonly bundle: string;
  readonly sha256: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly skippedSecretFiles: number;
}>;
export function unpackE2eCacheBundle(
  bundleJson: string,
  expectedSha256: string | null | undefined,
  targetCacheDir: string,
): Promise<{
  readonly restored: number;
  readonly sha256: string;
}>;
