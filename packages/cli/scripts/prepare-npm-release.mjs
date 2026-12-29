// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repository = "QA-army/cli";
const requiredJobs = ["validate (ubuntu-24.04)", "validate (macos-14)", "validate (windows-2022)"];

function requireMatch(condition, message) {
  if (!condition) throw new Error(message);
}

function github(endpoint) {
  return JSON.parse(execFileSync("gh", ["api", "/repos/" + repository + endpoint], {
    encoding: "utf8", maxBuffer: 2 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"],
  }));
}

export async function prepareRelease({ tag, registration, destination, readGithub = github, request = fetch }) {
  const match = /^v(\d+\.\d+\.\d+)$/.exec(tag);
  requireMatch(match, "Choose a published stable version tag.");
  const version = match[1];
  requireMatch(registration?.repository === repository && registration.tag === tag &&
    Number.isSafeInteger(registration.pr) && registration.pr > 0 &&
    /^[a-f0-9]{40}$/.test(registration.head) && /^[a-f0-9]{64}$/.test(registration.archiveSha256),
    "The release environment must contain the reviewed package registration.");

  const release = readGithub("/releases/tags/" + tag);
  const pull = readGithub("/pulls/" + registration.pr);
  const tagged = readGithub("/commits/" + tag);
  requireMatch(release.tag_name === tag && !release.draft && !release.prerelease && release.published_at,
    "The stable GitHub release must already be published.");
  requireMatch(pull.merged && pull.base.repo.full_name === repository && pull.base.ref === "main" &&
    pull.head.sha === registration.head && pull.merge_commit_sha === tagged.sha,
    "Tag the merged, registered PR before publishing.");

  const runs = readGithub(`/actions/workflows/validate.yml/runs?head_sha=${registration.head}&event=push&per_page=1`);
  const validation = runs.workflow_runs?.[0];
  requireMatch(Number.isSafeInteger(validation?.id) && validation.id > 0 &&
    validation.path === ".github/workflows/validate.yml" && validation.event === "push" &&
    validation.repository?.full_name === repository && validation.head_repository?.full_name === repository &&
    validation.head_sha === registration.head && validation.status === "completed" && validation.conclusion === "success",
    "The latest Validate push run must have passed on the registered PR head.");

  const validationJobs = readGithub(`/actions/runs/${validation.id}/jobs?filter=latest&per_page=100`);
  requireMatch(validationJobs.jobs?.length === validationJobs.total_count && requiredJobs.every((name) => {
    const matching = validationJobs.jobs.filter((job) => job.name === name);
    return matching.length === 1 && matching[0].head_sha === registration.head &&
      matching[0].status === "completed" && matching[0].conclusion === "success";
  }), "All required CLI Validate jobs must pass on the registered PR head.");

  const filename = "qa-army-cli-" + version + ".tgz";
  const url = `https://github.com/${repository}/releases/download/${tag}/${filename}`;
  const assets = release.assets.filter((asset) => asset.name === filename);
  requireMatch(assets.length === 1 && assets[0].state === "uploaded" &&
    assets[0].browser_download_url === url && assets[0].size > 0 && assets[0].size <= 8 * 1024 * 1024 &&
    assets[0].digest === "sha256:" + registration.archiveSha256,
    "The published artifact must match the registered candidate digest.");
  const response = await request(url, {signal: AbortSignal.timeout(30000)});
  requireMatch(response.ok && response.body, "GitHub release artifact unavailable.");
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    requireMatch(total <= assets[0].size, "Unexpected release artifact length.");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  requireMatch(total === assets[0].size && createHash("sha256").update(bytes).digest("hex") === registration.archiveSha256,
    "Downloaded release bytes differ from the reviewed artifact.");
  const archive = path.join(destination, filename);
  await writeFile(archive, bytes, {flag:"wx", mode:0o600});
  const manifest = JSON.parse(execFileSync("tar", ["-xzOf", archive, "package/package.json"], {
    encoding:"utf8",timeout:5000,maxBuffer:512 * 1024,stdio:["ignore","pipe","ignore"],
  }));
  requireMatch(manifest.name === "@qa-army/cli" && manifest.version === version &&
    ["qa-army","qa","venkat"].every((bin) => manifest.bin?.[bin] === "dist/src/index.js"),
    "The package identity or its released command aliases differ.");

  const registry = await request(`https://registry.npmjs.org/${encodeURIComponent("@qa-army/cli")}/${version}`, {signal:AbortSignal.timeout(15000)});
  if (registry.status === 404) return {archive, publish:true};
  requireMatch(registry.ok, "Cannot verify current npm version.");
  const existing = await registry.json();
  requireMatch(existing.name === "@qa-army/cli" && existing.version === version &&
    existing.dist?.integrity === "sha512-" + createHash("sha512").update(bytes).digest("base64"),
    "The version on npm has a different identity or digest.");
  return {archive, publish:false};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { archive, publish } = await prepareRelease({
    tag:process.env.RELEASE_TAG, registration:JSON.parse(process.env.QA_ARMY_NPM_REGISTRATION || "null"),
    destination:process.env.RUNNER_TEMP,
  });
  await writeFile(process.env.GITHUB_OUTPUT, `archive=${archive}\npublish=${publish}\n`, {flag:"a"});
}
