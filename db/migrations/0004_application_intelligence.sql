-- Application intelligence: website checks, real user counts reported by each
-- application's own metrics endpoint, database and Cloudflare usage samples,
-- the latest combined health snapshot, manual resource mappings and incident
-- transitions.
--
-- Every row is an observation with a timestamp. Aggregate counts only: there is
-- no per-user row, no email address and no credential in this schema.

CREATE TABLE IF NOT EXISTS website_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application text NOT NULL,
  url text NOT NULL,
  ok boolean NOT NULL,
  http_status integer,
  response_ms integer,
  error text,
  checked_at timestamptz NOT NULL,
  CONSTRAINT website_checks_http_status CHECK (http_status IS NULL OR (http_status >= 100 AND http_status <= 599)),
  CONSTRAINT website_checks_response_ms CHECK (response_ms IS NULL OR response_ms >= 0)
);

CREATE INDEX IF NOT EXISTS website_checks_application_idx
  ON website_checks (application, checked_at DESC);

COMMENT ON TABLE website_checks IS
  'One row per HTTP check Sentinel actually performed. ok = false is a failed check, never a guess; response_ms is measured around the fetch. The rows are the uptime history.';

CREATE TABLE IF NOT EXISTS user_metric_samples (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application text NOT NULL,
  captured_at timestamptz NOT NULL,
  registered_users bigint,
  active_users bigint,
  new_registrations bigint,
  dau bigint,
  wau bigint,
  mau bigint,
  active_sessions bigint,
  guests bigint,
  source text NOT NULL,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT user_metric_samples_registered CHECK (registered_users IS NULL OR registered_users >= 0),
  CONSTRAINT user_metric_samples_active CHECK (active_users IS NULL OR active_users >= 0),
  CONSTRAINT user_metric_samples_new CHECK (new_registrations IS NULL OR new_registrations >= 0),
  CONSTRAINT user_metric_samples_dau CHECK (dau IS NULL OR dau >= 0),
  CONSTRAINT user_metric_samples_wau CHECK (wau IS NULL OR wau >= 0),
  CONSTRAINT user_metric_samples_mau CHECK (mau IS NULL OR mau >= 0),
  CONSTRAINT user_metric_samples_sessions CHECK (active_sessions IS NULL OR active_sessions >= 0),
  CONSTRAINT user_metric_samples_guests CHECK (guests IS NULL OR guests >= 0),
  CONSTRAINT user_metric_samples_raw_object CHECK (jsonb_typeof(raw) = 'object')
);

CREATE INDEX IF NOT EXISTS user_metric_samples_application_idx
  ON user_metric_samples (application, captured_at DESC);

COMMENT ON TABLE user_metric_samples IS
  'Aggregate user counts exactly as returned by an application''s own metrics endpoint, which reads its authentication database. source records where the numbers came from; a NULL metric means that application did not report it.';

CREATE TABLE IF NOT EXISTS database_usage_samples (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application text NOT NULL,
  state text NOT NULL,
  storage_bytes bigint,
  active_time_seconds bigint,
  observed_at timestamptz NOT NULL,
  CONSTRAINT database_usage_samples_storage CHECK (storage_bytes IS NULL OR storage_bytes >= 0),
  CONSTRAINT database_usage_samples_active_time CHECK (active_time_seconds IS NULL OR active_time_seconds >= 0)
);

CREATE INDEX IF NOT EXISTS database_usage_samples_application_idx
  ON database_usage_samples (application, observed_at DESC);

COMMENT ON TABLE database_usage_samples IS
  'Storage and compute-time readings for the Neon project linked to an application, proving database consumption over time. Rows are written only when the Neon API returned a value.';

CREATE TABLE IF NOT EXISTS cloudflare_traffic_samples (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application text NOT NULL,
  zone_id text,
  observed_at timestamptz NOT NULL,
  requests bigint,
  visitors bigint,
  bandwidth_bytes bigint,
  cache_hit_ratio numeric(6, 5),
  errors bigint,
  security_events bigint,
  blocked_requests bigint,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT cloudflare_traffic_samples_requests CHECK (requests IS NULL OR requests >= 0),
  CONSTRAINT cloudflare_traffic_samples_visitors CHECK (visitors IS NULL OR visitors >= 0),
  CONSTRAINT cloudflare_traffic_samples_bandwidth CHECK (bandwidth_bytes IS NULL OR bandwidth_bytes >= 0),
  CONSTRAINT cloudflare_traffic_samples_cache CHECK (cache_hit_ratio IS NULL OR (cache_hit_ratio >= 0 AND cache_hit_ratio <= 1)),
  CONSTRAINT cloudflare_traffic_samples_errors CHECK (errors IS NULL OR errors >= 0),
  CONSTRAINT cloudflare_traffic_samples_security CHECK (security_events IS NULL OR security_events >= 0),
  CONSTRAINT cloudflare_traffic_samples_blocked CHECK (blocked_requests IS NULL OR blocked_requests >= 0),
  CONSTRAINT cloudflare_traffic_samples_raw_object CHECK (jsonb_typeof(raw) = 'object')
);

CREATE INDEX IF NOT EXISTS cloudflare_traffic_samples_application_idx
  ON cloudflare_traffic_samples (application, observed_at DESC);

COMMENT ON TABLE cloudflare_traffic_samples IS
  'Traffic and security totals from Cloudflare''s analytics for the zone mapped to an application. Visitors are Cloudflare''s unique visitors, which are not application users and are never presented as such.';

CREATE TABLE IF NOT EXISTS application_snapshots (
  application text PRIMARY KEY,
  overall_health text NOT NULL,
  subsystems jsonb NOT NULL,
  payload jsonb NOT NULL,
  captured_at timestamptz NOT NULL,
  CONSTRAINT application_snapshots_health CHECK (overall_health IN ('healthy', 'degraded', 'down', 'unknown')),
  CONSTRAINT application_snapshots_subsystems_array CHECK (jsonb_typeof(subsystems) = 'array'),
  CONSTRAINT application_snapshots_payload_object CHECK (jsonb_typeof(payload) = 'object')
);

CREATE INDEX IF NOT EXISTS application_snapshots_health_idx
  ON application_snapshots (overall_health, captured_at DESC);

COMMENT ON TABLE application_snapshots IS
  'Latest combined health per application with the per-subsystem verdicts that produced it, so a healthy website cannot overwrite a failing database in the record.';

CREATE TABLE IF NOT EXISTS resource_mappings (
  id uuid PRIMARY KEY,
  repository_full_name text NOT NULL,
  provider text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  resource_name text NOT NULL,
  evidence text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resource_mappings_provider CHECK (provider IN ('github', 'neon', 'cloudflare')),
  UNIQUE (repository_full_name, provider, resource_type, resource_id)
);

CREATE INDEX IF NOT EXISTS resource_mappings_repository_idx
  ON resource_mappings (repository_full_name, provider);

COMMENT ON TABLE resource_mappings IS
  'Administrator-confirmed links for resources that discovery could not match automatically. Each row names the operator decision and its evidence; it is not inferred by Sentinel.';

CREATE TABLE IF NOT EXISTS incident_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application text NOT NULL,
  subsystem text NOT NULL,
  status text NOT NULL,
  detail text,
  started_at timestamptz NOT NULL,
  resolved_at timestamptz,
  CONSTRAINT incident_events_status CHECK (status IN ('degraded', 'down'))
);

CREATE INDEX IF NOT EXISTS incident_events_application_idx
  ON incident_events (application, started_at DESC);

COMMENT ON TABLE incident_events IS
  'Subsystem transitions only: a row is opened when a subsystem actually entered degraded or down, and resolved_at is set when it recovered. Unknown statuses never open an incident.';
