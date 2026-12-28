// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { candidateScope, getConfiguredAdapters } from "@qa-army/runner/registry";
import { validateContract } from "@qa-army/contracts";
import { resolveStepHandoff } from "@qa-army/workflow/plan-step-handoff";

import { readPrContext } from "./pr-context.mjs";
import { admitPrCoverage } from "./pr-coverage.mjs";
import { ensureProjectBugSettings, getBugDetail, listBugs, triageBug } from "./bugs.mjs";

export class Problem extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function notFound() { return new Problem(404, "not_found", "The scoped resource does not exist."); }
function conflict(message) { return new Problem(409, "conflict", message); }
function invalid(message) { return new Problem(422, "invalid_request", message); }

function parsedUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw invalid("A valid HTTP or HTTPS URL is required."); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw invalid("Targets must use HTTP or HTTPS without embedded credentials.");
  }
  return url;
}

function sameOrigin(origin, raw) {
  if (parsedUrl(raw).origin !== origin) throw invalid("Target or source is outside the Project origin.");
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

async function first(db, sql, params) {
  return (await db.query(sql, params)).rows[0];
}
async function documents(db, sql, params) {
  return (await db.query(sql, params)).rows.map((row) => row.document);
}

function scopeOf(p) { return [p.workspaceId, p.projectId]; }
function runScope(p) { return [...scopeOf(p), p.runId]; }
const belongs = "workspace_id=$1 AND project_id=$2";
const scopedRun = belongs + " AND run_id=$3";

function parseBeforeCursor(before) {
  const sep = before.lastIndexOf("|");
  return [before.slice(0, sep), before.slice(sep + 1)];
}

function buildRunQuery(p, summary) {
  const params = [...scopeOf(p)];
  const addParam = (value) => {
    params.push(value);
    return "$" + params.length;
  };
  const latestPerTest = p.latestPerTest === "true" && !p.idempotencyKey;
  if (latestPerTest) {
    let testFilter = "";
    if (p.testId) {
      testFilter = " AND id=" + addParam(p.testId);
    }
    let outerWhere = "";
    if (p.before) {
      const [createdAt, runId] = parseBeforeCursor(p.before);
      const cParam = addParam(createdAt);
      const rParam = addParam(runId);
      outerWhere = summary
        ? ` WHERE s."createdAt"<=${cParam} AND (s."createdAt"<${cParam} OR r.run_id>${rParam})`
        : ` WHERE (r.snapshot->>'createdAt')<=${cParam} AND ((r.snapshot->>'createdAt')<${cParam} OR r.run_id>${rParam})`;
    }
    let tail = summary
      ? ` ORDER BY s."createdAt" DESC, r.run_id ASC`
      : ` ORDER BY (r.snapshot->>'createdAt') DESC, r.run_id ASC`;
    if (p.limit !== undefined) tail += " LIMIT " + addParam(p.limit);
    if (p.offset !== undefined) tail += " OFFSET " + addParam(p.offset);
    if (!summary) {
      return {
        sql: `SELECT r.snapshot
          FROM (SELECT DISTINCT id AS test_id FROM qa_tests WHERE workspace_id=$1 AND project_id=$2${testFilter}) t
          JOIN LATERAL (
            SELECT run_id, snapshot FROM qa_runs
            WHERE workspace_id=$1 AND project_id=$2 AND (snapshot->'admission'->>'testId')=t.test_id
            ORDER BY (snapshot->>'createdAt') DESC, run_id ASC
            LIMIT 1
          ) r ON true${outerWhere}${tail}`,
        params,
      };
    }
    return {
      sql: `SELECT
          r.run_id,
          t.test_id,
          (s.admission->>'testRevision')::bigint AS test_revision,
          s.state,
          s."createdAt" AS created_at,
          s."updatedAt" AS updated_at,
          s.admission->'candidate' AS candidate,
          jsonb_array_length(s.steps)::int AS total_steps,
          (SELECT count(*)::int FROM jsonb_array_elements(s.steps) el WHERE el->>'status' IN ('passed','failed','error')) AS reported_steps
        FROM (SELECT DISTINCT id AS test_id FROM qa_tests WHERE workspace_id=$1 AND project_id=$2${testFilter}) t
        JOIN LATERAL (
          SELECT run_id, snapshot FROM qa_runs
          WHERE workspace_id=$1 AND project_id=$2 AND (snapshot->'admission'->>'testId')=t.test_id
          ORDER BY (snapshot->>'createdAt') DESC, run_id ASC
          LIMIT 1
        ) r ON true
        CROSS JOIN LATERAL jsonb_to_record(r.snapshot) AS s(
          admission jsonb,
          state text,
          "createdAt" text,
          "updatedAt" text,
          steps jsonb
        )${outerWhere}${tail}`,
      params,
    };
  }

  const clauses = [belongs];
  if (p.idempotencyKey) clauses.push("idempotency_key=" + addParam(p.idempotencyKey));
  if (p.testId) clauses.push("(snapshot->'admission'->>'testId')=" + addParam(p.testId));
  if (p.before) {
    const [createdAt, runId] = parseBeforeCursor(p.before);
    const cParam = addParam(createdAt);
    const rParam = addParam(runId);
    clauses.push(`(snapshot->>'createdAt')<=${cParam} AND ((snapshot->>'createdAt')<${cParam} OR run_id>${rParam})`);
  }
  let innerTail = " ORDER BY (snapshot->>'createdAt') DESC, run_id ASC";
  if (p.limit !== undefined) innerTail += " LIMIT " + addParam(p.limit);
  if (p.offset !== undefined) innerTail += " OFFSET " + addParam(p.offset);
  const where = clauses.join(" AND ");
  if (!summary) {
    return { sql: `SELECT snapshot FROM qa_runs WHERE ${where}${innerTail}`, params };
  }
  return {
    sql: `SELECT
        r.run_id,
        s.admission->>'testId' AS test_id,
        (s.admission->>'testRevision')::bigint AS test_revision,
        s.state,
        s."createdAt" AS created_at,
        s."updatedAt" AS updated_at,
        s.admission->'candidate' AS candidate,
        jsonb_array_length(s.steps)::int AS total_steps,
        (SELECT count(*)::int FROM jsonb_array_elements(s.steps) el WHERE el->>'status' IN ('passed','failed','error')) AS reported_steps
      FROM (
        SELECT run_id, snapshot FROM qa_runs WHERE ${where}${innerTail}
      ) r
      CROSS JOIN LATERAL jsonb_to_record(r.snapshot) AS s(
        admission jsonb,
        state text,
        "createdAt" text,
        "updatedAt" text,
        steps jsonb
      )
      ORDER BY s."createdAt" DESC, r.run_id ASC`,
    params,
  };
}

async function workspace(db, p, lock = false) {
  const row = await first(db, "SELECT document FROM qa_workspaces WHERE id=$1" + (lock ? " FOR UPDATE" : ""), [p.workspaceId]);
  if (!row) throw notFound();
  return row.document;
}
async function project(db, p) {
  const row = await first(db, "SELECT document FROM qa_projects WHERE workspace_id=$1 AND id=$2", scopeOf(p));
  if (!row) throw notFound();
  return row.document;
}

async function getRun(db, p, lock = false) {
  const row = await first(db, "SELECT snapshot,cancel_requested,outcome,receipt FROM qa_runs WHERE " + scopedRun + (lock ? " FOR UPDATE" : ""), runScope(p));
  if (!row) throw notFound();
  return row;
}

function matchScope(body, params, names) {
  for (const [key, param] of Object.entries(names)) {
    if (body[key] !== params[param]) throw invalid("Body identifiers and route must agree.");
  }
}

async function account(db, p, id, includeWorkspace = false) {
  const sql = includeWorkspace
    ? "SELECT document,revoked FROM qa_test_accounts WHERE workspace_id=$1 AND (project_id IS NULL OR project_id=$2) AND id=$3"
    : "SELECT document,revoked FROM qa_test_accounts WHERE " + belongs + " AND id=$3";
  const row = await first(db, sql, [...scopeOf(p), id]);
  if (!row) throw notFound();
  return { ...row.document, revoked: row.revoked };
}

async function requireActiveAccount(db, p, id) {
  if ((await account(db, p, id, true)).revoked) throw conflict("This Test Account has been revoked.");
}

const projectScope = { workspaceId: "workspaceId", projectId: "projectId" };
const versions = {
  TestVersion: { table: "qa_tests", idParam: "testId" },
  Memory: { table: "qa_memory", idParam: "memoryId" },
};

// Shared by the planner projection and the transactional Run admission check.
const eligibleMemory = `m.document->>'state'='approved'
  AND NOT EXISTS (
    SELECT 1 FROM qa_memory newer WHERE newer.workspace_id=m.workspace_id
      AND COALESCE(newer.project_id,'')=COALESCE(m.project_id,'')
      AND newer.id=m.id AND newer.revision>m.revision
      AND newer.document->>'state' IN ('approved','archived','superseded')
  )`;

const MEMORY_SECRET_PATTERNS = [
  /bearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@/i,
  /wss?:\/\/[^\s"']+[?&](?:token|jwt|key)=[^\s"'&]+/i,
  /(?:api[_-]?key|access[_-]?token|password|secret|auth[_-]?token)["']?\s*[:=]\s*["']?[^\s"']{6,}/i,
];

function assertMemorySecretFree(text) {
  const value = String(text ?? "");
  if (MEMORY_SECRET_PATTERNS.some((re) => re.test(value))) {
    throw invalid("Memory text cannot contain credential-like values.");
  }
}

async function validateMemoryWrite(db, p, body, workspaceScoped = false) {
  assertMemorySecretFree(body.text);
  if (body.userPersona !== undefined) {
    assertMemorySecretFree(body.userPersona);
    if (typeof body.userPersona !== "string" || !body.userPersona.trim() || [...body.userPersona.trim()].length > 120) {
      throw invalid("Memory userPersona must be 1 to 120 characters.");
    }
  }
  if (body.flows !== undefined) {
    if (!Array.isArray(body.flows) || body.flows.length > 12) {
      throw invalid("Memory flows must list at most 12 entries.");
    }
    for (const flow of body.flows) {
      assertMemorySecretFree(flow);
      if (typeof flow !== "string" || !flow.trim() || [...flow.trim()].length > 120) {
        throw invalid("Each Memory flow must be 1 to 120 characters.");
      }
    }
  }
  await workspace(db, p, true);
  if (!workspaceScoped) {
    // Admission takes the matching shared lock so archiving and new admissions have a stable order.
    await db.query("SELECT id FROM qa_projects WHERE workspace_id=$1 AND id=$2 FOR UPDATE", scopeOf(p));
  }
  const existing = workspaceScoped
    ? await first(db, "SELECT project_id,document FROM qa_memory WHERE workspace_id=$1 AND project_id IS NULL AND id=$2 AND revision=$3",
        [p.workspaceId, body.id, body.revision])
    : await first(db, "SELECT project_id,document FROM qa_memory WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND revision=$4",
        [p.workspaceId, p.projectId, body.id, body.revision]);
  if (existing) {
    if (!isDeepStrictEqual(existing.document, body)) throw conflict("This Memory revision already identifies different content.");
    return;
  }
  const head = workspaceScoped
    ? await first(db, "SELECT project_id,document FROM qa_memory WHERE workspace_id=$1 AND project_id IS NULL AND id=$2 ORDER BY revision DESC LIMIT 1",
        [p.workspaceId, body.id])
    : await first(db, "SELECT project_id,document FROM qa_memory WHERE workspace_id=$1 AND project_id=$2 AND id=$3 ORDER BY revision DESC LIMIT 1",
        [p.workspaceId, p.projectId, body.id]);
  if (!head) {
    const otherScope = workspaceScoped
      ? await first(db, "SELECT 1 FROM qa_memory WHERE workspace_id=$1 AND id=$2 AND project_id IS NOT NULL LIMIT 1",
          [p.workspaceId, body.id])
      : await first(db, "SELECT 1 FROM qa_memory WHERE workspace_id=$1 AND id=$2 AND (project_id IS NULL OR project_id<>$3) LIMIT 1",
          [p.workspaceId, body.id, p.projectId]);
    if (otherScope) throw conflict("This Memory ID belongs to another scope in this Workspace.");
  }
  if (body.revision !== (head?.document.revision ?? 0) + 1) throw conflict("Memory changed. Reload its latest revision.");
  if (head?.document.state === "archived") throw conflict("This Memory has been archived.");
  if (head && head.document.kind !== body.kind) throw conflict("A Memory revision cannot change its kind.");
  if (body.kind === "hermes_skill") {
    if (!body.text.trim() || [...body.text].length > 16384 || !body.provenance?.runId || !body.provenance.attemptId) {
      throw invalid("A skill needs bounded text and its generating Run and attempt.");
    }
    if (head && (!isDeepStrictEqual(body.provenance, head.document.provenance) ||
        !isDeepStrictEqual(body.sources, head.document.sources))) throw conflict("A skill retains its generating evidence.");
    if ((!head && body.state !== "proposed") || body.state === "superseded" ||
        (body.state === "approved" && head?.document.state !== "proposed")) {
      throw conflict("Submit the skill for review before approval.");
    }
  }
  if (body.state === "archived" || (body.state === "approved" && head?.document.state === "proposed")) {
    if (!head || body.text !== head.document.text || !isDeepStrictEqual(body.sources, head.document.sources) ||
        !isDeepStrictEqual(body.provenance, head.document.provenance) ||
        body.userPersona !== head.document.userPersona ||
        body.intentLayer !== head.document.intentLayer ||
        !isDeepStrictEqual(body.flows, head.document.flows)) {
      throw invalid("Review the current revision. Save text or source corrections as a new proposal.");
    }
  }
  if (body.provenance) {
    const source = body.provenance;
    const test = workspaceScoped
      ? await first(db, "SELECT document FROM qa_tests WHERE workspace_id=$1 AND id=$2 AND revision=$3",
          [p.workspaceId, source.testId, source.testRevision])
      : await first(db, "SELECT document FROM qa_tests WHERE " + belongs + " AND id=$3 AND revision=$4",
          [...scopeOf(p), source.testId, source.testRevision]);
    if (!test) throw invalid(workspaceScoped ? "The source Test revision must exist in this Workspace." : "The source Test revision must exist in this Project.");
    if (source.runId) {
      const row = workspaceScoped
        ? await first(db, "SELECT snapshot FROM qa_runs WHERE workspace_id=$1 AND run_id=$2", [p.workspaceId, source.runId])
        : await getRun(db, { ...p, runId: source.runId });
      if (!row) throw notFound();
      const admission = row.snapshot.admission;
      if (source.attemptId && source.attemptId !== row.snapshot.attemptId) throw invalid("The source Run and attempt must match.");
      if (admission.testId !== source.testId || admission.testRevision !== source.testRevision) {
        throw invalid("The source Run and Test revision must match.");
      }
    }
  }
}

async function saveWorkspaceMemory(db, p, body) {
  matchScope(body, p, { workspaceId: "workspaceId", id: "memoryId", revision: "revision" });
  if (body.projectId !== undefined || body.scope === "project") {
    throw invalid("Workspace Memory cannot specify a Project scope.");
  }
  for (const source of body.sources) parsedUrl(source.url);
  await validateMemoryWrite(db, p, body, true);
  await db.query("INSERT INTO qa_memory(workspace_id,project_id,id,revision,document) VALUES($1,NULL,$2,$3,$4) ON CONFLICT DO NOTHING",
    [p.workspaceId, body.id, body.revision, JSON.stringify(body)]);
  const saved = await first(db, "SELECT document FROM qa_memory WHERE workspace_id=$1 AND project_id IS NULL AND id=$2 AND revision=$3",
    [p.workspaceId, body.id, body.revision]);
  if (!saved) throw conflict("This Memory ID belongs to another scope in this Workspace.");
  const { document } = saved;
  if (!isDeepStrictEqual(body, document)) throw conflict("This revision already identifies different immutable content.");
  return document;
}

async function saveVersion(db, p, body, type) {
  const { table, idParam } = versions[type];
  matchScope(body, p, { ...projectScope, id: idParam, revision: "revision" });
  const { origin } = await project(db, p);
  if (type === "TestVersion") {
    if (new Set(body.steps.map((s) => s.id)).size !== body.steps.length) throw invalid("Each Test step needs a unique ID.");
    if (new Set(body.memoryRevisions.map((m) => m.id)).size !== body.memoryRevisions.length) throw invalid("Pin one revision per Memory ID.");
    if (body.testAccountId) await requireActiveAccount(db, p, body.testAccountId);
    for (const step of body.steps) {
      sameOrigin(origin, step.url);
      sameOrigin(origin, step.source.url);
    }
  } else {
    if (body.scope === "workspace") throw invalid("Project Memory cannot use workspace scope.");
    for (const source of body.sources) sameOrigin(origin, source.url);
    await validateMemoryWrite(db, p, body, false);
  }
  const keys = [...scopeOf(p), body.id, body.revision];
  await db.query("INSERT INTO " + table + "(workspace_id,project_id,id,revision,document) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [...keys, JSON.stringify(body)]);
  const saved = await first(db, "SELECT document FROM " + table + " WHERE " + belongs + " AND id=$3 AND revision=$4", keys);
  if (!saved) throw conflict("This revision already identifies different immutable content.");
  const { document } = saved;
  if (!isDeepStrictEqual(body, document)) throw conflict("This revision already identifies different immutable content.");
  if (type === "TestVersion") {
    await db.query(`INSERT INTO qa_test_group_memberships(workspace_id,project_id,test_id,group_id)
      SELECT workspace_id,project_id,$3,id FROM qa_test_groups WHERE ` + belongs +
      " AND is_default ON CONFLICT(workspace_id,project_id,test_id) DO NOTHING", [...scopeOf(p), body.id]);
  }
  return document;
}

async function readGroups(db, p, id = null) {
  const { rows } = await db.query(`SELECT g.id,g.name,g.description,g.is_default,
      COALESCE(array_agg(m.test_id ORDER BY m.test_id) FILTER (WHERE m.test_id IS NOT NULL), ARRAY[]::text[]) AS tests,
      COALESCE(jsonb_object_agg(m.test_id,m.membership_revision) FILTER (WHERE m.test_id IS NOT NULL), '{}'::jsonb) AS membership_revisions
    FROM qa_test_groups g LEFT JOIN qa_test_group_memberships m
      ON m.workspace_id=g.workspace_id AND m.project_id=g.project_id AND m.group_id=g.id
    WHERE g.workspace_id=$1 AND g.project_id=$2 AND ($3::text IS NULL OR g.id=$3)
    GROUP BY g.workspace_id,g.project_id,g.id ORDER BY g.is_default DESC,g.name,g.id`, [...scopeOf(p), id]);
  return rows.map(row => ({ id: row.id, workspaceId: p.workspaceId, projectId: p.projectId, name: row.name,
    ...(row.description ? { description: row.description } : {}), isDefault: row.is_default, testIds: row.tests, membershipRevisions: row.membership_revisions }));
}

async function admit(db, p, body, engines) {
  matchScope(body, p, projectScope);
  const scope = scopeOf(p);
  const fingerprint = createHash("sha256").update(JSON.stringify(canonical(body))).digest("hex");
  const key = [...scope, body.idempotencyKey];
  const readExisting = async () => {
    const row = await first(db, "SELECT snapshot,fingerprint FROM qa_runs WHERE " + belongs + " AND idempotency_key=$3", key);
    if (row && row.fingerprint !== fingerprint) throw conflict("The idempotency key is bound to different Run input.");
    return row?.snapshot;
  };
  const existing = await readExisting();
  if (existing) return existing;
  const { origin } = await project(db, p);
  sameOrigin(origin, body.candidate.previewUrl);
  if (body.spend.units !== 0) throw invalid("Local Runs require a zero-unit reservation.");
  const registered = engines.find((engine) => engine.name === body.engine.name && engine.version === body.engine.version &&
    engine.adapter.name === body.engine.adapter.name && engine.adapter.version === body.engine.adapter.version &&
    engine.adapter.target === body.engine.adapter.target);
  const requested = body.engine.adapter.capabilities;
  if (!registered || requested.length !== registered.adapter.capabilities.length ||
      !registered.adapter.capabilities.every((cap) => requested.includes(cap))) {
    throw invalid("Select a configured engine and adapter descriptor from /v1/engines.");
  }
  const record = await first(db, "SELECT document FROM qa_tests WHERE " + belongs + " AND id=$3 AND revision=$4", [...scope, body.testId, body.testRevision]);
  if (!record) throw notFound();
  const test = record.document;
  if (body.testAccountId && body.testAccountId !== test.testAccountId) {
    throw conflict("Admission must match the account bound to the saved Test revision.");
  }
  if (test.testAccountId) {
    if (body.engine.adapter.name !== "e2e") throw invalid("Test Accounts require the deterministic Web e2e adapter.");
    await requireActiveAccount(db, p, test.testAccountId);
    body = { ...body, testAccountId: test.testAccountId };
  }
  try {
    const candidate = candidateScope(body.candidate.previewUrl, origin);
    for (const step of test.steps) candidate.target(step.url);
  } catch {
    throw invalid("The saved Test steps must resolve inside the admitted candidate.");
  }
  if (body.contextDigest !== test.contextDigest || !isDeepStrictEqual(test.memoryRevisions, body.memoryRevisions)) {
    throw conflict("Admission must match the saved Test context digest and pinned Memory revisions.");
  }
  if (test.memoryRevisions.length) {
    await db.query("SELECT id FROM qa_workspaces WHERE id=$1 FOR SHARE", [p.workspaceId]);
    await db.query("SELECT id FROM qa_projects WHERE workspace_id=$1 AND id=$2 FOR SHARE", scope);
    const row = await first(db, `
      SELECT count(*)::integer AS approved
      FROM qa_memory m
      JOIN jsonb_to_recordset($3::jsonb) AS pin(id text, revision bigint)
        ON m.id=pin.id AND m.revision=pin.revision
      WHERE m.workspace_id=$1 AND (m.project_id IS NULL OR m.project_id=$2) AND ${eligibleMemory}
    `, [...scope, JSON.stringify(test.memoryRevisions)]);
    if (row.approved !== test.memoryRevisions.length) throw conflict("Every Memory pin must resolve to the current approved revision in this Project or Workspace.");
  }
  const now = new Date().toISOString();
  const runId = randomUUID(), attemptId = randomUUID();
  const identity = { workspaceId: p.workspaceId, projectId: p.projectId, runId, attemptId };
  const snapshot = validateContract("Run", {
    ...identity, admission: body, state: "queued", createdAt: now, updatedAt: now,
    steps: test.steps.map((s, i) => ({ id: s.id, sequence: i + 1, label: s.label, expected: s.expectedText, status: "pending", evidenceIds: [] })),
    evidence: [], evidenceState: "pending", replayState: "pending", cleanupState: "pending", receiptState: "pending", lastSequence: 1,
  });
  const inserted = await first(db, "INSERT INTO qa_runs(workspace_id,project_id,idempotency_key,run_id,attempt_id,fingerprint,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (workspace_id,project_id,idempotency_key) DO NOTHING RETURNING run_id", [...key, runId, attemptId, fingerprint, JSON.stringify(snapshot)]);
  if (!inserted) return readExisting();
  const event = validateContract("RunEvent", { ...identity, sequence: 1, type: "admitted", at: now });
  await db.query("INSERT INTO qa_events(run_id,sequence,event) VALUES($1,1,$2)", [runId, JSON.stringify(event)]);
  await db.query("INSERT INTO qa_dispatch(run_id) VALUES($1)", [runId]);
  return snapshot;
}

async function cancel(db, p) {
  const row = await getRun(db, p, true);
  const run = row.snapshot;
  // Outcome and cancellation take the same row lock. After the worker
  // commits its verdict the Run can still look running until receipt finalization.
  if (row.outcome || row.cancel_requested || !["queued", "running"].includes(run.state)) return run;
  const at = new Date().toISOString();
  const sequence = run.lastSequence + 1;
  const event = validateContract("RunEvent", { workspaceId: p.workspaceId, projectId: p.projectId, runId: p.runId, attemptId: run.attemptId, type: "cancel_requested", at, sequence });
  const snapshot = validateContract("Run", { ...run, updatedAt: at, lastSequence: sequence });
  await db.query("INSERT INTO qa_events(run_id,sequence,event) VALUES($1,$2,$3)", [p.runId, sequence, JSON.stringify(event)]);
  await db.query("UPDATE qa_runs SET cancel_requested=true,snapshot=$4 WHERE " + scopedRun, [...runScope(p), JSON.stringify(snapshot)]);
  return snapshot;
}

function toStepHandoffSnapshot(doc) {
  return {
    workspaceId: doc.workspaceId,
    projectId: doc.projectId,
    testId: doc.id,
    name: doc.name,
    version: doc.revision,
    enabled: true,
    steps: (doc.steps ?? []).map((step, index) => {
      const label = step.label ?? step.expectedText ?? step.id;
      const inferredType =
        step.type ??
        (/^\s*(?:verify|assert|check|confirm|expect|ensure)\b/i.test(label) ? "assert" : "act");
      return {
        id: step.id,
        position: index + 1,
        type: inferredType,
        title: label,
        enabled: true,
        ...(step.expectedText ? { verification: { expectation: step.expectedText } } : {}),
      };
    }),
  };
}

export function operations(store, workspaceId, env) {
  const engines = getConfiguredAdapters(env).map((adapter) => validateContract("Engine", {
    name: "temporal", version: "1.24.0", adapter,
  }));
  async function listEligible(p, skills) {
    await project(store, p);
    const kind = skills ? "m.document->>'kind'='hermes_skill'" : "m.document->>'kind' IS NULL";
    return documents(store, `SELECT m.document FROM qa_memory m WHERE m.workspace_id=$1 AND (m.project_id IS NULL OR m.project_id=$2)
      AND ($3::text IS NULL OR m.id=$3) AND ${kind} AND ${eligibleMemory} ORDER BY m.id`, [...scopeOf(p), p.id ?? null]);
  }
  async function listWorkspaceEligible(p, skills) {
    await workspace(store, p);
    const kind = skills ? "m.document->>'kind'='hermes_skill'" : "m.document->>'kind' IS NULL";
    return documents(store, `SELECT m.document FROM qa_memory m WHERE m.workspace_id=$1 AND m.project_id IS NULL
      AND ($2::text IS NULL OR m.id=$2) AND ${kind} AND ${eligibleMemory} ORDER BY m.id`, [p.workspaceId, p.id ?? null]);
  }

  async function listVersions(table, p) {
    await project(store, p);
    return documents(store, "SELECT document FROM " + table + " WHERE " + belongs + " ORDER BY id,revision DESC", scopeOf(p));
  }
  const actions = {
    async admitPreparedPrDiff(p,{deliveryId}) {
      let context;
      try { context=await readPrContext(env.QA_ARMY_PR_CONTEXT_DIR,deliveryId); }
      catch { throw notFound(); }
      if(context.workspaceId!==p.workspaceId || context.projectId!==p.projectId) throw notFound();
      try {
        return await admitPrCoverage(context,{
          readTest: pin=>actions.getTestVersion({...p,testId:pin.id,revision:pin.revision}),
          facts: id=>actions.listEligibleFacts({...p,id}), skills:id=>actions.listEligibleSkills({...p,id}),
          engines: actions.listEngines, byKey: key=>actions.listRuns({...p,idempotencyKey:key}),
          saveTest: test=>actions.saveTestVersion({...p,testId:test.id,revision:test.revision},test),
          admit: input=>actions.admitRun(p,validateContract("Admission",input)),
        });
      } catch(error) {
        if(error instanceof Problem && !error.partialAdmission?.runs?.length) throw error;
        const ids = error.admittedRunIds ?? error.partialAdmission?.runs.map(run => run.runId) ?? [];
        const paths = ids.map(id => "/v1/workspaces/"+p.workspaceId+"/projects/"+p.projectId+"/runs/"+id);
        const problem = conflict("Prepared diff admission is ineligible." + (paths.length ? " Already admitted: "+paths.join(", ") : ""));
        if (ids.length) problem.admittedRunIds = ids;
        throw problem;
      }
    },
    listEngines: () => engines,
    async listTestGroups(p) { await project(store, p); return readGroups(store, p); },
    putTestGroup: (p, body) => store.transaction(async db => {
      await project(db,p);
      const name = body.name.trim(), description = body.description?.trim() || null;
      if (!name) throw invalid("A Test Group name is required.");
      await db.query("INSERT INTO qa_test_groups(workspace_id,project_id,id,name,description) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
        [...scopeOf(p), p.groupId, name, description]);
      const [group] = await readGroups(db, p, p.groupId);
      if (!group || group.name !== name || (group.description ?? null) !== description) throw conflict("This Test Group ID identifies different content.");
      return group;
    }),
    assignTestGroup: (p, body) => store.transaction(async db => {
      const scope = scopeOf(p);
      const group = await first(db, "SELECT id FROM qa_test_groups WHERE " + belongs + " AND id=$3", [...scope, body.groupId]);
      if (!group) throw notFound();
      const current = await first(db, "SELECT group_id,membership_revision FROM qa_test_group_memberships WHERE " + belongs + " AND test_id=$3 FOR UPDATE", [...scope,p.testId]);
      if (!current) throw notFound();
      const { groupId, previousGroupId, previousRevision } = body;
      const currentRevision = current.membership_revision;
      if (current.group_id === groupId && (currentRevision === previousRevision || currentRevision === previousRevision + 1)) return body;
      if (current.group_id !== previousGroupId || currentRevision !== previousRevision) {
        throw conflict("The Test group assignment changed. Refresh before moving it.");
      }
      await db.query("UPDATE qa_test_group_memberships SET group_id=$4,membership_revision=membership_revision+1 WHERE " + belongs + " AND test_id=$3", [...scope,p.testId,groupId]);
      return body;
    }),
    async listTestAccounts(p) {
      await project(store, p);
      const { rows } = await store.query("SELECT document,revoked FROM qa_test_accounts WHERE workspace_id=$1 AND (project_id IS NULL OR project_id=$2)" +
        " ORDER BY document->>'name',id", scopeOf(p));
      return rows.map(row => ({ ...row.document, revoked: row.revoked }));
    },
    async listWorkspaceTestAccounts(p) {
      await workspace(store, p);
      const { rows } = await store.query("SELECT document,revoked FROM qa_test_accounts WHERE workspace_id=$1 ORDER BY document->>'name',id",
        [p.workspaceId]);
      return rows.map(row => ({ ...row.document, revoked: row.revoked }));
    },
    async putTestAccount(p, body) {
      matchScope(body, p, { ...projectScope, id: "accountId" });
      if (body.scope === "workspace") throw invalid("Project Test Accounts cannot use workspace scope.");
      return store.transaction(async db => {
        await workspace(db, p, true);
        const { origin } = await project(db, p);
        const login = parsedUrl(body.loginUrl);
        const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(login.hostname);
        if (login.origin !== origin || login.search || login.hash || (login.protocol !== "https:" && !loopback) ||
          body.allowedOrigins.length !== 1 || body.allowedOrigins[0] !== origin) {
          throw invalid("The login URL and approved origin must match the registered Project. HTTPS is required outside loopback.");
        }
        const existing = await first(db, "SELECT project_id,document,revoked FROM qa_test_accounts WHERE workspace_id=$1 AND project_id=$2 AND id=$3",
          [p.workspaceId, p.projectId, p.accountId]);
        if (existing) {
          if (!isDeepStrictEqual(existing.document, body)) {
            throw conflict("This ID already identifies different immutable account metadata.");
          }
          return { ...existing.document, revoked: existing.revoked };
        }
        const other = await first(db, "SELECT project_id FROM qa_test_accounts WHERE workspace_id=$1 AND id=$2 AND (project_id IS NULL OR project_id<>$3)",
          [p.workspaceId, p.accountId, p.projectId]);
        if (other) throw conflict("This ID already identifies different immutable account metadata.");
        await db.query("INSERT INTO qa_test_accounts(workspace_id,project_id,id,document) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
          [...scopeOf(p), p.accountId, JSON.stringify(body)]);
        const row = await first(db, "SELECT project_id,document,revoked FROM qa_test_accounts WHERE workspace_id=$1 AND project_id=$2 AND id=$3",
          [p.workspaceId, p.projectId, p.accountId]);
        if (!row || !isDeepStrictEqual(row.document, body)) {
          throw conflict("This ID already identifies different immutable account metadata.");
        }
        return { ...row.document, revoked: row.revoked };
      });
    },
    async putWorkspaceTestAccount(p, body) {
      matchScope(body, p, { workspaceId: "workspaceId", id: "accountId" });
      if (body.projectId !== undefined || body.scope === "project") {
        throw invalid("Workspace Test Accounts cannot specify a Project scope.");
      }
      return store.transaction(async db => {
        await workspace(db, p, true);
        const login = parsedUrl(body.loginUrl);
        const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(login.hostname);
        if (login.search || login.hash || (login.protocol !== "https:" && !loopback) ||
          body.allowedOrigins.length !== 1 || body.allowedOrigins[0] !== login.origin) {
          throw invalid("The login URL and approved origin must match. HTTPS is required outside loopback.");
        }
        const existing = await first(db, "SELECT project_id,document,revoked FROM qa_test_accounts WHERE workspace_id=$1 AND project_id IS NULL AND id=$2",
          [p.workspaceId, p.accountId]);
        if (existing) {
          if (!isDeepStrictEqual(existing.document, body)) {
            throw conflict("This ID already identifies different immutable account metadata.");
          }
          return { ...existing.document, revoked: existing.revoked };
        }
        const other = await first(db, "SELECT project_id FROM qa_test_accounts WHERE workspace_id=$1 AND id=$2 AND project_id IS NOT NULL",
          [p.workspaceId, p.accountId]);
        if (other) throw conflict("This ID already identifies different immutable account metadata.");
        await db.query("INSERT INTO qa_test_accounts(workspace_id,project_id,id,document) VALUES ($1,NULL,$2,$3) ON CONFLICT DO NOTHING",
          [p.workspaceId, p.accountId, JSON.stringify(body)]);
        const row = await first(db, "SELECT project_id,document,revoked FROM qa_test_accounts WHERE workspace_id=$1 AND project_id IS NULL AND id=$2",
          [p.workspaceId, p.accountId]);
        if (!row || !isDeepStrictEqual(row.document, body)) {
          throw conflict("This ID already identifies different immutable account metadata.");
        }
        return { ...row.document, revoked: row.revoked };
      });
    },
    async revokeTestAccount(p) {
      const row = await first(store, "UPDATE qa_test_accounts SET revoked=true WHERE " + belongs + " AND id=$3 RETURNING document",
        [...scopeOf(p), p.accountId]);
      if (!row) throw notFound();
      return { ...row.document, revoked: true };
    },
    async revokeWorkspaceTestAccount(p) {
      const row = await first(store, "UPDATE qa_test_accounts SET revoked=true WHERE workspace_id=$1 AND project_id IS NULL AND id=$2 RETURNING document",
        [p.workspaceId, p.accountId]);
      if (!row) throw notFound();
      return { ...row.document, revoked: true };
    },
    async getHealth() {
      await store.query("SELECT 1");
      return { status: "ok" };
    },
    async listWorkspaces() {
      return workspaceId
        ? documents(store, "SELECT document FROM qa_workspaces WHERE id=$1", [workspaceId])
        : documents(store, "SELECT document FROM qa_workspaces ORDER BY id", []);
    },
    async putWorkspace(p, body) {
      matchScope(body, p, { id: "workspaceId" });
      await store.query("INSERT INTO qa_workspaces(id,document) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET document=excluded.document", [p.workspaceId, JSON.stringify(body)]);
      return body;
    },
    async getWorkspace(p) {
      const row = await first(store, "SELECT document FROM qa_workspaces WHERE id=$1", [p.workspaceId]);
      if (!row) throw notFound();
      return { workspace: row.document, projects: await documents(store, "SELECT document FROM qa_projects WHERE workspace_id=$1 ORDER BY id", [p.workspaceId]) };
    },
    async putProject(p, body) {
      matchScope(body, p, { workspaceId: "workspaceId", id: "projectId" });
      const url = parsedUrl(body.origin);
      if (url.pathname !== "/" || url.search || url.hash) throw invalid("Register the Project's origin without a path, query or fragment.");
      const document = { ...body, origin: url.origin };
      return store.transaction(async (db) => {
        const ws = await first(db, "SELECT id FROM qa_workspaces WHERE id=$1", [p.workspaceId]);
        if (!ws) throw notFound();
        const row = await first(db, "INSERT INTO qa_projects(workspace_id,id,document) VALUES($1,$2,$3) ON CONFLICT(workspace_id,id) DO UPDATE SET document=excluded.document WHERE qa_projects.document->>'origin'=excluded.document->>'origin' RETURNING document", [...scopeOf(p), JSON.stringify(document)]);
        if (!row) throw conflict("A registered Project origin is immutable.");
        await db.query(`INSERT INTO qa_test_groups(workspace_id,project_id,id,name,is_default)
          VALUES($1,$2,$3,'Default',true) ON CONFLICT DO NOTHING`, [...scopeOf(p), "tgr_" + randomUUID().replaceAll("-","")]);
        return row.document;
      });
    },
    saveTestVersion: (p, body) => store.transaction((tx) => saveVersion(tx, p, body, "TestVersion")),
    proposeSkill: (p, { id, text, runId }) => store.transaction(async (tx) => {
      const { snapshot } = await getRun(tx, { ...p, runId });
      const { testId, testRevision } = snapshot.admission;
      return saveVersion(tx, { ...p, memoryId: id, revision: 1 }, {
        ...p, id, revision: 1, state: "proposed", kind: "hermes_skill", text, sources: [],
        provenance: { testId, testRevision, runId, attemptId: snapshot.attemptId },
      }, "Memory");
    }),
    listEligibleSkills: (p) => listEligible(p, true),
    listEligibleFacts: (p) => listEligible(p, false),
    listWorkspaceEligibleSkills: (p) => listWorkspaceEligible(p, true),
    listWorkspaceEligibleFacts: (p) => listWorkspaceEligible(p, false),
    async getTestVersion(p) {
      const row = await first(store, "SELECT document FROM qa_tests WHERE " + belongs + " AND id=$3 AND revision=$4",
        [...scopeOf(p), p.testId, p.revision]);
      if (!row) throw notFound();
      return row.document;
    },
    saveMemoryVersion: (p, body) => store.transaction((tx) => saveVersion(tx, p, body, "Memory")),
    saveWorkspaceMemoryVersion: (p, body) => store.transaction((tx) => saveWorkspaceMemory(tx, p, body)),
    listTests: (p) => listVersions("qa_tests", p),
    async listMemory(p) {
      await project(store, p);
      return documents(store, "SELECT document FROM qa_memory WHERE workspace_id=$1 AND (project_id IS NULL OR project_id=$2) ORDER BY id,revision DESC", scopeOf(p));
    },
    async listWorkspaceMemory(p) {
      await workspace(store, p);
      return documents(store, "SELECT document FROM qa_memory WHERE workspace_id=$1 ORDER BY id,revision DESC", [p.workspaceId]);
    },
    async getWorkspaceMemoryContext(p) {
      await workspace(store, p);
      const [memRes, acctRes, testRes] = await Promise.all([
        store.query("SELECT document FROM qa_memory WHERE workspace_id=$1 ORDER BY id,revision DESC", [p.workspaceId]),
        store.query("SELECT document,revoked FROM qa_test_accounts WHERE workspace_id=$1 ORDER BY document->>'name',id", [p.workspaceId]),
        store.query(
          `SELECT project_id, id, revision,
             document->>'name' AS name,
             document->>'testAccountId' AS test_account_id,
             COALESCE(document->'memoryRevisions', '[]'::jsonb) AS memory_revisions
           FROM qa_tests
           WHERE workspace_id=$1
           ORDER BY project_id, id, revision DESC`,
          [p.workspaceId],
        ),
      ]);
      const memories = memRes.rows.map((row) => row.document);
      const testAccounts = acctRes.rows.map((row) => ({ ...row.document, revoked: row.revoked }));
      const tests = testRes.rows.map((row) => ({
        id: row.id,
        projectId: row.project_id,
        revision: Number(row.revision),
        name: row.name,
        memoryRevisions: row.memory_revisions,
        ...(row.test_account_id ? { testAccountId: row.test_account_id } : {}),
      }));
      const runIds = [...new Set(
        memories
          .filter((m) => !m.projectId && m.provenance?.runId)
          .map((m) => m.provenance.runId),
      )];
      const provenanceRunProjects = {};
      if (runIds.length) {
        const runRes = await store.query(
          "SELECT run_id, project_id FROM qa_runs WHERE workspace_id=$1 AND run_id = ANY($2::text[])",
          [p.workspaceId, runIds],
        );
        for (const row of runRes.rows) provenanceRunProjects[row.run_id] = row.project_id;
      }
      return { memories, testAccounts, tests, provenanceRunProjects };
    },
    async listRuns(p) {
      await project(store, p);
      const { sql, params } = buildRunQuery(p, false);
      return (await store.query(sql, params)).rows.map((r) => r.snapshot);
    },
    async listRunSummaries(p) {
      await project(store, p);
      const { sql, params } = buildRunQuery(p, true);
      return (await store.query(sql, params)).rows.map((r) => ({
        workspaceId: p.workspaceId,
        projectId: p.projectId,
        runId: r.run_id,
        testId: r.test_id,
        testRevision: Number(r.test_revision),
        state: r.state,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        candidate: r.candidate,
        reportedSteps: Number(r.reported_steps),
        totalSteps: Number(r.total_steps),
      }));
    },
    admitRun: (p, body) => store.transaction((tx) => admit(tx, p, body, engines)),
    getRun: async (p) => (await getRun(store, p)).snapshot,
    async getRunEvents(p) {
      await getRun(store, p);
      return (await store.query("SELECT e.event FROM qa_events e JOIN qa_runs r USING(run_id) WHERE " + scopedRun + " AND e.sequence>$4 ORDER BY e.sequence", [...runScope(p), p.after ?? 0])).rows.map((r) => r.event);
    },
    requestCancellation: (p) => store.transaction((tx) => cancel(tx, p)),
    async getReceipt(p) {
      const { receipt } = await getRun(store, p);
      if (!receipt) throw new Problem(409, "receipt_pending", "This Run does not have a finalized receipt.");
      return receipt;
    },
    async getEvidence(p) {
      const params = [...runScope(p), p.evidenceId];
      const from = " FROM qa_evidence e JOIN qa_runs r USING(run_id) WHERE " + scopedRun + " AND e.evidence_id=$4";
      const row = await first(store, `
        SELECT octet_length(e.bytes) AS size, substring(e.bytes FROM 1 FOR 256) AS prefix,
          (SELECT item FROM jsonb_array_elements(r.snapshot->'evidence') AS item
           WHERE item->>'id'=e.evidence_id AND item->>'runId'=r.run_id
             AND item->>'attemptId'=r.attempt_id AND item->>'workspaceId'=r.workspace_id
             AND item->>'projectId'=r.project_id) AS metadata
      ` + from, params);
      if (!row?.metadata) throw notFound();
      const metadata = validateContract("Evidence", row.metadata);
      if (metadata.bytes !== row.size) throw new Error("Evidence length does not match the Run.");
      return {
        size: row.size, metadata, prefix: Buffer.from(row.prefix),
        async read(start, length) {
          const body = await first(store, "SELECT substring(e.bytes FROM $5::int FOR $6::int) AS bytes" + from, [...params, start + 1, length]);
          if (!body) throw notFound();
          return Buffer.from(body.bytes);
        },
      };
    },
    async resolveLocalRun(p) {
      const row = await first(store, "SELECT workspace_id,project_id FROM qa_runs WHERE run_id=$1" + (workspaceId ? " AND workspace_id=$2" : ""), workspaceId ? [p.runId, workspaceId] : [p.runId]);
      if (!row) throw notFound();
      return { workspaceId: row.workspace_id, projectId: row.project_id, runId: p.runId };
    },
    async previewTestStepHandoff(p, body = {}) {
      await project(store, p);
      const { rows } = await store.query(
        "SELECT DISTINCT ON (id) document FROM qa_tests WHERE " + belongs + " ORDER BY id,revision DESC",
        scopeOf(p),
      );
      const docs = rows.map((r) => r.document);
      const consumerDoc = body.testVersion
        ? (await first(store, "SELECT document FROM qa_tests WHERE " + belongs + " AND id=$3 AND revision=$4", [...scopeOf(p), p.testId, body.testVersion]))?.document
        : docs.find((d) => d.id === p.testId);
      if (!consumerDoc) throw notFound();
      const existingRow = await first(
        store,
        "SELECT status,mapping FROM qa_step_handoff_mappings WHERE " + belongs + " AND consumer_test_id=$3",
        [...scopeOf(p), p.testId],
      );
      const pinnedMapping = existingRow?.status === "active" ? existingRow.mapping : null;
      const snapshots = docs.map(toStepHandoffSnapshot);
      const consumerTest = toStepHandoffSnapshot(consumerDoc);
      const res = await resolveStepHandoff({
        consumerTest,
        authorizedTests: snapshots,
        pinnedMapping,
        requiredAccountRole: body.requiredAccountRole ?? null,
        allowExistingStateReuse: body.allowExistingStateReuse ?? true,
      });
      if (res.status === "RESOLVED" && res.mapping) {
        await store.query(
          `INSERT INTO qa_step_handoff_mappings(workspace_id,project_id,consumer_test_id,mapping_id,status,consumer_version,source_test_id,source_version,mapping,invalidated_reason)
           VALUES($1,$2,$3,$4,'active',$5,$6,$7,$8,NULL)
           ON CONFLICT(workspace_id,project_id,consumer_test_id)
           DO UPDATE SET mapping_id=excluded.mapping_id,status='active',consumer_version=excluded.consumer_version,
             source_test_id=excluded.source_test_id,source_version=excluded.source_version,
             mapping=excluded.mapping,invalidated_reason=NULL,updated_at=now()`,
          [
            p.workspaceId,
            p.projectId,
            p.testId,
            res.mapping.mappingId,
            res.mapping.consumerTestVersion,
            res.mapping.sourceTestId,
            res.mapping.sourceTestVersion,
            JSON.stringify(res.mapping),
          ],
        );
      } else if (existingRow?.status === "active") {
        await store.query(
          `UPDATE qa_step_handoff_mappings SET status='invalidated',invalidated_reason=$4,updated_at=now()
           WHERE ` + belongs + ` AND consumer_test_id=$3`,
          [...scopeOf(p), p.testId, res.summary],
        );
      }
      return {
        status: res.status,
        summary: res.summary,
        ...(res.mapping ? { mapping: res.mapping } : {}),
        ...(res.candidates ? { candidates: res.candidates } : {}),
      };
    },
    async listTestStepHandoffMappings(p) {
      await project(store, p);
      const row = await first(
        store,
        "SELECT mapping FROM qa_step_handoff_mappings WHERE " + belongs + " AND consumer_test_id=$3 AND status='active'",
        [...scopeOf(p), p.testId],
      );
      if (row?.mapping) return { items: [row.mapping] };
      const preview = await actions.previewTestStepHandoff(p, {});
      return { items: preview.mapping ? [preview.mapping] : [] };
    },
    async listProjectBugs(p) {
      const proj = await first(
        store,
        "SELECT workspace_id,id,document FROM qa_projects WHERE id=$1" + (workspaceId ? " AND workspace_id=$2" : "") + " LIMIT 1",
        workspaceId ? [p.projectId, workspaceId] : [p.projectId],
      );
      if (!proj) throw notFound();
      return listBugs(store, proj.workspace_id, proj.id, proj.document?.name, {
        stateGroup: p.stateGroup,
        category: p.category,
        severity: p.severity,
      });
    },
    async getProjectBug(p) {
      const proj = await first(
        store,
        "SELECT workspace_id,id FROM qa_projects WHERE id=$1" + (workspaceId ? " AND workspace_id=$2" : "") + " LIMIT 1",
        workspaceId ? [p.projectId, workspaceId] : [p.projectId],
      );
      if (!proj) throw notFound();
      const detail = await getBugDetail(store, proj.id, p.bugId);
      if (!detail) throw notFound();
      return detail;
    },
    async triageProjectBug(p, body) {
      const proj = await first(
        store,
        "SELECT workspace_id,id FROM qa_projects WHERE id=$1" + (workspaceId ? " AND workspace_id=$2" : "") + " LIMIT 1",
        workspaceId ? [p.projectId, workspaceId] : [p.projectId],
      );
      if (!proj) throw notFound();
      const updated = await triageBug(store, proj.id, p.bugId, body);
      if (!updated) throw notFound();
      return updated;
    },
    async dispatchProjectBugFix(p, _body = {}) {
      const proj = await first(
        store,
        "SELECT workspace_id,id FROM qa_projects WHERE id=$1" + (workspaceId ? " AND workspace_id=$2" : "") + " LIMIT 1",
        workspaceId ? [p.projectId, workspaceId] : [p.projectId],
      );
      if (!proj) throw notFound();
      const detail = await getBugDetail(store, proj.id, p.bugId);
      if (!detail) throw notFound();
      // Rung 0 local mode prepares an agent-ready BugEvidencePacket handoff; Cloud Temporal DraftFixPrWorkflow runs on platform.
      return {
        bug: detail.bug,
        fixJobId: null,
        workflowId: `local-handoff-${detail.bug.id}`,
        status: "LOCAL_HANDOFF_READY",
      };
    },
    async updateProjectBugSettings(p, body) {
      const proj = await first(
        store,
        "SELECT workspace_id,id,document FROM qa_projects WHERE id=$1" + (workspaceId ? " AND workspace_id=$2" : "") + " LIMIT 1",
        workspaceId ? [p.projectId, workspaceId] : [p.projectId],
      );
      if (!proj) throw notFound();
      await ensureProjectBugSettings(store, proj.workspace_id, proj.id, proj.document?.name);
      await store.query(
        `UPDATE qa_project_bug_counters
         SET continue_on_assertion_failure=$3, auto_fix_p0_p1_pr_regressions=$4
         WHERE workspace_id=$1 AND project_id=$2`,
        [proj.workspace_id, proj.id, Boolean(body.continueOnAssertionFailure), Boolean(body.autoFixP0P1PrRegressions)],
      );
      return {
        continueOnAssertionFailure: Boolean(body.continueOnAssertionFailure),
        autoFixP0P1PrRegressions: Boolean(body.autoFixP0P1PrRegressions),
      };
    },
  };
  return actions;
}
