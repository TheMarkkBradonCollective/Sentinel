import type { CentralCredentials } from "@/lib/integrations/credentials";
import type { CapabilityState, DatabaseIntelligence, Metric } from "@/lib/application/types";

/**
 * Deep Neon telemetry for one application.
 *
 * Only values present in a Neon API response are reported. The Neon management
 * API does not expose live connections, query latency, slow queries or compute
 * CPU percentage, so those are returned as explicitly unavailable metrics with
 * the instrumentation that would provide them — never inferred from storage or
 * endpoint state.
 */

const NEON_API = "https://api.neon.tech/api/v2";
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_BRANCH_ENDPOINT_LOOKUPS = 10;
const MAX_MIGRATIONS = 50;
const MAX_HISTORY_POINTS = 90;

export type NeonProjectPayload = {
  id: string;
  name?: string;
  region_id?: string;
  pg_version?: number;
  created_at?: string;
  synthetic_storage_size?: number | null;
  history_retention_seconds?: number | null;
  restore_window_seconds?: number | null;
};

export type NeonBranchPayload = {
  id: string;
  name?: string;
  default?: boolean;
  created_at?: string;
};

export type NeonEndpointPayload = {
  id?: string;
  branch_id?: string;
  type?: string;
  host?: string;
  current_state?: string;
  autoscaling_limit_min_cu?: number | null;
  autoscaling_limit_max_cu?: number | null;
  suspend_timeout_seconds?: number | null;
};

export type NeonOperationPayload = {
  id?: string;
  action?: string;
  status?: string;
  error?: string;
  created_at?: string;
  updated_at?: string;
};

export type NeonDatabasePayload = { name?: string; branch_id?: string };

type NeonResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string | null };

/** Maps an HTTP status to the capability state the UI renders. */
export function classifyNeonFailure(status: number): CapabilityState {
  if (status === 401 || status === 403) return "permission_denied";
  if (status === 404) return "unavailable";
  if (status === 429) return "failed";
  return "failed";
}

/** Prefers a read-write endpoint that actually has a host. */
export function pickWriteEndpoint<T extends { type?: string; host?: string }>(endpoints: readonly T[]): T | null {
  const readWrite = endpoints.filter((endpoint) => endpoint.type === "read_write");
  return readWrite.find((endpoint) => Boolean(endpoint.host)) ?? readWrite[0] ?? null;
}

export type BranchEndpoint = {
  branchId: string | null;
  host: string | null;
  type: string | null;
  state: string | null;
  minCu: number | null;
  maxCu: number | null;
  suspendSeconds: number | null;
};

/** One preferred endpoint per branch; used for the compute summary and diagnostics. */
export function extractBranchEndpoints(endpoints: readonly NeonEndpointPayload[]): BranchEndpoint[] {
  const byBranch = new Map<string, NeonEndpointPayload[]>();
  for (const endpoint of endpoints) {
    const key = endpoint.branch_id ?? "unknown";
    const bucket = byBranch.get(key);
    if (bucket) bucket.push(endpoint);
    else byBranch.set(key, [endpoint]);
  }
  return [...byBranch.entries()].map(([branchId, group]) => {
    const preferred = pickWriteEndpoint(group) ?? group[0];
    return {
      branchId: branchId === "unknown" ? null : branchId,
      host: text(preferred?.host, 255),
      type: text(preferred?.type, 40),
      state: text(preferred?.current_state, 60),
      minCu: numberOrNull(preferred?.autoscaling_limit_min_cu),
      maxCu: numberOrNull(preferred?.autoscaling_limit_max_cu),
      suspendSeconds: numberOrNull(preferred?.suspend_timeout_seconds),
    };
  });
}

export function mapOperationStatus(operation: Pick<NeonOperationPayload, "status" | "error">): "failed" | "success" | "running" | "unknown" {
  if (operation.status === "failed" || operation.status === "error" || Boolean(operation.error)) return "failed";
  if (operation.status === "finished") return "success";
  if (operation.status === "running" || operation.status === "scheduled") return "running";
  return "unknown";
}

/** Operations that changed the schema, as opposed to ordinary branch/endpoint work. */
export function isSchemaOperation(action: string | undefined): boolean {
  if (!action) return false;
  return /schema|table|migration|database|role|extension|index|column/i.test(action);
}

function text(value: string | undefined | null, max = 200): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function numberOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function iso(value: string | undefined | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function shortMessage(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : null;
}

async function neonGet<T>(apiKey: string, path: string): Promise<NeonResult<T>> {
  try {
    const response = await fetch(`${NEON_API}${path}`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      const message = body && typeof body === "object" ? shortMessage((body as { message?: unknown }).message) : null;
      return { ok: false, status: response.status, message };
    }
    return { ok: true, data: (await response.json()) as T };
  } catch (error) {
    return { ok: false, status: 0, message: shortMessage(error instanceof Error ? error.message : null) };
  }
}

function failureDetail(status: number, message: string | null): string {
  if (status === 401 || status === 403) return `Neon rejected the configured API key (HTTP ${status}).${message ? ` ${message}` : ""}`;
  if (status === 404) return "Neon returned 404 for this project; it may have been deleted or is not visible to the API key.";
  if (status === 429) return "Neon rate-limited this request (HTTP 429). Try again on the next scan.";
  if (status === 0) return `Neon could not be reached${message ? `: ${message}` : "."}`;
  return `Neon returned HTTP ${status}${message ? `: ${message}` : "."}`;
}

function availableMetric<T>(value: T, detail: string): Metric<T> {
  return { state: "available", detail, value };
}

function missingMetric<T>(state: CapabilityState, detail: string, requirement: string): Metric<T> {
  return { state, detail, requirement, value: null };
}

function emptyIntelligence(state: CapabilityState, detail: string, requirement: string | null): DatabaseIntelligence {
  const missing = <T>(source: string, needs: string) => missingMetric<T>(state, detail, needs);
  return {
    state,
    detail,
    requirement,
    project: null,
    database: null,
    branches: [],
    compute: missing("compute", "A linked Neon project whose read-write endpoint exposes compute state."),
    storageBytes: missing("storage", "A linked Neon project with a readable storage size."),
    connections: missingMetric<{ active: number | null; limit: number | null }>(
      "unavailable",
      "The Neon management API does not expose live connection counts.",
      "Instrument the application with pg_stat_activity or export a connections metric to Sentinel.",
    ),
    computeUtilization: missingMetric<number>(
      "unavailable",
      "The Neon management API does not expose compute CPU utilization.",
      "Export Neon compute metrics (or query pg_stat_activity/pg_stat_database) through the application metrics endpoint.",
    ),
    queryPerformance: missingMetric<{ p50Ms: number | null; p95Ms: number | null }>(
      "unavailable",
      "Neon's management API does not return query latency percentiles.",
      "Enable pg_stat_statements (or an APM) and expose p50/p95 query latency in the application metrics contract.",
    ),
    slowQueries: missingMetric<Array<{ query: string; meanMs: number | null; calls: number | null }>>(
      "unavailable",
      "Slow-query detail requires query statistics inside the database.",
      "Enable pg_stat_statements and expose the slowest queries through the application metrics contract.",
    ),
    errors: missing("operations", "A linked Neon project whose operations can be read."),
    schemaChanges: missing("operations", "A linked Neon project whose operations can be read."),
    migrations: missing("migrations", "Repository migration filenames or a database migration history query."),
    backups: missing("backups", "Neon project history retention settings."),
    history: [],
  };
}

function resolveProjectId(
  apiKey: string,
  projectId: string | null,
  projectName: string | null,
): Promise<{ id: string } | { failure: { status: number; message: string | null } } | { notFound: true }> {
  if (projectId) return Promise.resolve({ id: projectId });
  return neonGet<{ projects?: NeonProjectPayload[] }>(apiKey, "/projects?limit=100").then((result) => {
    if (!result.ok) return { failure: result };
    const match = (result.data.projects ?? []).find(
      (project) => project.name?.trim().toLowerCase() === projectName?.trim().toLowerCase(),
    );
    return match ? { id: match.id } : { notFound: true };
  });
}

export async function collectDatabase(input: {
  credentials: CentralCredentials;
  projectId: string | null;
  projectName: string | null;
  database: string | null;
  repositoryMigrations: readonly string[];
  history?: ReadonlyArray<{ at: string; storageBytes: number | null; activeTimeSeconds: number | null }>;
}): Promise<DatabaseIntelligence> {
  const history = [...(input.history ?? [])].slice(-MAX_HISTORY_POINTS);
  const apiKey = input.credentials.neon.apiKey;

  if (!apiKey) {
    const intelligence = emptyIntelligence(
      "unavailable",
      "NEON_API_KEY is not configured, so Sentinel cannot read this application's database.",
      "Set NEON_API_KEY as a Worker secret with read access to the Neon organization.",
    );
    intelligence.history = history;
    return intelligence;
  }

  if (!input.projectId && !input.projectName) {
    const intelligence = emptyIntelligence(
      "not_instrumented",
      "No Neon project is linked to this application, so database telemetry cannot be read.",
      'Declare the project in sentinel.json: { "neon": { "projects": ["your-project"] } }, or confirm the project name in the infrastructure mapping screen.',
    );
    intelligence.history = history;
    return intelligence;
  }

  const resolved = await resolveProjectId(apiKey, input.projectId, input.projectName);
  if ("failure" in resolved) {
    const intelligence = emptyIntelligence(
      classifyNeonFailure(resolved.failure.status),
      failureDetail(resolved.failure.status, resolved.failure.message),
      "Verify the Neon API key and that it can list the organization's projects.",
    );
    intelligence.history = history;
    return intelligence;
  }
  if ("notFound" in resolved) {
    const intelligence = emptyIntelligence(
      "unavailable",
      `Neon returned no project named "${input.projectName ?? input.projectId}". Sentinel did not substitute another project.`,
      "Check the Neon project name declared by this application, then rescan.",
    );
    intelligence.history = history;
    return intelligence;
  }

  const id = resolved.id;
  const [projectResult, branchesResult, operationsResult] = await Promise.all([
    neonGet<{ project?: NeonProjectPayload } & NeonProjectPayload>(apiKey, `/projects/${encodeURIComponent(id)}`),
    neonGet<{ branches?: NeonBranchPayload[] }>(apiKey, `/projects/${encodeURIComponent(id)}/branches`),
    neonGet<{ operations?: NeonOperationPayload[] }>(apiKey, `/projects/${encodeURIComponent(id)}/operations?limit=25`),
  ]);

  if (!projectResult.ok) {
    const intelligence = emptyIntelligence(
      classifyNeonFailure(projectResult.status),
      failureDetail(projectResult.status, projectResult.message),
      "Verify the Neon API key's read access to this project.",
    );
    intelligence.history = history;
    return intelligence;
  }

  const project: NeonProjectPayload = projectResult.data.project ?? (projectResult.data as NeonProjectPayload);
  const failures: string[] = [];
  if (!branchesResult.ok) failures.push(`branches: ${failureDetail(branchesResult.status, branchesResult.message)}`);
  if (!operationsResult.ok) failures.push(`operations: ${failureDetail(operationsResult.status, operationsResult.message)}`);

  const branches = branchesResult.ok ? (branchesResult.data.branches ?? []).slice(0, MAX_BRANCH_ENDPOINT_LOOKUPS) : [];
  const defaultBranch = branches.find((branch) => branch.default) ?? branches[0] ?? null;

  const endpointReads = await Promise.all(
    branches.map((branch) =>
      neonGet<{ endpoints?: NeonEndpointPayload[] }>(apiKey, `/projects/${encodeURIComponent(id)}/branches/${encodeURIComponent(branch.id)}/endpoints`),
    ),
  );
  const endpoints: NeonEndpointPayload[] = [];
  endpointReads.forEach((result, index) => {
    if (result.ok) endpoints.push(...(result.data.endpoints ?? []));
    else failures.push(`endpoints for ${branches[index]?.name ?? branches[index]?.id ?? "branch"}: ${failureDetail(result.status, result.message)}`);
  });

  let databases: NeonDatabasePayload[] = [];
  if (defaultBranch) {
    const databaseResult = await neonGet<{ databases?: NeonDatabasePayload[] }>(
      apiKey,
      `/projects/${encodeURIComponent(id)}/branches/${encodeURIComponent(defaultBranch.id)}/databases`,
    );
    if (databaseResult.ok) databases = databaseResult.data.databases ?? [];
    else failures.push(`databases: ${failureDetail(databaseResult.status, databaseResult.message)}`);
  }

  const operations = operationsResult.ok ? operationsResult.data.operations ?? [] : [];
  const failedOperations = operations
    .filter((operation) => mapOperationStatus(operation) === "failed")
    .map((operation) => ({
      action: text(operation.action, 120) ?? "unknown operation",
      at: iso(operation.updated_at ?? operation.created_at),
      error: text(operation.error, 500),
    }));
  const schemaOperations = operations
    .filter((operation) => isSchemaOperation(operation.action))
    .map((operation) => ({
      at: iso(operation.updated_at ?? operation.created_at),
      action: text(operation.action, 120) ?? "unknown operation",
      status: mapOperationStatus(operation),
    }));

  const branchEndpoints = extractBranchEndpoints(endpoints);
  const writeEndpoint = pickWriteEndpoint(endpoints) ?? null;
  const writeBranch =
    writeEndpoint?.branch_id != null
      ? branchEndpoints.find((entry) => entry.branchId === writeEndpoint.branch_id) ?? null
      : branchEndpoints[0] ?? null;

  const storageValue = numberOrNull(project.synthetic_storage_size);
  const retention = numberOrNull(project.history_retention_seconds);
  const restoreWindow = numberOrNull(project.restore_window_seconds);
  const migrations = [...new Set(input.repositoryMigrations.map((path) => path.split("/").pop() ?? path))]
    .filter(Boolean)
    .sort()
    .slice(0, MAX_MIGRATIONS);
  const databaseName = input.database ?? text(databases[0]?.name, 120) ?? null;

  const intelligence: DatabaseIntelligence = {
    state: "available",
    detail:
      failures.length > 0
        ? `Neon project "${text(project.name, 120) ?? id}" was read, but some sections failed: ${failures.slice(0, 3).join("; ")}.`
        : `Neon project "${text(project.name, 120) ?? id}" read with ${branches.length} branch${branches.length === 1 ? "" : "es"} and ${endpoints.length} endpoint${endpoints.length === 1 ? "" : "s"}.`,
    requirement: failures.length > 0 ? "Check the Neon API key permissions for the failed sections." : null,
    project: {
      id,
      name: text(project.name, 120) ?? id,
      region: text(project.region_id, 80),
      pgVersion: numberOrNull(project.pg_version),
      createdAt: iso(project.created_at),
    },
    database: databaseName,
    branches: branches.map((branch) => ({
      id: branch.id,
      name: text(branch.name, 120) ?? branch.id,
      isDefault: branch.default === true,
      createdAt: iso(branch.created_at),
    })),
    compute: writeEndpoint
      ? availableMetric(
          {
            state: text(writeEndpoint.current_state, 60) ?? "unknown",
            minCu: writeBranch?.minCu ?? numberOrNull(writeEndpoint.autoscaling_limit_min_cu),
            maxCu: writeBranch?.maxCu ?? numberOrNull(writeEndpoint.autoscaling_limit_max_cu),
            suspendSeconds: writeBranch?.suspendSeconds ?? numberOrNull(writeEndpoint.suspend_timeout_seconds),
          },
          `Read-write endpoint state from Neon for branch ${text(writeEndpoint.branch_id, 80) ?? "unknown"}.`,
        )
      : missingMetric("unavailable", "Neon returned no read-write endpoint for this project.", "Check the project's compute endpoints in the Neon console."),
    storageBytes:
      storageValue != null
        ? availableMetric(storageValue, "synthetic_storage_size as reported by the Neon project API.")
        : missingMetric("unavailable", "Neon did not return a storage size for this project.", "Verify the API key can read the project detail."),
    connections: missingMetric(
      "unavailable",
      "The Neon management API does not expose live connection counts.",
      "Instrument the application with pg_stat_activity or export a connections metric to Sentinel.",
    ),
    computeUtilization: missingMetric(
      "unavailable",
      "The Neon management API does not expose compute CPU utilization.",
      "Export Neon compute metrics (or pg_stat_database) through the application metrics endpoint.",
    ),
    queryPerformance: missingMetric(
      "unavailable",
      "Neon's management API does not return query latency percentiles.",
      "Enable pg_stat_statements (or an APM) and expose p50/p95 latency in the application metrics contract.",
    ),
    slowQueries: missingMetric(
      "unavailable",
      "Slow-query detail requires statistics from inside the database.",
      "Enable pg_stat_statements and expose the slowest queries through the application metrics contract.",
    ),
    errors: operationsResult.ok
      ? availableMetric(failedOperations, `${failedOperations.length} failed operation${failedOperations.length === 1 ? "" : "s"} in the 25 most recent Neon operations.`)
      : missingMetric("failed", "Neon operations could not be read.", "Verify the API key can read project operations."),
    schemaChanges: operationsResult.ok
      ? availableMetric(schemaOperations, `${schemaOperations.length} schema-related operation${schemaOperations.length === 1 ? "" : "s"} in the 25 most recent Neon operations.`)
      : missingMetric("failed", "Neon operations could not be read.", "Verify the API key can read project operations."),
    migrations:
      migrations.length > 0
        ? availableMetric(
            { repositoryMigrations: migrations, appliedInDatabase: null },
            "Migration filenames read from the repository. Applied migration count needs a read-only query against the application database, which Sentinel does not perform.",
          )
        : missingMetric(
            "not_instrumented",
            "No migration files were found in the repository and no applied-migration query is configured.",
            "Commit SQL migrations under db/migrations/ or expose schema_migrations through the application metrics contract.",
          ),
    backups:
      retention != null || restoreWindow != null
        ? availableMetric(
            { historyWindowSeconds: retention, restoreWindowSeconds: restoreWindow },
            "History retention and restore window as reported by the Neon project API.",
          )
        : missingMetric(
            "unavailable",
            "Neon did not return history or restore window settings for this project.",
            "Check the project's history retention in the Neon console; the API key may need organization-level read access.",
          ),
    history,
  };

  return intelligence;
}
