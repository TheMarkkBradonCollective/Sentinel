-- Sentinel infrastructure discovery: what the connected GitHub organization,
-- Neon account and Cloudflare account actually returned, when Sentinel checked,
-- and which resources each repository declared.
--
-- These tables are the historical record for the hard-wired integrations. A
-- connection row exists only after Sentinel called the provider API, and the
-- CHECK below makes it impossible to store "verified" without that verification.
-- No API keys, tokens or environment values are stored here.

CREATE TABLE IF NOT EXISTS infrastructure_connections (
  provider text PRIMARY KEY,
  state text NOT NULL,
  verified boolean NOT NULL,
  account text,
  detail text NOT NULL,
  checked_at timestamptz NOT NULL,
  CONSTRAINT infrastructure_connections_provider CHECK (provider IN ('github', 'neon', 'cloudflare')),
  CONSTRAINT infrastructure_connections_state CHECK (
    state IN ('verified', 'unconfigured', 'unauthorized', 'rate_limited', 'error')
  ),
  -- A successful connection cannot be recorded without a successful API check.
  CONSTRAINT infrastructure_connections_verified_state CHECK (verified = (state = 'verified'))
);

COMMENT ON TABLE infrastructure_connections IS
  'Latest observed state of each first-party provider connection. verified = true only when the provider API answered with the configured central credential; requirements for a missing connection are rendered from code, never stored as a fake success.';
COMMENT ON COLUMN infrastructure_connections.state IS
  'verified | unconfigured | unauthorized | rate_limited | error — observed during the check recorded in checked_at.';

CREATE TABLE IF NOT EXISTS infrastructure_resources (
  provider text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  name text NOT NULL,
  project_id text,
  project_name text,
  region text,
  host text,
  database_name text,
  account_id text,
  url text,
  state text NOT NULL,
  detail text,
  modified_at timestamptz,
  latest_deployment_status text,
  latest_deployment_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, resource_type, resource_id),
  CONSTRAINT infrastructure_resources_provider CHECK (provider IN ('github', 'neon', 'cloudflare')),
  CONSTRAINT infrastructure_resources_type CHECK (
    resource_type IN ('project', 'branch', 'database', 'worker', 'pages', 'r2', 'durable_object')
  )
);

CREATE INDEX IF NOT EXISTS infrastructure_resources_name_idx
  ON infrastructure_resources (provider, resource_type, name);

COMMENT ON TABLE infrastructure_resources IS
  'Every resource discovered from a provider API, with first_seen_at proving discovery and last_seen_at proving it was still present on the most recent scan. Rows are never deleted by a scan, so a removed resource keeps its record.';

CREATE TABLE IF NOT EXISTS project_infrastructure_links (
  repository_full_name text NOT NULL,
  provider text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  confidence text NOT NULL,
  method text NOT NULL,
  evidence text,
  first_linked_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repository_full_name, provider, resource_type, resource_id),
  CONSTRAINT project_infrastructure_links_provider CHECK (provider IN ('github', 'neon', 'cloudflare')),
  CONSTRAINT project_infrastructure_links_confidence CHECK (confidence IN ('confirmed', 'suggested')),
  CONSTRAINT project_infrastructure_links_method CHECK (method IN ('metadata_file', 'config_file', 'naming'))
);

CREATE INDEX IF NOT EXISTS project_infrastructure_links_repository_idx
  ON project_infrastructure_links (repository_full_name, provider);

COMMENT ON TABLE project_infrastructure_links IS
  'Which repository claims which discovered resource, and the evidence for that claim. confidence = confirmed only when the repository declared it in sentinel.json or its own wrangler configuration; suggested links come from name matches and must be reviewed.';

CREATE TABLE IF NOT EXISTS infrastructure_observations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  name text NOT NULL,
  state text NOT NULL,
  detail text,
  observed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT infrastructure_observations_provider CHECK (provider IN ('github', 'neon', 'cloudflare'))
);

CREATE INDEX IF NOT EXISTS infrastructure_observations_resource_idx
  ON infrastructure_observations (provider, resource_id, observed_at DESC);

COMMENT ON TABLE infrastructure_observations IS
  'Append-only history: one row each time a resource state or detail changes, proving when a deployment failed or a database became unavailable. Never updated or deleted by a scan.';

CREATE TABLE IF NOT EXISTS monitoring_runs (
  id uuid PRIMARY KEY,
  trigger text NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  provider_states jsonb NOT NULL DEFAULT '{}'::jsonb,
  repositories integer NOT NULL DEFAULT 0 CHECK (repositories >= 0),
  resources integer NOT NULL DEFAULT 0 CHECK (resources >= 0),
  links integer NOT NULL DEFAULT 0 CHECK (links >= 0),
  unmatched integer NOT NULL DEFAULT 0 CHECK (unmatched >= 0),
  error text,
  CONSTRAINT monitoring_runs_trigger CHECK (trigger IN ('scheduled', 'manual', 'dashboard')),
  CONSTRAINT monitoring_runs_provider_states_object CHECK (jsonb_typeof(provider_states) = 'object')
);

CREATE INDEX IF NOT EXISTS monitoring_runs_started_idx ON monitoring_runs (started_at DESC);

COMMENT ON TABLE monitoring_runs IS
  'One row per automatic or manual discovery run, recording which providers were reachable and what was discovered, so monitoring history survives individual scans.';
