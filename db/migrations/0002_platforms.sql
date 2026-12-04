-- MyPlatforms: project intelligence, evidence-based progress, findings, activity
-- and per-account monitoring preferences.
--
-- GitHub remains the source of truth. These tables store what Sentinel observed,
-- when it observed it, and the findings it derived. No tokens, plan bodies or
-- environment values are stored.

CREATE TABLE IF NOT EXISTS project_snapshots (
  repository_github_id text PRIMARY KEY REFERENCES repositories (github_id) ON DELETE CASCADE,
  health text NOT NULL,
  plan_tasks_total integer NOT NULL DEFAULT 0 CHECK (plan_tasks_total >= 0),
  plan_tasks_done integer NOT NULL DEFAULT 0 CHECK (plan_tasks_done >= 0),
  tasks_implemented integer NOT NULL DEFAULT 0 CHECK (tasks_implemented >= 0),
  findings_open integer NOT NULL DEFAULT 0 CHECK (findings_open >= 0),
  critical_findings integer NOT NULL DEFAULT 0 CHECK (critical_findings >= 0),
  high_findings integer NOT NULL DEFAULT 0 CHECK (high_findings >= 0),
  limitations integer NOT NULL DEFAULT 0 CHECK (limitations >= 0),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  captured_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_snapshots_health CHECK (
    health IN ('healthy', 'needs_attention', 'failing', 'in_development', 'waiting_on_action', 'unknown')
  ),
  CONSTRAINT project_snapshots_payload_object CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX IF NOT EXISTS project_snapshots_health_idx ON project_snapshots (health, captured_at DESC);

CREATE TABLE IF NOT EXISTS project_documents (
  repository_github_id text NOT NULL REFERENCES repositories (github_id) ON DELETE CASCADE,
  path text NOT NULL,
  kind text NOT NULL,
  sha text,
  size integer,
  total_tasks integer NOT NULL DEFAULT 0 CHECK (total_tasks >= 0),
  done_tasks integer NOT NULL DEFAULT 0 CHECK (done_tasks >= 0),
  reading text NOT NULL DEFAULT 'metadata_only',
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repository_github_id, path),
  CONSTRAINT project_documents_kind CHECK (kind IN ('plan', 'roadmap', 'spec', 'readme', 'changelog', 'checklist', 'other')),
  CONSTRAINT project_documents_reading CHECK (reading IN ('read', 'metadata_only', 'unreadable')),
  CONSTRAINT project_documents_done_within_total CHECK (done_tasks <= total_tasks)
);

CREATE TABLE IF NOT EXISTS project_findings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repository_github_id text NOT NULL REFERENCES repositories (github_id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  category text NOT NULL,
  severity text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  title text NOT NULL,
  detail text NOT NULL,
  recommendation text NOT NULL,
  evidence_url text,
  commit_sha text,
  file_path text,
  first_detected_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (repository_github_id, fingerprint),
  CONSTRAINT project_findings_severity CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  CONSTRAINT project_findings_status CHECK (status IN ('open', 'resolved'))
);

CREATE INDEX IF NOT EXISTS project_findings_open_idx
  ON project_findings (repository_github_id, status, severity);

CREATE TABLE IF NOT EXISTS project_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repository_github_id text NOT NULL REFERENCES repositories (github_id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  url text NOT NULL,
  meta text,
  occurred_at timestamptz NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repository_github_id, fingerprint)
);

CREATE INDEX IF NOT EXISTS project_activity_recent_idx
  ON project_activity (repository_github_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS monitoring_settings (
  account_github_id text PRIMARY KEY REFERENCES github_accounts (github_id) ON DELETE CASCADE,
  interval_minutes integer NOT NULL DEFAULT 15 CHECK (interval_minutes BETWEEN 5 AND 1440),
  notifications_enabled boolean NOT NULL DEFAULT true,
  notify_critical boolean NOT NULL DEFAULT true,
  notify_high boolean NOT NULL DEFAULT true,
  notify_plan_changes boolean NOT NULL DEFAULT true,
  notify_deployments boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
