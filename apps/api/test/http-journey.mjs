// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { gunzipSync } from "node:zlib";
import { PGlite } from "@electric-sql/pglite";
import { createApiServer } from "../http.mjs";
import { openStore } from "../store.mjs";

const fixture = async (name) => JSON.parse(await readFile(new URL(import.meta.resolve("@qa-army/contracts/examples/" + name + ".json")), "utf8"));

test("HTTP journey binds one admission to its scoped evidence, context and cancellation history", async (t) => {
  const connectionString = process.env.QA_ARMY_E2E_DATABASE_URL;
  const store = await openStore(connectionString ? { connectionString } : { pglite: new PGlite() });
  const workspaceId = "workshop-" + randomUUID();
  const servers = [];
  t.after(async () => {
    for (const server of servers) {
      await new Promise((resolve) => server.close(resolve));
    }
    await store.close();
  });
  async function serve(scope, env = {}) {
    const server = createApiServer({ store, workspaceId: scope, env });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    async function request(method, path, expectedStatus, data, headers = {}) {
      const res = await fetch(base + path, {
        method, headers: { "content-type": "application/json", ...headers },
        body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(5000),
      });
      const result = await res.json();
      assert.equal(res.status, expectedStatus, JSON.stringify(result));
      return result;
    }
    request.raw = (path, headers = {}) => fetch(base + path, { headers, signal: AbortSignal.timeout(5000) });
    request.wire = (method, path, headers = {}) => new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port: server.address().port, method, path, headers, agent: false }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on("error", reject);
      req.end();
    });
    return request;
  }
  const request = await serve(workspaceId);
  const ws = "/v1/workspaces/" + workspaceId;
  const project = await fixture("project");
  project.workspaceId = workspaceId;
  const base = ws + "/projects/" + project.id;
  const memory = { ...await fixture("memory"), workspaceId };
  const saved = { ...await fixture("test"), workspaceId };
  const admission = { ...await fixture("admission"), workspaceId };
  const engines = await request("GET", "/v1/engines", 200);
  assert.deepEqual(engines.map((e) => e.adapter.name), ["e2e"]);
  admission.engine = engines[0];
  const configured = await serve(workspaceId, {
    QA_ARMY_LOCAL_MODEL_URL: "http://127.0.0.1:1/v1",
    QA_ARMY_LOCAL_MODEL_NAME: "local-vision",
    QA_ARMY_LOCAL_MODEL_FAMILY: "qwen2.5-vl",
  });
  const configuredEngines = await configured("GET", "/v1/engines", 200);
  assert.deepEqual(configuredEngines.map((e) => e.adapter.name), ["e2e", "midscene"]);
  assert.ok(!JSON.stringify(configuredEngines).includes("127.0.0.1"));
  const key = "/tests/" + saved.id + "/versions/1";
  const memoryKey = "/memory/" + memory.id + "/versions/1";
  await request("GET", "/health", 200);
  await request("PUT", ws, 403, { id: workspaceId, name: "Workshop" }, { origin: "https://foreign.example.test" });
  await request("PUT", ws, 422, { id: "other", name: "Workshop" });
  await request("PUT", ws, 200, { id: workspaceId, name: "Workshop" });
  await request("PUT", base, 200, project);
  await request("PUT", base, 409, { ...project, origin: "https://other.example.test" });
  await request("PUT", base + key, 422, { ...saved, revision: 2 });
  const overflow = Number.MAX_SAFE_INTEGER + 1;
  const overflowPin = [{ id: memory.id, revision: overflow }];
  await request("PUT", base + key, 422, { ...saved, memoryRevisions: overflowPin });
  await request("POST", base + "/runs", 422, { ...admission, testRevision: overflow });
  await request("POST", base + "/runs", 422, { ...admission, memoryRevisions: overflowPin });
  await request("PUT", base + key, 200, saved);
  await request("PUT", base + key, 200, saved);
  await request("PUT", base + key, 409, { ...saved, name: "Changed" });
  await request("POST", base + "/runs", 409, admission);
  await request("PUT", base + memoryKey, 200, memory);
  await request("PUT", base + memoryKey, 409, { ...memory, state: "proposed" });
  await request("PUT", base + "/memory/secret-leak/versions/1", 422, {
    ...memory,
    id: "secret-leak",
    revision: 1,
    text: "Use header Authorization: Bearer synthetic_secret_token_1234567890",
  });
  await request("POST", base + "/runs", 409, { ...admission, contextDigest: "a".repeat(64) });
  await request("POST", base + "/runs", 422, { ...admission, candidate: { ...admission.candidate, previewUrl: "https://other.example.test" } });
  await request("POST", base + "/runs", 422, {
    ...admission, candidate: { ...admission.candidate, previewUrl: project.origin + "/different-page" },
  });
  const unlisted = structuredClone(admission);
  unlisted.engine.adapter.capabilities.push("live");
  await request("POST", base + "/runs", 422, unlisted);
  unlisted.engine.adapter = { ...admission.engine.adapter, name: "midscene" };
  await request("POST", base + "/runs", 422, unlisted);
  const [one, two] = await Promise.all([
    request("POST", base + "/runs", 202, admission),
    request("POST", base + "/runs", 202, Object.fromEntries(Object.entries(admission).reverse())),
  ]);
  assert.equal(one.runId, two.runId);
  assert.equal(one.attemptId, two.attemptId);
  assert.equal(one.state, "queued");
  assert.deepEqual(one.steps.map((s) => s.status), ["pending"]);
  await request("POST", base + "/runs", 409, { ...admission, candidate: { ...admission.candidate, revision: "c".repeat(40) } });
  assert.equal((await request("GET", "/v1/workspaces", 200)).length, 1);
  assert.equal((await request("GET", ws, 200)).projects[0].origin, project.origin);
  assert.equal((await request("GET", base + "/tests", 200)).length, 1);
  assert.equal((await request("GET", base + "/memory", 200)).length, 1);
  assert.equal((await request("GET", base + "/runs", 200)).length, 1);
  const proposed = { ...memory, revision: 2, state: "proposed" };
  await request("PUT", base + "/memory/" + memory.id + "/versions/2", 200, proposed);
  const unapprovedTest = { ...saved, revision: 2, memoryRevisions: [{ id: memory.id, revision: 2 }] };
  await request("PUT", base + "/tests/" + saved.id + "/versions/2", 200, unapprovedTest);
  await request("POST", base + "/runs", 409, { ...admission, idempotencyKey: "unapproved", testRevision: 2, memoryRevisions: unapprovedTest.memoryRevisions });
  const location = "/v1/runs/" + one.runId + "/location";
  assert.deepEqual(await request("GET", location, 200), { workspaceId, projectId: project.id, runId: one.runId });
  const run = base + "/runs/" + one.runId;
  assert.deepEqual(await request("GET", run, 200), one);
  await request("GET", run + "/receipt", 409);
  await request("GET", run + "/evidence/missing", 404);
  await request("GET", ws + "/projects/another/runs/" + one.runId, 404);
  const other = await serve("other-" + randomUUID());
  await other("GET", location, 404);
  await other("GET", run, 404);
  await other("POST", run + "/cancel", 404);
  await Promise.all([request("POST", run + "/cancel", 202), request("POST", run + "/cancel", 202)]);
  assert.deepEqual((await request("GET", run + "/events", 200)).map((e) => e.type), ["admitted", "cancel_requested"]);
  assert.deepEqual((await request("GET", run + "/events?after=1", 200)).map((e) => e.sequence), [2]);
  assert.deepEqual(await request("GET", run + "/events?after=2", 200), []);
  const cancellation = await store.query("SELECT cancel_requested,outcome FROM qa_runs WHERE run_id=$1", [one.runId]);
  assert.deepEqual(cancellation.rows[0], { cancel_requested: true, outcome: null });

  // Stop at the worker's durable checkpoint, before it can publish a receipt.
  // The worker restart journey covers this boundary with an actual browser.
  const another = await request("POST", base + "/runs", 202, { ...admission, idempotencyKey: "checkpoint-boundary" });
  const checkpointPath = base + "/runs/" + another.runId;
  const checkpoint = { state: "error", cleanupState: "complete" };
  await store.query(
    "UPDATE qa_runs SET snapshot=jsonb_set(snapshot,'{state}',to_jsonb('running'::text)),outcome=$2 WHERE run_id=$1 AND attempt_id=$3",
    [another.runId, JSON.stringify(checkpoint), another.attemptId],
  );
  const before = await request("GET", checkpointPath, 200);
  assert.deepEqual(await request("POST", checkpointPath + "/cancel", 202), before);
  assert.deepEqual(await request("GET", checkpointPath + "/events?after=" + before.lastSequence, 200), []);
  const observed = await store.query("SELECT cancel_requested,outcome FROM qa_runs WHERE run_id=$1", [another.runId]);
  assert.deepEqual(observed.rows[0], { cancel_requested: false, outcome: checkpoint });
  // Paginated Runs, slim Run summaries, latestPerTest, and parameter validation.
  const allRuns = await request("GET", base + "/runs", 200);
  assert.equal(allRuns.length, 2);
  const firstPage = await request("GET", base + "/runs?limit=1", 200);
  assert.deepEqual(firstPage, [allRuns[0]]);
  const cursor = encodeURIComponent(firstPage[0].createdAt + "|" + firstPage[0].runId);
  assert.deepEqual(await request("GET", base + "/runs?limit=1&before=" + cursor, 200), [allRuns[1]]);
  assert.deepEqual(await request("GET", base + "/runs?limit=1&offset=1", 200), [allRuns[1]]);
  assert.deepEqual(await request("GET", base + "/runs?testId=" + saved.id, 200), allRuns);
  assert.deepEqual(await request("GET", base + "/runs?testId=missing-test", 200), []);
  assert.deepEqual(await request("GET", base + "/runs?latestPerTest=true", 200), [allRuns[0]]);
  const summaries = await request("GET", base + "/runs/summaries?limit=1", 200);
  assert.deepEqual(summaries, [{
    workspaceId, projectId: project.id, runId: allRuns[0].runId,
    testId: saved.id, testRevision: 1, state: allRuns[0].state,
    createdAt: allRuns[0].createdAt, updatedAt: allRuns[0].updatedAt,
    candidate: allRuns[0].admission.candidate, reportedSteps: 0, totalSteps: 1,
  }]);
  assert.deepEqual(await request("GET", base + "/runs/summaries?latestPerTest=true", 200), summaries);
  await request("GET", base + "/runs?limit=0", 400);
  await request("GET", base + "/runs?limit=501", 400);
  await request("GET", base + "/runs/summaries?before=bad", 400);
  await other("GET", base + "/runs/summaries", 404);
  await request("GET", run + "/events?after=-1", 400);
  await request("GET", run + "/events?after=1&after=2", 400);
  // These generated 16x16 media fixtures exercise playback transport independently of the recorder.
  const video = await readFile(new URL("./fixtures/frame.webm", import.meta.url));
  const png = await readFile(new URL("./fixtures/frame.png", import.meta.url));
  const markup = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>");
  const manifest = [];
  for (const [id, kind, mediaType, file, bytes] of [
    ["video", "video", "video/webm", "frame.webm", video],
    ["image", "screenshot", "image/png", "frame.png", png],
    ["mislabeled", "video", "video/webm", "invalid.webm", markup],
    ["vector", "report", "image/svg+xml", "report.svg", markup],
  ]) {
    manifest.push({ workspaceId, projectId: project.id, runId: another.runId, attemptId: another.attemptId,
      id, kind, file, mediaType, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    await store.query("INSERT INTO qa_evidence(run_id,evidence_id,bytes) VALUES ($1,$2,$3)", [another.runId, id, bytes]);
  }
  const media = checkpointPath + "/evidence/";
  const replay = { url: media + "video" };
  await store.query("UPDATE qa_runs SET snapshot=snapshot || $2::jsonb WHERE run_id=$1",
    [another.runId, JSON.stringify({ evidence: manifest, replayState: "ready", replay })]);
  const published = await request("GET", checkpointPath, 200);
  const response = await request.raw(published.replay.url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "video/webm");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-disposition"), "inline");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), video);
  for (const [range, start, end] of [["bytes=1-12", 1, 12], ["bytes=-8", video.length - 8, video.length - 1], ["bytes=10-", 10, video.length - 1]]) {
    const partial = await request.raw(media + "video", { range });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), "bytes " + start + "-" + end + "/" + video.length);
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), video.subarray(start, end + 1));
  }
  const invalid = await request.raw(media + "video", { range: "bytes=" + video.length + "-" });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), "bytes */" + video.length);
  const image = await request.raw(media + "image");
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  for (const id of ["mislabeled", "vector"]) {
    const attachment = await request.raw(media + id);
    assert.equal(attachment.headers.get("content-type"), "application/octet-stream");
    assert.equal(attachment.headers.get("content-disposition"), "attachment");
    assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), markup);
  }
  assert.equal((await other.raw(media + "video", { range: "bytes=0-10" })).status, 404);
  assert.equal((await request.raw(ws + "/projects/another/runs/" + another.runId + "/evidence/video")).status, 404);

  // Content negotiation: gzip large JSON responses (>= 1024 B), preserve small, disabled, HEAD, and binary responses.
  const smallHealth = await request.wire("GET", "/health", { "accept-encoding": "gzip" });
  assert.equal(smallHealth.status, 200);
  assert.ok(smallHealth.body.length < 1024);
  assert.equal(smallHealth.headers["content-encoding"], undefined);
  assert.equal(smallHealth.headers["vary"], "Accept-Encoding");
  assert.equal(Number(smallHealth.headers["content-length"]), smallHealth.body.length);

  const headResp = await request.wire("HEAD", "/health", { "accept-encoding": "gzip" });
  assert.equal(headResp.status, 405);
  assert.equal(headResp.body.length, 0);
  assert.ok(Number(headResp.headers["content-length"]) > 0);
  assert.equal(headResp.headers["vary"], "Accept-Encoding");

  const largePlain = await request.wire("GET", checkpointPath);
  assert.equal(largePlain.status, 200);
  assert.ok(largePlain.body.length >= 1024, "expected >= 1024 B JSON response");
  assert.equal(largePlain.headers["content-encoding"], undefined);
  assert.equal(largePlain.headers["vary"], "Accept-Encoding");
  assert.equal(Number(largePlain.headers["content-length"]), largePlain.body.length);

  for (const ae of ["gzip", "br, gzip"]) {
    const compressed = await request.wire("GET", checkpointPath, { "accept-encoding": ae });
    assert.equal(compressed.status, 200);
    assert.equal(compressed.headers["content-encoding"], "gzip");
    assert.equal(compressed.headers["vary"], "Accept-Encoding");
    assert.equal(Number(compressed.headers["content-length"]), compressed.body.length);
    assert.ok(compressed.body.length < largePlain.body.length);
    assert.ok(gunzipSync(compressed.body).equals(largePlain.body));
  }
  for (const ae of ["gzip;q=0", "*, gzip;q=0", "identity"]) {
    const uncompressed = await request.wire("GET", checkpointPath, { "accept-encoding": ae });
    assert.equal(uncompressed.status, 200);
    assert.equal(uncompressed.headers["content-encoding"], undefined);
    assert.equal(uncompressed.headers["vary"], "Accept-Encoding");
    assert.equal(Number(uncompressed.headers["content-length"]), uncompressed.body.length);
    assert.ok(uncompressed.body.equals(largePlain.body));
  }
  const binaryWithGzip = await request.wire("GET", media + "video", { "accept-encoding": "gzip", range: "bytes=1-12" });
  assert.equal(binaryWithGzip.status, 206);
  assert.equal(binaryWithGzip.headers["content-encoding"], undefined);
  assert.deepEqual(binaryWithGzip.body, video.subarray(1, 13));
});
