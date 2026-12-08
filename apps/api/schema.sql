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
  workspace_id text NOT NULL REFERENCES qa_workspaces(id),
  project_id text,
  id text NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  document jsonb NOT NULL,
  PRIMARY KEY (workspace_id, id, revision),
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);
DO $$
DECLARE pk_name text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary
    WHERE c.relname = 'qa_memory' AND a.attname = 'project_id' AND a.attnum = ANY(i.indkey)
  ) THEN
    SELECT conname INTO pk_name FROM pg_constraint WHERE conrelid = 'qa_memory'::regclass AND contype = 'p';
    IF pk_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE qa_memory DROP CONSTRAINT %I', pk_name);
    END IF;
    ALTER TABLE qa_memory ALTER COLUMN project_id DROP NOT NULL;
    ALTER TABLE qa_memory ADD PRIMARY KEY (workspace_id, id, revision);
  ELSE
    ALTER TABLE qa_memory ALTER COLUMN project_id DROP NOT NULL;
  END IF;
END $$;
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
  workspace_id text NOT NULL REFERENCES qa_workspaces(id),
  project_id text,
  id text NOT NULL,
  document jsonb NOT NULL,
  revoked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);
DO $$
DECLARE pk_name text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary
    WHERE c.relname = 'qa_test_accounts' AND a.attname = 'project_id' AND a.attnum = ANY(i.indkey)
  ) THEN
    SELECT conname INTO pk_name FROM pg_constraint WHERE conrelid = 'qa_test_accounts'::regclass AND contype = 'p';
    IF pk_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE qa_test_accounts DROP CONSTRAINT %I', pk_name);
    END IF;
    ALTER TABLE qa_test_accounts ALTER COLUMN project_id DROP NOT NULL;
    ALTER TABLE qa_test_accounts ADD PRIMARY KEY (workspace_id, id);
  ELSE
    ALTER TABLE qa_test_accounts ALTER COLUMN project_id DROP NOT NULL;
  END IF;
END $$;
-- Group membership follows a saved Test across its immutable revisions.
CREATE TABLE IF NOT EXISTS qa_test_groups (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL,
  name text NOT NULL,
  description text,
  is_default boolean NOT NULL DEFAULT false,
  PRIMARY KEY(workspace_id, project_id, id),
  FOREIGN KEY(workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS qa_one_default_group ON qa_test_groups(workspace_id, project_id) WHERE is_default;
CREATE TABLE IF NOT EXISTS qa_test_group_memberships (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  test_id text NOT NULL,
  group_id text NOT NULL,
  PRIMARY KEY(workspace_id, project_id, test_id),
  FOREIGN KEY(workspace_id, project_id, group_id) REFERENCES qa_test_groups(workspace_id, project_id, id)
);
ALTER TABLE qa_test_group_memberships ADD COLUMN IF NOT EXISTS membership_revision integer NOT NULL DEFAULT 1 CHECK (membership_revision > 0);
-- Upgrade an existing store without changing Test revisions, Run snapshots or receipts.
INSERT INTO qa_test_groups(workspace_id,project_id,id,name,is_default)
SELECT workspace_id,id,'tgr_' || replace(gen_random_uuid()::text,'-',''),'Default',true FROM qa_projects p
WHERE NOT EXISTS(SELECT 1 FROM qa_test_groups g WHERE g.workspace_id=p.workspace_id AND g.project_id=p.id AND g.is_default)
ON CONFLICT DO NOTHING;
INSERT INTO qa_test_group_memberships(workspace_id,project_id,test_id,group_id)
SELECT DISTINCT t.workspace_id,t.project_id,t.id,g.id FROM qa_tests t
JOIN qa_test_groups g ON g.workspace_id=t.workspace_id AND g.project_id=t.project_id AND g.is_default
WHERE NOT EXISTS(SELECT 1 FROM qa_test_group_memberships m WHERE m.workspace_id=t.workspace_id AND m.project_id=t.project_id AND m.test_id=t.id)
ON CONFLICT DO NOTHING;
