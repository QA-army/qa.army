// SPDX-License-Identifier: MIT
// Property tests for qualification witness-receiver sample-app HTML staging (2fdc1c2).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const script = join(repoRoot, '.github/qualification/witness-receiver.sh');
const root = mkdtempSync(join(tmpdir(), 'qa-witness-properties-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

function makeFakeBin(dir: string, outDigestFile: string) {
  const put = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
    chmodSync(p, 0o755);
  };
  put('curl', `cat <<JSON
{"head_sha":"$HEAD_SHA","bundle_sha256":"$BUNDLE_SHA256","preview_url":"$PREVIEW_URL/","expires_at":4102444800,"services":[1,2,3,4,5,6,7,8]}
JSON`);
  put('npm', 'exit 0');
  // Capture the mounted source directory's docs/quickstart/sample-app/index.html SHA-256 without running Docker.
  put('docker', `
mount_src=""
for arg in "$@"; do
  case "$arg" in
    type=bind,src=*) mount_src="\${arg#type=bind,src=}"; mount_src="\${mount_src%%,*}" ;;
  esac
done
shasum -a 256 "$mount_src/docs/quickstart/sample-app/index.html" | awk '{print $1}' > "${outDigestFile}"
printf '{"run_id":"00000000-0000-4000-8000-000000000001","receipt_sha256":"%s","head_sha":"%s","verdict":"passed"}\n' "$BUNDLE_SHA256" "$HEAD_SHA"
`);
}

test('2fdc1c2: witness-receiver stages candidate sample-app HTML bytes verbatim and rejects symlinks, empty, or oversized files', () => {
  const headSha = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const bundleSha = 'a'.repeat(64);
  const preview = `https://pr-104-${headSha.slice(0, 12)}.oss-preview.qa.army`;

  const runWitness = (extraEnv: Record<string, string>) => {
    const caseDir = mkdtempSync(join(root, 'case-'));
    const binDir = join(caseDir, 'bin');
    const digestFile = join(caseDir, 'staged.sha256');
    execFileSync('mkdir', ['-p', binDir]);
    makeFakeBin(binDir, digestFile);
    try {
      execFileSync('bash', [script], {
        cwd: repoRoot,
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          PR_NUMBER: '104',
          HEAD_SHA: headSha,
          PREVIEW_URL: preview,
          BUNDLE_SHA256: bundleSha,
          ...extraEnv,
        },
        stdio: 'pipe',
      });
      return { ok: true as const, stagedSha: readFileSync(digestFile, 'utf8').trim() };
    } catch {
      return { ok: false as const, stagedSha: null };
    }
  };

  fc.assert(
    fc.property(fc.stringMatching(/^[A-Za-z0-9 <>/="_-]{1,200}$/), (body) => {
      const html = `<!doctype html><html><body>${body}</body></html>\n`;
      const htmlFile = join(mkdtempSync(join(root, 'html-')), 'index.html');
      writeFileSync(htmlFile, html, 'utf8');
      const expectedSha = createHash('sha256').update(html).digest('hex');

      const res = runWitness({ CANDIDATE_SAMPLE_HTML: htmlFile });
      assert.equal(res.ok, true);
      assert.equal(res.stagedSha, expectedSha, 'witness must hash the candidate HTML bytes, not HEAD');
    }),
    { numRuns: 3 },
  );

  // Symlink, empty file, and > 1 MiB file must be rejected.
  const targetFile = join(root, 'valid.html');
  writeFileSync(targetFile, '<html>ok</html>');
  const linkFile = join(root, 'valid.link.html');
  symlinkSync(targetFile, linkFile);
  assert.equal(runWitness({ CANDIDATE_SAMPLE_HTML: linkFile }).ok, false);

  const emptyFile = join(root, 'empty.html');
  writeFileSync(emptyFile, '');
  assert.equal(runWitness({ CANDIDATE_SAMPLE_HTML: emptyFile }).ok, false);

  const hugeFile = join(root, 'huge.html');
  writeFileSync(hugeFile, Buffer.alloc(1048577, 0x61));
  assert.equal(runWitness({ CANDIDATE_SAMPLE_HTML: hugeFile }).ok, false);
});
