# Offline Run receipt verification

Install the workspace with `npm ci` at the repository root. The commands below are available in `./node_modules/.bin/` and run locally. Choose the command that matches the receipt format.

## Self-hosted Run

Install the workspace and run `qa-army-verify-receipt --receipt receipt.json --evidence evidence --revision COMMIT --artifact-digest SHA256`. Obtain the expected revision and immutable artifact digest from the candidate release record. The evidence directory contains precisely the regular files in the manifest. The command returns exit code 1 on mismatch.

When a trusted channel records the receipt's own digest, pass `--receipt-sha256 TRUSTED_SHA256` to bind the complete receipt bytes. Offline verification checks integrity, candidate binding, step order and scoped evidence. Authentication of a producer requires a separate trusted signature or attestation. The JSON output reports that boundary.

The worker can use `createReceipt(run)` after finalization and `verifyReceiptBytes(receipt, candidate, evidenceMap)` before persistence. Run the offline CLI journey with `npm run verify:receipt --workspace @qa-army/receipt`.

## Signed hosted Run

For a hosted export, save the signed envelope as `receipt.json`, the issuer's public key as `issuer.json`, and the downloaded evidence files in `evidence/` using their original evidence IDs as filenames. Obtain the expected issuer fingerprint independently from a trusted QA.army issuer record. Take the expected Workspace, Project, Run, attempt and target origin from your own admission record.

```sh
./node_modules/.bin/qa-army-verify-hosted-receipt \
  --receipt receipt.json --key issuer.json --key-id "$TRUSTED_KEY_ID" \
  --workspace "$WORKSPACE_ID" --project "$PROJECT_ID" \
  --run "$RUN_ID" --attempt "$ATTEMPT_ID" --origin "$TARGET_ORIGIN" \
  --evidence ./evidence
```

For a Web archive, append both `--revision "$EXPECTED_COMMIT"` and `--artifact-digest "$EXPECTED_ARCHIVE_SHA256"` from the build record. The verifier authenticates the signed DSSE payload using the pinned P-256 issuer key, compares the Run scope and hashes each evidence file. It exits 1 when verification fails. On success it prints JSON with `producerAuthenticated`, `integrity`, `candidateVerified` and the signed `verdict`. A receipt for a caught bug can verify successfully with `"verdict":"failed"`. A release gate must inspect the verdict and require candidate verification for its Web artifact.
