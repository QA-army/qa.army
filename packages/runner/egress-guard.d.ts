// SPDX-License-Identifier: MIT
export interface EgressGuard {
  /** The proxy address to launch a browser with. */
  readonly url: string;
  close(): Promise<void>;
}

export function startEgressGuard(options: {
  readonly allowAddress: (address: string) => boolean;
  readonly resolve?: (host: string) => Promise<readonly string[]>;
  readonly onRefused?: (host: string, addresses: readonly string[]) => void;
}): Promise<EgressGuard>;
