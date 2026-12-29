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
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);
DO $$
DECLARE pk_name text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'qa_memory'::regclass AND contype = 'p'
  ) THEN
    SELECT conname INTO pk_name FROM pg_constraint WHERE conrelid = 'qa_memory'::regclass AND contype = 'p';
    IF pk_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE qa_memory DROP CONSTRAINT %I', pk_name);
    END IF;
  END IF;
  ALTER TABLE qa_memory ALTER COLUMN project_id DROP NOT NULL;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS qa_memory_scope_uidx ON qa_memory (workspace_id, COALESCE(project_id, ''), id, revision);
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
CREATE INDEX IF NOT EXISTS qa_runs_project_created_idx
  ON qa_runs (workspace_id, project_id, (snapshot->>'createdAt') DESC, run_id ASC);
CREATE INDEX IF NOT EXISTS qa_runs_project_test_created_idx
  ON qa_runs (workspace_id, project_id, (snapshot->'admission'->>'testId'), (snapshot->>'createdAt') DESC, run_id ASC);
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
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);
DO $$
DECLARE pk_name text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'qa_test_accounts'::regclass AND contype = 'p'
  ) THEN
    SELECT conname INTO pk_name FROM pg_constraint WHERE conrelid = 'qa_test_accounts'::regclass AND contype = 'p';
    IF pk_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE qa_test_accounts DROP CONSTRAINT %I', pk_name);
    END IF;
  END IF;
  ALTER TABLE qa_test_accounts ALTER COLUMN project_id DROP NOT NULL;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS qa_test_accounts_scope_uidx ON qa_test_accounts (workspace_id, COALESCE(project_id, ''), id);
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

CREATE TABLE IF NOT EXISTS qa_step_handoff_mappings (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  consumer_test_id text NOT NULL,
  mapping_id text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  consumer_version bigint NOT NULL CHECK (consumer_version > 0),
  source_test_id text NOT NULL,
  source_version bigint NOT NULL CHECK (source_version > 0),
  mapping jsonb NOT NULL,
  invalidated_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, project_id, consumer_test_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);

CREATE TABLE IF NOT EXISTS qa_run_handoff_ledger (
  run_id text NOT NULL REFERENCES qa_runs(run_id),
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  mapping_id text,
  mode text NOT NULL,
  creation_intent_id text NOT NULL UNIQUE,
  provisional_entity_type text,
  provisional_entity_id text,
  ownership_confirmed_at timestamptz,
  verified_outputs jsonb,
  continuation_token text UNIQUE,
  continuation_dispatched_count integer NOT NULL DEFAULT 0,
  cleanup_owner_run_id text NOT NULL,
  cleanup_status text NOT NULL DEFAULT 'PENDING',
  cleanup_completed_at timestamptz,
  cleanup_error text,
  receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, attempt_no)
);

CREATE TABLE IF NOT EXISTS qa_project_bug_counters (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  bug_prefix text NOT NULL,
  next_seq integer NOT NULL DEFAULT 1,
  continue_on_assertion_failure boolean NOT NULL DEFAULT false,
  auto_fix_p0_p1_pr_regressions boolean NOT NULL DEFAULT false,
  PRIMARY KEY (workspace_id, project_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);

CREATE TABLE IF NOT EXISTS qa_project_bugs (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  project_key text NOT NULL,
  fingerprint text NOT NULL,
  kind text NOT NULL,
  category text NOT NULL,
  severity text NOT NULL,
  title text NOT NULL,
  summary text,
  state_group text NOT NULL,
  ignore_reason text,
  snoozed_until timestamptz,
  duplicate_of_bug_id text REFERENCES qa_project_bugs(id),
  source text NOT NULL,
  pr_number integer,
  test_id text,
  assertion_step_id text,
  first_seen_run_id text,
  last_seen_run_id text,
  occurrences_count integer NOT NULL DEFAULT 1,
  regressed_count integer NOT NULL DEFAULT 0,
  latest_evidence jsonb NOT NULL,
  active_fix_job_id text,
  draft_pr_number integer,
  draft_pr_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, project_id, project_key),
  FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id)
);

DO $$
DECLARE c_name text;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'qa_project_bugs'::regclass
    AND contype = 'u'
    AND array_length(conkey, 1) = 2;
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE qa_project_bugs DROP CONSTRAINT %I', c_name);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'qa_project_bugs'::regclass
      AND contype = 'u'
      AND array_length(conkey, 1) = 3
  ) THEN
    ALTER TABLE qa_project_bugs ADD CONSTRAINT qa_project_bugs_workspace_project_key_uidx UNIQUE (workspace_id, project_id, project_key);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE tablename = 'qa_project_bugs'
      AND indexname = 'qa_project_bugs_active_fp_uidx'
      AND indexdef NOT LIKE '%workspace_id%'
  ) THEN
    DROP INDEX qa_project_bugs_active_fp_uidx;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE tablename = 'qa_project_bugs'
      AND indexname = 'qa_project_bugs_proj_fp_state_idx'
      AND indexdef NOT LIKE '%workspace_id%'
  ) THEN
    DROP INDEX qa_project_bugs_proj_fp_state_idx;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS qa_project_bugs_active_fp_uidx
  ON qa_project_bugs (workspace_id, project_id, fingerprint)
  WHERE state_group NOT IN ('RESOLVED', 'IGNORED');

CREATE INDEX IF NOT EXISTS qa_project_bugs_proj_fp_state_idx
  ON qa_project_bugs (workspace_id, project_id, fingerprint, state_group, updated_at DESC);

CREATE TABLE IF NOT EXISTS qa_project_bug_occurrences (
  id text PRIMARY KEY,
  bug_id text NOT NULL REFERENCES qa_project_bugs(id) ON DELETE CASCADE,
  run_id text,
  attempt integer,
  pr_number integer,
  commit_sha text,
  observed_at timestamptz NOT NULL DEFAULT now(),
  evidence jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS qa_project_bug_occurrences_bug_obs_idx
  ON qa_project_bug_occurrences (bug_id, observed_at DESC);
