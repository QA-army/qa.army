// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { randomBytes } from "node:crypto";
import { validateContract } from "@qa-army/contracts";

export class BugInputError extends Error {
  constructor(message, code = "invalid_request", status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function deriveBugPrefix(projectName, projectId) {
  const words = String(projectName || "")
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) {
    const acronym = words.map((w) => w[0]).join("").slice(0, 5);
    if (acronym.length >= 2) return acronym;
  }
  const single = (words[0] || String(projectId || "BUG").replace(/[^A-Za-z0-9]/g, "").toUpperCase()).slice(0, 4);
  return single.length >= 2 ? single : "BUG";
}

function rowToBug(row) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    projectKey: row.project_key,
    fingerprint: row.fingerprint,
    kind: row.kind,
    category: row.category,
    severity: row.severity,
    title: row.title,
    summary: row.summary ?? null,
    stateGroup: row.state_group,
    ignoreReason: row.ignore_reason ?? null,
    snoozedUntil: row.snoozed_until ? new Date(row.snoozed_until).toISOString() : null,
    duplicateOfBugId: row.duplicate_of_bug_id ?? null,
    source: row.source,
    prNumber: row.pr_number ?? null,
    testId: row.test_id ?? null,
    assertionStepId: row.assertion_step_id ?? null,
    firstSeenRunId: row.first_seen_run_id ?? null,
    lastSeenRunId: row.last_seen_run_id ?? null,
    occurrencesCount: Number(row.occurrences_count),
    regressedCount: Number(row.regressed_count),
    latestEvidence: row.latest_evidence,
    activeFixJobId: row.active_fix_job_id ?? null,
    draftPrNumber: row.draft_pr_number ?? null,
    draftPrUrl: row.draft_pr_url ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function ensureProjectBugSettings(db, workspaceId, projectId, projectName) {
  const existing = (
    await db.query(
      "SELECT bug_prefix, next_seq, continue_on_assertion_failure, auto_fix_p0_p1_pr_regressions FROM qa_project_bug_counters WHERE workspace_id=$1 AND project_id=$2",
      [workspaceId, projectId],
    )
  ).rows[0];
  if (existing) return existing;
  const prefix = deriveBugPrefix(projectName, projectId);
  await db.query(
    `INSERT INTO qa_project_bug_counters(workspace_id, project_id, bug_prefix, next_seq, continue_on_assertion_failure, auto_fix_p0_p1_pr_regressions)
     VALUES ($1,$2,$3,1,false,false) ON CONFLICT DO NOTHING`,
    [workspaceId, projectId, prefix],
  );
  return (
    await db.query(
      "SELECT bug_prefix, next_seq, continue_on_assertion_failure, auto_fix_p0_p1_pr_regressions FROM qa_project_bug_counters WHERE workspace_id=$1 AND project_id=$2",
      [workspaceId, projectId],
    )
  ).rows[0];
}

async function ingestBugCandidatesTx(
  db,
  { workspaceId, projectId, projectName = "", runId, attempt = 1, prNumber = null, commitSha = null, testId = null, source = "MAIN_RUN", candidates = [] },
) {
  await ensureProjectBugSettings(db, workspaceId, projectId, projectName);
  // Serialize ingestion per (workspace_id, project_id) before the initial SELECTs so concurrent Runs
  // reporting the same new bug fingerprint never race into duplicate inserts or 23505 aborts.
  await db.query(
    "SELECT 1 FROM qa_project_bug_counters WHERE workspace_id=$1 AND project_id=$2 FOR UPDATE",
    [workspaceId, projectId],
  );
  const ingested = [];

  for (const rawPacket of candidates) {
    const packet = validateContract("BugEvidencePacket", rawPacket);
    const active = (
      await db.query(
        "SELECT * FROM qa_project_bugs WHERE workspace_id=$1 AND project_id=$2 AND fingerprint=$3 AND state_group NOT IN ('RESOLVED','IGNORED') LIMIT 1",
        [workspaceId, projectId, packet.fingerprint],
      )
    ).rows[0];

    if (active) {
      const updated = (
        await db.query(
          `UPDATE qa_project_bugs
           SET occurrences_count=occurrences_count+1, last_seen_run_id=$4, latest_evidence=$5, pr_number=COALESCE($6,pr_number), updated_at=now()
           WHERE id=$1 AND workspace_id=$2 AND project_id=$3 RETURNING *`,
          [active.id, workspaceId, projectId, runId, JSON.stringify(packet), prNumber],
        )
      ).rows[0];
      await db.query(
        `INSERT INTO qa_project_bug_occurrences(id,bug_id,run_id,attempt,pr_number,commit_sha,evidence) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [`bgo_${randomBytes(16).toString("hex")}`, active.id, runId, attempt, prNumber, commitSha, JSON.stringify(packet)],
      );
      ingested.push(rowToBug(updated));
      continue;
    }

    const resolved = (
      await db.query(
        "SELECT * FROM qa_project_bugs WHERE workspace_id=$1 AND project_id=$2 AND fingerprint=$3 AND state_group='RESOLVED' ORDER BY updated_at DESC LIMIT 1",
        [workspaceId, projectId, packet.fingerprint],
      )
    ).rows[0];

    if (resolved) {
      const reopened = (
        await db.query(
          `UPDATE qa_project_bugs
           SET state_group='OPEN', regressed_count=regressed_count+1, occurrences_count=occurrences_count+1,
               last_seen_run_id=$4, latest_evidence=$5, pr_number=COALESCE($6,pr_number), updated_at=now()
           WHERE id=$1 AND workspace_id=$2 AND project_id=$3 RETURNING *`,
          [resolved.id, workspaceId, projectId, runId, JSON.stringify(packet), prNumber],
        )
      ).rows[0];
      await db.query(
        `INSERT INTO qa_project_bug_occurrences(id,bug_id,run_id,attempt,pr_number,commit_sha,evidence) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [`bgo_${randomBytes(16).toString("hex")}`, resolved.id, runId, attempt, prNumber, commitSha, JSON.stringify(packet)],
      );
      ingested.push(rowToBug(reopened));
      continue;
    }

    const ignored = (
      await db.query(
        "SELECT * FROM qa_project_bugs WHERE workspace_id=$1 AND project_id=$2 AND fingerprint=$3 AND state_group='IGNORED' ORDER BY updated_at DESC LIMIT 1",
        [workspaceId, projectId, packet.fingerprint],
      )
    ).rows[0];

    if (ignored) {
      const updated = (
        await db.query(
          `UPDATE qa_project_bugs
           SET occurrences_count=occurrences_count+1, last_seen_run_id=$4, latest_evidence=$5, pr_number=COALESCE($6,pr_number), updated_at=now()
           WHERE id=$1 AND workspace_id=$2 AND project_id=$3 RETURNING *`,
          [ignored.id, workspaceId, projectId, runId, JSON.stringify(packet), prNumber],
        )
      ).rows[0];
      await db.query(
        `INSERT INTO qa_project_bug_occurrences(id,bug_id,run_id,attempt,pr_number,commit_sha,evidence) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [`bgo_${randomBytes(16).toString("hex")}`, ignored.id, runId, attempt, prNumber, commitSha, JSON.stringify(packet)],
      );
      ingested.push(rowToBug(updated));
      continue;
    }

    const seqRow = (
      await db.query(
        `UPDATE qa_project_bug_counters SET next_seq=next_seq+1 WHERE workspace_id=$1 AND project_id=$2 RETURNING bug_prefix, next_seq-1 AS seq`,
        [workspaceId, projectId],
      )
    ).rows[0];
    const bugId = `bug_${randomBytes(16).toString("hex")}`;
    const projectKey = `${seqRow.bug_prefix}-${seqRow.seq}`;
    const initialState = packet.kind === "ASSERTION_FAILED" ? "OPEN" : "TRIAGE";
    let row = (
      await db.query(
        `INSERT INTO qa_project_bugs(
          id, workspace_id, project_id, project_key, fingerprint, kind, category, severity, title, summary,
          state_group, source, pr_number, test_id, assertion_step_id, first_seen_run_id, last_seen_run_id, latest_evidence
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        ON CONFLICT (workspace_id, project_id, fingerprint) WHERE state_group NOT IN ('RESOLVED', 'IGNORED') DO NOTHING
        RETURNING *`,
        [
          bugId, workspaceId, projectId, projectKey, packet.fingerprint, packet.kind, packet.category, packet.severity,
          packet.title, packet.summary ?? null, initialState, source, prNumber, testId, packet.stepId ?? null,
          runId, runId, JSON.stringify(packet),
        ],
      )
    ).rows[0];
    if (!row) {
      const winner = (
        await db.query(
          "SELECT * FROM qa_project_bugs WHERE workspace_id=$1 AND project_id=$2 AND fingerprint=$3 AND state_group NOT IN ('RESOLVED','IGNORED') LIMIT 1",
          [workspaceId, projectId, packet.fingerprint],
        )
      ).rows[0];
      row = (
        await db.query(
          `UPDATE qa_project_bugs
           SET occurrences_count=occurrences_count+1, last_seen_run_id=$4, latest_evidence=$5, pr_number=COALESCE($6,pr_number), updated_at=now()
           WHERE id=$1 AND workspace_id=$2 AND project_id=$3 RETURNING *`,
          [winner.id, workspaceId, projectId, runId, JSON.stringify(packet), prNumber],
        )
      ).rows[0];
    }
    await db.query(
      `INSERT INTO qa_project_bug_occurrences(id,bug_id,run_id,attempt,pr_number,commit_sha,evidence) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [`bgo_${randomBytes(16).toString("hex")}`, row.id, runId, attempt, prNumber, commitSha, JSON.stringify(packet)],
    );
    ingested.push(rowToBug(row));
  }
  return ingested;
}

export async function ingestBugCandidates(db, input) {
  if (!Array.isArray(input?.candidates) || input.candidates.length === 0) return [];
  if (typeof db.transaction === "function") {
    return db.transaction((tx) => ingestBugCandidatesTx(tx, input));
  }
  return ingestBugCandidatesTx(db, input);
}

export async function listBugs(db, workspaceId, projectId, projectName, filters = {}) {
  const settings = await ensureProjectBugSettings(db, workspaceId, projectId, projectName);
  const rows = (
    await db.query(
      `SELECT * FROM qa_project_bugs WHERE workspace_id=$1 AND project_id=$2 ORDER BY
       CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END, updated_at DESC`,
      [workspaceId, projectId],
    )
  ).rows.map(rowToBug);

  const counts = { triage: 0, open: 0, fixing: 0, draftPr: 0, resolved: 0, ignored: 0 };
  for (const b of rows) {
    if (b.stateGroup === "TRIAGE") counts.triage++;
    else if (b.stateGroup === "OPEN") counts.open++;
    else if (b.stateGroup === "FIXING") counts.fixing++;
    else if (b.stateGroup === "DRAFT_PR") counts.draftPr++;
    else if (b.stateGroup === "RESOLVED") counts.resolved++;
    else if (b.stateGroup === "IGNORED") counts.ignored++;
  }
  const items = rows.filter((b) => {
    if (filters.stateGroup && b.stateGroup !== filters.stateGroup) return false;
    if (filters.category && b.category !== filters.category) return false;
    if (filters.severity && b.severity !== filters.severity) return false;
    return true;
  });
  return {
    items,
    counts,
    settings: {
      continueOnAssertionFailure: Boolean(settings.continue_on_assertion_failure),
      autoFixP0P1PrRegressions: Boolean(settings.auto_fix_p0_p1_pr_regressions),
    },
  };
}

export async function getBugDetail(db, workspaceId, projectId, bugIdOrKey) {
  const bugRow = (
    await db.query(
      "SELECT * FROM qa_project_bugs WHERE workspace_id=$1 AND project_id=$2 AND (id=$3 OR project_key=$3) LIMIT 1",
      [workspaceId, projectId, bugIdOrKey],
    )
  ).rows[0];
  if (!bugRow) return null;
  const occRows = (
    await db.query("SELECT * FROM qa_project_bug_occurrences WHERE bug_id=$1 ORDER BY observed_at DESC LIMIT 25", [bugRow.id])
  ).rows;
  return {
    bug: rowToBug(bugRow),
    occurrences: occRows.map((o) => ({
      id: o.id,
      bugId: o.bug_id,
      runId: o.run_id ?? null,
      attempt: o.attempt ?? null,
      prNumber: o.pr_number ?? null,
      commitSha: o.commit_sha ?? null,
      observedAt: new Date(o.observed_at).toISOString(),
      evidence: o.evidence,
    })),
  };
}

export async function triageBug(db, workspaceId, projectId, bugIdOrKey, input) {
  const existing = (
    await db.query(
      "SELECT * FROM qa_project_bugs WHERE workspace_id=$1 AND project_id=$2 AND (id=$3 OR project_key=$3) LIMIT 1",
      [workspaceId, projectId, bugIdOrKey],
    )
  ).rows[0];
  if (!existing) return null;

  let nextState = existing.state_group;
  let ignoreReason = existing.ignore_reason;
  let snoozedUntil = existing.snoozed_until;
  let duplicateOf = existing.duplicate_of_bug_id;

  switch (input.action) {
    case "accept":
    case "reopen":
      nextState = "OPEN";
      ignoreReason = null;
      snoozedUntil = null;
      duplicateOf = null;
      break;
    case "ignore":
      nextState = "IGNORED";
      ignoreReason = "WONT_FIX";
      break;
    case "snooze":
      nextState = "IGNORED";
      ignoreReason = "SNOOZED";
      snoozedUntil = input.snoozedUntil || new Date(Date.now() + 7 * 86_400_000).toISOString();
      break;
    case "mark_duplicate": {
      nextState = "IGNORED";
      ignoreReason = "DUPLICATE";
      const rawTarget = typeof input.duplicateOfBugId === "string" ? input.duplicateOfBugId.trim() : "";
      if (!rawTarget) {
        duplicateOf = null;
      } else {
        const target = (
          await db.query(
            "SELECT id FROM qa_project_bugs WHERE workspace_id=$1 AND project_id=$2 AND (id=$3 OR upper(project_key)=upper($3)) LIMIT 1",
            [workspaceId, projectId, rawTarget],
          )
        ).rows[0];
        if (!target) {
          throw new BugInputError(`Duplicate target bug "${rawTarget}" was not found in this Project.`);
        }
        if (target.id === existing.id) {
          throw new BugInputError("A bug cannot be marked as a duplicate of itself.");
        }
        duplicateOf = target.id;
      }
      break;
    }
    case "resolve":
      nextState = "RESOLVED";
      ignoreReason = null;
      break;
  }

  const updated = (
    await db.query(
      `UPDATE qa_project_bugs SET state_group=$4, ignore_reason=$5, snoozed_until=$6, duplicate_of_bug_id=$7,
       severity=COALESCE($8, severity), updated_at=now() WHERE id=$1 AND workspace_id=$2 AND project_id=$3 RETURNING *`,
      [existing.id, workspaceId, projectId, nextState, ignoreReason, snoozedUntil, duplicateOf, input.severity ?? null],
    )
  ).rows[0];
  return rowToBug(updated);
}
