import { databaseConfigured, logPersistenceFailure, queryRows, transaction } from "@/lib/db/client";
import type { PersistenceFailure, PersistenceResult, SqlStatement } from "@/lib/db/types";
import type {
  CloudflareResource,
  InfrastructureDiscovery,
  InfrastructureResource,
  NeonResource,
  ProviderId,
  ProviderState,
} from "@/lib/integrations/types";

const NOT_CONFIGURED: PersistenceFailure = {
  ok: false,
  reason: "not_configured",
  message: "DATABASE_URL is not set to a Neon connection string.",
};

const PROVIDERS: readonly ProviderId[] = ["github", "neon", "cloudflare"];
const RESOURCE_TYPES = ["project", "branch", "database", "worker", "pages", "r2", "durable_object"] as const;
type StoredResourceType = (typeof RESOURCE_TYPES)[number];

type ResourceRow = {
  provider: "neon" | "cloudflare";
  resourceType: StoredResourceType;
  resourceId: string;
  name: string;
  projectId: string | null;
  projectName: string | null;
  region: string | null;
  host: string | null;
  databaseName: string | null;
  accountId: string | null;
  url: string | null;
  state: string;
  detail: string | null;
  modifiedAt: string | null;
  latestDeploymentStatus: string | null;
  latestDeploymentAt: string | null;
};

export type StoredMonitoringRun = {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  trigger: "scheduled" | "manual" | "dashboard";
  providerStates: Partial<Record<ProviderId, ProviderState>>;
  repositories: number;
  resources: number;
  links: number;
  unmatched: number;
  error: string | null;
};

export type StoredObservation = {
  state: string;
  detail: string | null;
  observedAt: string;
};

function trim(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  const cleaned = value.replace(/\u0000/g, "").trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

function required(value: string, max: number): string {
  return trim(value, max) ?? "unknown";
}

function timestamp(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function counted(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1_000_000_000, Math.max(0, Math.trunc(value)));
}

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value) return value;
  return null;
}

function isProvider(value: string): value is ProviderId {
  return (PROVIDERS as readonly string[]).includes(value);
}

function isResourceType(value: string): value is StoredResourceType {
  return (RESOURCE_TYPES as readonly string[]).includes(value);
}

function isResource(value: InfrastructureResource): boolean {
  return isProvider(value.provider) && isResourceType(value.type);
}

function toResourceRow(resource: InfrastructureResource): ResourceRow | null {
  if (!isResource(resource)) return null;
  if (resource.provider === "neon") return neonRow(resource);
  return cloudflareRow(resource);
}

function neonRow(resource: NeonResource): ResourceRow {
  return {
    provider: "neon",
    resourceType: resource.type,
    resourceId: required(resource.id, 200),
    name: required(resource.name, 300),
    projectId: trim(resource.projectId, 200),
    projectName: trim(resource.projectName, 300),
    region: trim(resource.region, 100),
    host: trim(resource.host, 300),
    databaseName: trim(resource.database, 300),
    accountId: null,
    url: null,
    state: required(resource.state, 100),
    detail: null,
    modifiedAt: timestamp(resource.createdAt),
    latestDeploymentStatus: null,
    latestDeploymentAt: null,
  };
}

function cloudflareRow(resource: CloudflareResource): ResourceRow {
  return {
    provider: "cloudflare",
    resourceType: resource.type,
    resourceId: required(resource.id, 200),
    name: required(resource.name, 300),
    projectId: null,
    projectName: null,
    region: null,
    host: null,
    databaseName: null,
    accountId: trim(resource.accountId, 200),
    url: trim(resource.url, 2048),
    state: required(resource.state, 100),
    detail: trim(resource.detail, 2048),
    modifiedAt: timestamp(resource.modifiedAt),
    latestDeploymentStatus: trim(resource.latestDeployment?.status, 100),
    latestDeploymentAt: timestamp(resource.latestDeployment?.at),
  };
}

function resourceKey(provider: string, type: string, id: string): string {
  return `${provider}\u0000${type}\u0000${id}`;
}

/**
 * Persists one discovery result: provider states, every discovered resource,
 * every repository link, and an append-only observation for each resource whose
 * state changed. Links and resources are never deleted by a scan, so the
 * historical record survives infrastructure that has since been removed.
 */
export async function saveInfrastructureDiscovery(
  discovery: InfrastructureDiscovery,
  trigger: "scheduled" | "manual" | "dashboard",
): Promise<PersistenceResult<{ runId: string }>> {
  if (!(await databaseConfigured())) return NOT_CONFIGURED;

  const runId = globalThis.crypto.randomUUID();
  const checkedAt = timestamp(discovery.capturedAt) ?? new Date().toISOString();
  const statements: SqlStatement[] = [];

  for (const connection of discovery.connections) {
    if (!isProvider(connection.provider)) continue;
    statements.push({
      text: `INSERT INTO infrastructure_connections (provider, state, verified, account, detail, checked_at)
VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (provider) DO UPDATE SET
  state = EXCLUDED.state,
  verified = EXCLUDED.verified,
  account = EXCLUDED.account,
  detail = EXCLUDED.detail,
  checked_at = EXCLUDED.checked_at`,
      values: [
        connection.provider,
        connection.state,
        connection.verified,
        trim(connection.account, 300),
        trim(connection.detail, 2048) ?? "No detail was reported.",
        timestamp(connection.checkedAt) ?? checkedAt,
      ],
    });
  }

  const rows = discovery.resources
    .map(toResourceRow)
    .filter((row): row is ResourceRow => row != null);

  for (const row of rows) {
    statements.push({
      text: `INSERT INTO infrastructure_resources (
  provider, resource_type, resource_id, name, project_id, project_name, region, host,
  database_name, account_id, url, state, detail, modified_at,
  latest_deployment_status, latest_deployment_at, first_seen_at, last_seen_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now(), now())
ON CONFLICT (provider, resource_type, resource_id) DO UPDATE SET
  name = EXCLUDED.name,
  project_id = EXCLUDED.project_id,
  project_name = EXCLUDED.project_name,
  region = EXCLUDED.region,
  host = EXCLUDED.host,
  database_name = EXCLUDED.database_name,
  account_id = EXCLUDED.account_id,
  url = EXCLUDED.url,
  state = EXCLUDED.state,
  detail = EXCLUDED.detail,
  modified_at = EXCLUDED.modified_at,
  latest_deployment_status = EXCLUDED.latest_deployment_status,
  latest_deployment_at = EXCLUDED.latest_deployment_at,
  last_seen_at = now()`,
      values: [
        row.provider,
        row.resourceType,
        row.resourceId,
        row.name,
        row.projectId,
        row.projectName,
        row.region,
        row.host,
        row.databaseName,
        row.accountId,
        row.url,
        row.state,
        row.detail,
        row.modifiedAt,
        row.latestDeploymentStatus,
        row.latestDeploymentAt,
      ],
    });
  }

  // Previous observations for these resources, bounded to the recent window.
  let previous = new Map<string, { state: string; detail: string | null }>();
  try {
    const observed = await queryRows<{ provider: string; resource_type: string; resource_id: string; state: string; detail: string | null }>(
      `SELECT DISTINCT ON (provider, resource_type, resource_id)
  provider, resource_type, resource_id, state, detail
FROM infrastructure_observations
WHERE observed_at >= now() - interval '30 days'
ORDER BY provider, resource_type, resource_id, observed_at DESC`,
    );
    previous = new Map(
      (observed ?? []).map((row) => [
        resourceKey(String(row.provider), String(row.resource_type), String(row.resource_id)),
        { state: String(row.state), detail: row.detail == null ? null : String(row.detail) },
      ]),
    );
  } catch {
    // History is best-effort: a missing or unmigrated table must not block the
    // discovery write. The transaction below reports a real failure.
  }

  for (const row of rows) {
    const prior = previous.get(resourceKey(row.provider, row.resourceType, row.resourceId));
    if (prior && prior.state === row.state && (prior.detail ?? null) === (row.detail ?? null)) continue;
    statements.push({
      text: `INSERT INTO infrastructure_observations (provider, resource_type, resource_id, name, state, detail, observed_at)
VALUES ($1, $2, $3, $4, $5, $6, now())`,
      values: [row.provider, row.resourceType, row.resourceId, row.name, row.state, row.detail],
    });
  }

  for (const { repositoryFullName, link } of discovery.links) {
    const row = toResourceRow(link.resource);
    if (!row) continue;
    statements.push({
      text: `INSERT INTO project_infrastructure_links (
  repository_full_name, provider, resource_type, resource_id, confidence, method, evidence, first_linked_at, last_seen_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())
ON CONFLICT (repository_full_name, provider, resource_type, resource_id) DO UPDATE SET
  confidence = EXCLUDED.confidence,
  method = EXCLUDED.method,
  evidence = EXCLUDED.evidence,
  last_seen_at = now()`,
      values: [
        required(repositoryFullName, 300),
        row.provider,
        row.resourceType,
        row.resourceId,
        link.confidence,
        link.method,
        trim(link.evidence, 500),
      ],
    });
  }

  const providerStates: Partial<Record<ProviderId, ProviderState>> = {};
  for (const connection of discovery.connections) {
    if (isProvider(connection.provider)) providerStates[connection.provider] = connection.state;
  }

  statements.push({
    text: `INSERT INTO monitoring_runs (
  id, trigger, started_at, finished_at, provider_states, repositories, resources, links, unmatched, error
) VALUES ($1, $2, $3, now(), $4::jsonb, $5, $6, $7, $8, NULL)`,
    values: [
      runId,
      trigger,
      checkedAt,
      JSON.stringify(providerStates),
      counted(discovery.repositories.length),
      counted(rows.length),
      counted(discovery.links.length),
      counted(discovery.unmatched.length),
    ],
  });

  try {
    await transaction(statements);
  } catch (error) {
    logPersistenceFailure("infrastructure.discovery", error);
    return { ok: false, reason: "unavailable", message: "Database query failed." };
  }
  return { ok: true, data: { runId } };
}

export async function readInfrastructureRun(limit = 10): Promise<StoredMonitoringRun[]> {
  if (!(await databaseConfigured())) return [];
  try {
    const rows = await queryRows<{
      id: string;
      started_at: string | Date;
      finished_at: string | Date | null;
      trigger: string;
      provider_states: unknown;
      repositories: number;
      resources: number;
      links: number;
      unmatched: number;
      error: string | null;
    }>(
      `SELECT id, started_at, finished_at, trigger, provider_states, repositories, resources, links, unmatched, error
FROM monitoring_runs
ORDER BY started_at DESC
LIMIT $1`,
      [Math.min(50, Math.max(1, Math.trunc(limit)))],
    );
    return (rows ?? []).map((row) => {
      const states: Partial<Record<ProviderId, ProviderState>> = {};
      if (row.provider_states && typeof row.provider_states === "object") {
        for (const [key, value] of Object.entries(row.provider_states as Record<string, unknown>)) {
          if (isProvider(key) && typeof value === "string") states[key] = value as ProviderState;
        }
      }
      const trigger = row.trigger === "scheduled" || row.trigger === "manual" || row.trigger === "dashboard" ? row.trigger : "manual";
      return {
        id: String(row.id),
        startedAt: asIso(row.started_at) ?? "",
        finishedAt: asIso(row.finished_at),
        trigger,
        providerStates: states,
        repositories: counted(Number(row.repositories)),
        resources: counted(Number(row.resources)),
        links: counted(Number(row.links)),
        unmatched: counted(Number(row.unmatched)),
        error: row.error == null ? null : String(row.error),
      };
    });
  } catch (error) {
    logPersistenceFailure("infrastructure.runs.read", error);
    return [];
  }
}

export async function readInfrastructureHistory(
  provider: string,
  resourceType: string,
  resourceId: string,
  limit = 20,
): Promise<StoredObservation[]> {
  if (!isProvider(provider) || !isResourceType(resourceType) || !resourceId) return [];
  if (!(await databaseConfigured())) return [];
  try {
    const rows = await queryRows<{ state: string; detail: string | null; observed_at: string | Date }>(
      `SELECT state, detail, observed_at
FROM infrastructure_observations
WHERE provider = $1 AND resource_type = $2 AND resource_id = $3
ORDER BY observed_at DESC
LIMIT $4`,
      [provider, resourceType, resourceId.slice(0, 200), Math.min(100, Math.max(1, Math.trunc(limit)))],
    );
    return (rows ?? []).map((row) => ({
      state: String(row.state),
      detail: row.detail == null ? null : String(row.detail),
      observedAt: asIso(row.observed_at) ?? "",
    }));
  } catch (error) {
    logPersistenceFailure("infrastructure.history.read", error);
    return [];
  }
}
