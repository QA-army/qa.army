# Offline Run receipt verification

Install the workspace and run `qa-army-verify-receipt --receipt receipt.json --evidence evidence --revision COMMIT --artifact-digest SHA256`. Obtain the expected revision and immutable artifact digest from the candidate release record. The evidence directory contains precisely the regular files in the manifest. The command returns exit code 1 on mismatch.

When a trusted channel records the receipt's own digest, pass `--receipt-sha256 TRUSTED_SHA256` to bind the complete receipt bytes. Offline verification checks integrity, candidate binding, step order and scoped evidence. Authentication of a producer requires a separate trusted signature or attestation. The JSON output reports that boundary.

The worker can use `createReceipt(run)` after finalization and `verifyReceiptBytes(receipt, candidate, evidenceMap)` before persistence. Run the offline CLI journey with `npm run verify:receipt --workspace @qa-army/receipt`.
