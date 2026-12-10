// SPDX-License-Identifier: MIT
export type OdrSpendPolicy = { readonly mode: 'free-only' } | { readonly mode: 'budget'; readonly max_usd: number };

export interface OdrCloudPoolEntry {
  readonly id?: string;
  readonly providerId: 'hyperbrowser' | 'kernel' | 'browserbase' | 'steel';
  readonly credentials: { readonly apiKey: string; readonly projectId?: string };
  readonly maxConcurrent?: number;
  readonly priority?: number;
  readonly plan?: string;
  readonly maxUsdMonth?: number;
  readonly spend?: OdrSpendPolicy;
  readonly fetch?: typeof fetch;
  readonly baseUrl?: string;
}

export interface OdrBrowserLease {
  readonly id: string;
  readonly cdpEndpoint: string;
}

export interface OdrReceipt {
  readonly schema: 'odr.receipt/v1';
  readonly id: string;
  readonly route?: { readonly provider: string; readonly usd_reserved: number; readonly plan?: string };
  readonly closure: { readonly status: 'verified' | 'unverified' | 'not_started'; readonly method: string; readonly detail?: string };
}

export interface OdrPoolStats {
  readonly totalActive: number;
  readonly maxTotalConcurrent: number;
  readonly pools: readonly {
    readonly id: string;
    readonly priority: number;
    readonly active: number;
    readonly maxConcurrent: number;
    readonly consecutiveFailures: number;
    readonly circuitOpenUntil: number | null;
  }[];
}

export interface OdrCloudBrowserPool {
  readonly name: string;
  acquireSlot(
    runId: string,
    opts?: { readonly targetName?: string; readonly attemptId?: string; readonly signal?: AbortSignal; readonly log?: (line: string) => void },
  ): Promise<{
    readonly lease: OdrBrowserLease;
    readonly targetName: string;
    readonly provider: string;
    readonly poolId: string;
    readonly liveViewUrl?: string;
  }>;
  releaseSlot(
    runId: string,
    opts?: { readonly signal?: AbortSignal; readonly log?: (line: string) => void },
  ): Promise<{ readonly lease: OdrBrowserLease; readonly receipt: OdrReceipt | null } | null>;
  sweepRun(
    runId: string,
    opts?: { readonly targetName?: string; readonly signal?: AbortSignal; readonly log?: (line: string) => void },
  ): Promise<{ readonly lease: OdrBrowserLease; readonly receipt: OdrReceipt | null } | null>;
  stats(): OdrPoolStats;
}

export function createOdrCloudBrowserPool(options: {
  readonly providerPools: readonly OdrCloudPoolEntry[];
  readonly scratchPath: string;
  readonly tenant?: string;
  readonly minutes?: number;
  readonly spend?: OdrSpendPolicy;
  readonly maxTotalConcurrent?: number;
  readonly circuitBreaker?: { readonly failureThreshold?: number; readonly cooldownMs?: number };
  readonly signal?: AbortSignal;
  readonly onLiveView?: (info: { readonly id: string; readonly url: string; readonly poolId?: string; readonly provider?: string }) => void;
  readonly onReceipt?: (receipt: OdrReceipt) => void;
  readonly onLeaseClosed?: (receipt: OdrReceipt) => void;
  readonly capture?: (cdpEndpoint: string) => Promise<Buffer>;
}): Promise<OdrCloudBrowserPool>;

export function createOdrCloudBrowserProvider(options: {
  readonly providerPools: readonly OdrCloudPoolEntry[];
  readonly scratchPath: string;
  readonly tenant?: string;
  readonly runId: string;
  readonly attemptId?: string;
  readonly minutes?: number;
  readonly spend?: OdrSpendPolicy;
  readonly signal?: AbortSignal;
  readonly onLiveView?: (info: { readonly id: string; readonly url: string; readonly poolId?: string; readonly provider?: string }) => void;
  readonly onReceipt?: (receipt: OdrReceipt) => void;
  readonly onLeaseClosed?: (receipt: OdrReceipt) => void;
  readonly capture?: (cdpEndpoint: string) => Promise<Buffer>;
}): Promise<{
  readonly provider: unknown;
  finish(): Promise<void>;
  stats(): OdrPoolStats;
}>;
