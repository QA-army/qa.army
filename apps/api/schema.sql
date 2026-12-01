-- SPDX-License-Identifier: MIT
-- Copyright (c) 2026 QA.army
CREATE TABLE IF NOT EXISTS qa_workspaces (
  id text PRIMARY KEY,
  document jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS qa_projects (
  workspace_id text REFERENCES qa_workspaces(id),
  id text NOT NULL,
  document jsonb NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE TABLE IF NOT EXISTS qa_tests (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  document jsonb NOT NULL,
  PRIMARY KEY (workspace_id, project_id, id, revision),
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);
CREATE TABLE IF NOT EXISTS qa_memory (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  document jsonb NOT NULL,
  PRIMARY KEY (workspace_id, project_id, id, revision),
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);
CREATE TABLE IF NOT EXISTS qa_runs (
  run_id text PRIMARY KEY,
  attempt_id text NOT NULL UNIQUE,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  idempotency_key text NOT NULL,
  fingerprint text NOT NULL,
  snapshot jsonb NOT NULL,
  cancel_requested boolean NOT NULL DEFAULT false,
  receipt jsonb,
  UNIQUE(workspace_id, project_id, idempotency_key),
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);
-- A completed adapter outcome survives worker interruption before receipt finalization.
ALTER TABLE qa_runs ADD COLUMN IF NOT EXISTS outcome jsonb;
CREATE TABLE IF NOT EXISTS qa_events (
  run_id text REFERENCES qa_runs(run_id),
  sequence bigint NOT NULL CHECK (sequence > 0),
  event jsonb NOT NULL,
  PRIMARY KEY(run_id, sequence)
);
CREATE TABLE IF NOT EXISTS qa_dispatch (
  run_id text PRIMARY KEY REFERENCES qa_runs(run_id),
  dispatched boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS qa_dispatch_pending ON qa_dispatch(run_id) WHERE NOT dispatched;
CREATE TABLE IF NOT EXISTS qa_evidence (
  run_id text REFERENCES qa_runs(run_id),
  evidence_id text NOT NULL,
  bytes bytea NOT NULL,
  PRIMARY KEY(run_id, evidence_id)
);
-- The worker alone resolves password material. Account metadata and origin are immutable.
CREATE TABLE IF NOT EXISTS qa_test_accounts (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL,
  document jsonb NOT NULL,
  revoked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);
