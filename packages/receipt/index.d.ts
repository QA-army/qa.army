// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import type { Contracts } from "@qa-army/contracts";
type CandidateBinding = Pick<Contracts["Candidate"], "revision" | "artifactDigest">;
type Verification = { integrity: "verified"; producerAuthenticated: false; artifacts: number; bytes: number };
export declare function createReceipt(run: Contracts["Run"]): Contracts["Receipt"];
export declare function verifyReceiptBytes(receipt: Contracts["Receipt"], candidate: CandidateBinding, files: ReadonlyMap<string, Uint8Array>): Verification;
export declare function verifyReceiptDirectory(receipt: Contracts["Receipt"], candidate: CandidateBinding, directory: string): Promise<Verification>;
