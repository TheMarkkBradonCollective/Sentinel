import { databaseConfigured, logPersistenceFailure, queryRows, transaction } from "@/lib/db/client";
import type { PersistenceFailure, PersistenceResult, SqlStatement } from "@/lib/db/types";
import type {
  ApplicationHealth,
  CloudflareIntelligence,
  DatabaseIntelligence,
  SubsystemHealth,
  UserIntelligence,
  WebsiteCheck,
} from "@/lib/application/types";

/**
 * Persistence for application intelligence.
 *
 * Aggregates only: no per-user rows, no emails and no credentials. Every write
 * is best-effort so a missing or unreachable database never blocks a scan, and
 * every read reports the absence instead of inventing history.
 */

const NOT_CONFIGURED: PersistenceFailure = {
  ok: false,
  reason: "not_configured",
  message: "DATABASE_URL is not set to a Neon connection string.",
};

const MAX_APPLICATION = 200;
const MAX_URL = 2048;
const MAX_TEXT = 2048;

function unavailable(message: string): PersistenceFailure {
  return { ok: false, reason: "unavailable", message };
}

function trim(value: string | null | undefined, max = MAX_TEXT): string | null {
  const cleaned = value?.replace(/\u0000/g, "").trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

function application(value: string): string | null {
  return trim(value, MAX_APPLICATION);
}

function iso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function integer(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.trunc(parsed));
}

function httpStatus(value: number | null): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const parsed = Math.trunc(value);
  return parsed >= 100 && parsed <= 599 ? parsed : null;
}

function metricValue<T>(metric: { value: T | null }): T | null {
  return metric.value;
}

async function write(action: string, statements: SqlStatement[]): Promise<PersistenceFailure | null> {
  if (!(await databaseConfigured())) return NOT_CONFIGURED;
  try {
    await transaction(statements);
    return null;
  } catch (error) {
    logPersistenceFailure(action, error);
    return unavailable("Database query failed.");
  }
}

export async function saveWebsiteCheck(
  applicationName: string,
  url: string,
  check: { ok: boolean; httpStatus: number | null; responseMs: number | null; error: string | null; checkedAt: string },
): Promise<PersistenceResult<{ saved: true }>> {
  const app = application(applicationName);
  const safeUrl = trim(url, MAX_URL);
  const at = iso(check.checkedAt);
  if (!app || !safeUrl || !at) return unavailable("The website check was rejected: application, URL or timestamp was invalid.");
  const failure = await write("application.website_check", [
    {
      text: `INSERT INTO website_checks (application, url, ok, http_status, response_ms, error, checked_at)
VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      values: [app, safeUrl, check.ok === true, httpStatus(check.httpStatus), integer(check.responseMs), trim(check.error), at],
    },
  ]);
  if (failure) return failure;
  return { ok: true, data: { saved: true } };
}

/** Uptime history, oldest first, so charts can plot it without re-sorting. */
export async function readWebsiteChecks(applicationName: string, limit = 120): Promise<WebsiteCheck[]> {
  const app = application(applicationName);
  if (!app || !(await databaseConfigured())) return [];
  const bounded = Math.min(500, Math.max(1, Math.trunc(limit)));
  try {
    const rows = await queryRows<{
      ok: boolean;
      http_status: number | null;
      response_ms: number | null;
      error: string | null;
      checked_at: string | Date;
    }>(
      `SELECT ok, http_status, response_ms, error, checked_at
       FROM website_checks
       WHERE application = $1
       ORDER BY checked_at DESC
       LIMIT $2`,
      [app, bounded],
    );
    return (rows ?? [])
      .map((row) => ({
        at: iso(row.checked_at) ?? "",
        ok: row.ok === true,
        httpStatus: row.http_status == null ? null : Number(row.http_status),
        responseMs: row.response_ms == null ? null : Number(row.response_ms),
        error: row.error == null ? null : String(row.error),
      }))
      .filter((row) => row.at)
      .reverse();
  } catch (error) {
    logPersistenceFailure("application.website_history.read", error);
    return [];
  }
}

/** Stores aggregate user counts only when the application metrics endpoint answered. */
export async function saveUserMetrics(
  applicationName: string,
  users: UserIntelligence,
): Promise<PersistenceResult<{ saved: true }>> {
  const app = application(applicationName);
  if (!app) return unavailable("The application name was rejected.");
  if (users.state !== "available") {
    return unavailable(`User metrics were not stored because their state is "${users.state}": ${users.detail}`);
  }
  const counts = {
    registered: metricValue(users.registeredUsers),
    active: metricValue(users.activeUsers),
    newRegistrations: metricValue(users.newRegistrations),
    dau: metricValue(users.dau),
    wau: metricValue(users.wau),
    mau: metricValue(users.mau),
    sessions: metricValue(users.activeSessions),
    guests: metricValue(users.guests),
  };
  if (Object.values(counts).every((value) => value == null)) {
    return unavailable("The metrics endpoint answered but reported no user counts, so nothing was stored.");
  }
  const capturedAt = iso(users.capturedAt) ?? new Date().toISOString();
  const raw = JSON.stringify({
    endpoint: users.endpoint,
    definitions: users.definitions,
    growth: users.growth.slice(0, 400),
    source: users.source,
  }).slice(0, 60_000);
  const failure = await write("application.user_metrics", [
    {
      text: `INSERT INTO user_metric_samples (
  application, captured_at, registered_users, active_users, new_registrations,
  dau, wau, mau, active_sessions, guests, source, raw
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
      values: [
        app,
        capturedAt,
        counts.registered,
        counts.active,
        counts.newRegistrations,
        counts.dau,
        counts.wau,
        counts.mau,
        counts.sessions,
        counts.guests,
        trim(users.source, 100) ?? "application_metrics_endpoint",
        raw,
      ],
    },
  ]);
  if (failure) return failure;
  return { ok: true, data: { saved: true } };
}

export type StoredUserSample = {
  capturedAt: string;
  registeredUsers: number | null;
  activeUsers: number | null;
  dau: number | null;
  mau: number | null;
};

export async function readUserHistory(applicationName: string, limit = 90): Promise<StoredUserSample[]> {
  const app = application(applicationName);
  if (!app || !(await databaseConfigured())) return [];
  const bounded = Math.min(365, Math.max(1, Math.trunc(limit)));
  try {
    const rows = await queryRows<{
      captured_at: string | Date;
      registered_users: number | null;
      active_users: number | null;
      dau: number | null;
      mau: number | null;
    }>(
      `SELECT captured_at, registered_users, active_users, dau, mau
       FROM user_metric_samples
       WHERE application = $1
       ORDER BY captured_at DESC
       LIMIT $2`,
      [app, bounded],
    );
    return (rows ?? [])
      .map((row) => ({
        capturedAt: iso(row.captured_at) ?? "",
        registeredUsers: row.registered_users == null ? null : Number(row.registered_users),
        activeUsers: row.active_users == null ? null : Number(row.active_users),
        dau: row.dau == null ? null : Number(row.dau),
        mau: row.mau == null ? null : Number(row.mau),
      }))
      .filter((row) => row.capturedAt)
      .reverse();
  } catch (error) {
    logPersistenceFailure("application.user_history.read", error);
    return [];
  }
}

export async function saveDatabaseSample(
  applicationName: string,
  database: DatabaseIntelligence,
): Promise<PersistenceResult<{ saved: true }>> {
  const app = application(applicationName);
  if (!app) return unavailable("The application name was rejected.");
  const storage = metricValue(database.storageBytes);
  const latest = database.history.length > 0 ? database.history[database.history.length - 1] : null;
  const activeSeconds = latest?.activeTimeSeconds ?? null;
  if (storage == null && activeSeconds == null) {
    return unavailable("The Neon API returned no storage or compute-time reading, so no database sample was stored.");
  }
  const failure = await write("application.database_sample", [
    {
      text: `INSERT INTO database_usage_samples (application, state, storage_bytes, active_time_seconds, observed_at)
VALUES ($1, $2, $3, $4, $5)`,
      values: [
        app,
        trim(database.state, 64) ?? "unknown",
        storage == null ? null : integer(storage),
        activeSeconds == null ? null : integer(activeSeconds),
        latest?.at ? iso(latest.at) ?? new Date().toISOString() : new Date().toISOString(),
      ],
    },
  ]);
  if (failure) return failure;
  return { ok: true, data: { saved: true } };
}

export async function saveCloudflareSample(
  applicationName: string,
  cloudflare: CloudflareIntelligence,
): Promise<PersistenceResult<{ saved: true }>> {
  const app = application(applicationName);
  if (!app) return unavailable("The application name was rejected.");
  const traffic = cloudflare.traffic.value;
  if (!traffic) {
    return unavailable(`Cloudflare traffic was not stored because it is unavailable: ${cloudflare.traffic.detail}`);
  }
  const cacheRatio =
    traffic.cacheHitRatio == null || !Number.isFinite(traffic.cacheHitRatio)
      ? null
      : Math.min(1, Math.max(0, Number(traffic.cacheHitRatio)));
  const failure = await write("application.cloudflare_sample", [
    {
      text: `INSERT INTO cloudflare_traffic_samples (
  application, zone_id, observed_at, requests, visitors, bandwidth_bytes,
  cache_hit_ratio, errors, security_events, blocked_requests, raw
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
      values: [
        app,
        trim(cloudflare.zone?.id ?? null, 100),
        new Date().toISOString(),
        traffic.requests == null ? null : integer(traffic.requests),
        traffic.visitors == null ? null : integer(traffic.visitors),
        traffic.bandwidthBytes == null ? null : integer(traffic.bandwidthBytes),
        cacheRatio,
        metricValue(cloudflare.workerErrors)?.errors == null ? null : integer(metricValue(cloudflare.workerErrors)?.errors ?? null),
        cloudflare.security.events.value == null ? null : integer(cloudflare.security.events.value),
        cloudflare.security.blocked.value == null ? null : integer(cloudflare.security.blocked.value),
        JSON.stringify({ series: traffic.series.slice(0, 90) }).slice(0, 60_000),
      ],
    },
  ]);
  if (failure) return failure;
  return { ok: true, data: { saved: true } };
}

export async function saveApplicationSnapshot(
  applicationName: string,
  health: ApplicationHealth,
  payload: unknown,
): Promise<PersistenceResult<{ saved: true }>> {
  const app = application(applicationName);
  if (!app) return unavailable("The application name was rejected.");
  const serialized = JSON.stringify(payload ?? {});
  const safePayload = serialized.startsWith("{") ? serialized : JSON.stringify({ value: payload ?? null });
  const failure = await write("application.snapshot", [
    {
      text: `INSERT INTO application_snapshots (application, overall_health, subsystems, payload, captured_at)
VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)
ON CONFLICT (application) DO UPDATE SET
  overall_health = EXCLUDED.overall_health,
  subsystems = EXCLUDED.subsystems,
  payload = EXCLUDED.payload,
  captured_at = EXCLUDED.captured_at`,
      values: [
        app,
        health.overall,
        JSON.stringify(health.subsystems),
        safePayload.slice(0, 120_000),
        iso(health.updatedAt) ?? new Date().toISOString(),
      ],
    },
  ]);
  if (failure) return failure;
  return { ok: true, data: { saved: true } };
}

/**
 * Records only real transitions. Unknown or unverified subsystems are ignored,
 * so a missing check never opens an incident.
 */
export async function recordIncidents(
  applicationName: string,
  subsystems: readonly SubsystemHealth[],
  nowIso: string,
): Promise<PersistenceResult<{ opened: number; resolved: number }>> {
  const app = application(applicationName);
  const now = iso(nowIso);
  if (!app || !now) return unavailable("The incident record was rejected: application or timestamp was invalid.");
  if (!(await databaseConfigured())) return NOT_CONFIGURED;

  let open: Array<{ id: string; subsystem: string; status: string }> = [];
  try {
    const rows = await queryRows<{ id: string; subsystem: string; status: string }>(
      `SELECT id, subsystem, status
       FROM incident_events
       WHERE application = $1 AND resolved_at IS NULL`,
      [app],
    );
    open = rows ?? [];
  } catch (error) {
    logPersistenceFailure("application.incidents.read", error);
    return unavailable("Database query failed.");
  }

  const statements: SqlStatement[] = [];
  let opened = 0;
  let resolved = 0;
  for (const subsystem of subsystems) {
    const rows = open.filter((row) => row.subsystem === subsystem.key);
    if (subsystem.status === "down" || subsystem.status === "degraded") {
      if (rows.some((row) => row.status === subsystem.status)) continue;
      if (rows.length > 0) {
        statements.push({
          text: `UPDATE incident_events SET resolved_at = $2 WHERE id = ANY($1::bigint[]) AND resolved_at IS NULL`,
          values: [rows.map((row) => Number(row.id)), now],
        });
        resolved += rows.length;
      }
      statements.push({
        text: `INSERT INTO incident_events (application, subsystem, status, detail, started_at)
VALUES ($1, $2, $3, $4, $5)`,
        values: [app, subsystem.key, subsystem.status, trim(subsystem.detail), now],
      });
      opened += 1;
      continue;
    }
    if (subsystem.status === "healthy" && rows.length > 0) {
      statements.push({
        text: `UPDATE incident_events SET resolved_at = $2 WHERE id = ANY($1::bigint[]) AND resolved_at IS NULL`,
        values: [rows.map((row) => Number(row.id)), now],
      });
      resolved += rows.length;
    }
  }

  if (statements.length === 0) return { ok: true, data: { opened: 0, resolved: 0 } };
  const failure = await write("application.incidents.write", statements);
  if (failure) return failure;
  return { ok: true, data: { opened, resolved } };
}

export type ManualMappingInput = {
  repositoryFullName: string;
  provider: "github" | "neon" | "cloudflare";
  resourceType: string;
  resourceId: string;
  resourceName: string;
  evidence: string | null;
};

export type StoredMapping = ManualMappingInput & { id: string; createdAt: string };

const PROVIDERS = new Set(["github", "neon", "cloudflare"]);

export async function listManualMappings(): Promise<StoredMapping[]> {
  if (!(await databaseConfigured())) return [];
  try {
    const rows = await queryRows<{
      id: string;
      repository_full_name: string;
      provider: "github" | "neon" | "cloudflare";
      resource_type: string;
      resource_id: string;
      resource_name: string;
      evidence: string | null;
      created_at: string | Date;
    }>(
      `SELECT id, repository_full_name, provider, resource_type, resource_id, resource_name, evidence, created_at
       FROM resource_mappings
       ORDER BY created_at DESC
       LIMIT 500`,
    );
    return (rows ?? []).map((row) => ({
      id: String(row.id),
      repositoryFullName: String(row.repository_full_name),
      provider: row.provider,
      resourceType: String(row.resource_type),
      resourceId: String(row.resource_id),
      resourceName: String(row.resource_name),
      evidence: row.evidence == null ? null : String(row.evidence),
      createdAt: iso(row.created_at) ?? "",
    }));
  } catch (error) {
    logPersistenceFailure("application.mappings.list", error);
    return [];
  }
}

export async function upsertManualMapping(input: ManualMappingInput): Promise<PersistenceResult<{ id: string }>> {
  const repo = trim(input.repositoryFullName, MAX_APPLICATION);
  const provider = PROVIDERS.has(input.provider) ? input.provider : null;
  const resourceType = /^[a-z][a-z0-9_]{0,39}$/.test(input.resourceType) ? input.resourceType : null;
  const resourceId = trim(input.resourceId, MAX_TEXT);
  const resourceName = trim(input.resourceName, MAX_TEXT);
  if (!repo || !repo.includes("/") || !provider || !resourceType || !resourceId || !resourceName) {
    return unavailable("The mapping was rejected: repository, provider, resource type, id or name was invalid.");
  }
  if (!(await databaseConfigured())) return NOT_CONFIGURED;
  const id = crypto.randomUUID();
  try {
    const rows = await queryRows<{ id: string }>(
      `INSERT INTO resource_mappings (
  id, repository_full_name, provider, resource_type, resource_id, resource_name, evidence
) VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (repository_full_name, provider, resource_type, resource_id) DO UPDATE SET
  resource_name = EXCLUDED.resource_name,
  evidence = EXCLUDED.evidence,
  created_at = now()
RETURNING id`,
      [id, repo, provider, resourceType, resourceId, resourceName, trim(input.evidence)],
    );
    const stored = rows?.[0]?.id;
    return { ok: true, data: { id: stored ? String(stored) : id } };
  } catch (error) {
    logPersistenceFailure("application.mappings.upsert", error);
    return unavailable("Database query failed.");
  }
}

export async function deleteManualMapping(id: string): Promise<PersistenceResult<{ deleted: boolean }>> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return unavailable("The mapping id was rejected.");
  }
  if (!(await databaseConfigured())) return NOT_CONFIGURED;
  try {
    const rows = await queryRows<{ id: string }>(
      `DELETE FROM resource_mappings WHERE id = $1 RETURNING id`,
      [id],
    );
    return { ok: true, data: { deleted: (rows ?? []).length > 0 } };
  } catch (error) {
    logPersistenceFailure("application.mappings.delete", error);
    return unavailable("Database query failed.");
  }
}
