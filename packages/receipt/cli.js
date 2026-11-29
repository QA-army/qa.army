#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { verifyReceiptDirectory } from "./index.js";

try {
  const { values } = parseArgs({ options: Object.fromEntries(["receipt","evidence","revision","artifact-digest","receipt-sha256"].map(name => [name, { type: "string" }])) });
  if (!values.receipt || !values.evidence || !values.revision || !values["artifact-digest"]) {
    throw new Error("Usage: qa-army-verify-receipt --receipt FILE --evidence DIRECTORY --revision COMMIT --artifact-digest SHA256 [--receipt-sha256 TRUSTED_SHA256]");
  }
  const bytes = await readFile(values.receipt);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (values["receipt-sha256"] && values["receipt-sha256"] !== digest) throw new Error("Receipt digest mismatch");
  const result = await verifyReceiptDirectory(JSON.parse(bytes), { revision: values.revision, artifactDigest: values["artifact-digest"] }, values.evidence);
  console.log(JSON.stringify({ ...result, receiptSha256: digest }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
