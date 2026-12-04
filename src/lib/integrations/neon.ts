import type { NeonResource, ProviderConnection, ProviderState } from "@/lib/integrations/types";
import { credentialRequirements, unconfiguredDetail, type CentralCredentials } from "@/lib/integrations/credentials";

const NEON_API = "https://api.neon.tech/api/v2";
const REQUEST_TIMEOUT_MS = 12_000;
/** Neon list endpoints are cursor-paginated; Sentinel never reads more than this. */
export const MAX_PAGES = 3;
export const MAX_PROJECTS = 25;
export const MAX_RESOURCES = 200;

export type NeonProject = {
  id: string;
  name?: string;
  region_id?: string;
  created_at?: string;
  org_id?: string;
};

export type NeonBranch = {
  id: string;
  name?: string;
  project_id?: string;
  default?: boolean;
  created_at?: string;
};

export type NeonDatabase = {
  id?: number;
  name?: string;
  branch_id?: string;
  owner_name?: string;
};

export type NeonEndpoint = {
  id?: string;
  host?: string;
  branch_id?: string;
  type?: string;
  current_state?: string;
};

export type NeonOperation = {
  id?: string;
  status?: string;
  action?: string;
  error?: string;
  created_at?: string;
};

type NeonList<T> = {
  projects?: T;
  branches?: T;
  databases?: T;
  endpoints?: T;
  operations?: T;
  pagination?: { cursor?: string } | null;
  cursor?: string | null;
};

/**
 * Shared status mapping. A provider failure is reported as a state, never as a
 * thrown error, so the UI can say exactly why a source is unavailable.
 */
export function failureState(status: number): Exclude<ProviderState, "verified" | "unconfigured"> {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate_limited";
  return "error";
}

export function failureDetail(provider: "Neon" | "Cloudflare", status: number, message: string | null): string {
  const suffix = message ? `: ${message}` : "";
  if (status === 401 || status === 403) {
    return `${provider} rejected the configured credential (HTTP ${status}). Verify the token and its read permissions${suffix}`;
  }
  if (status === 429) {
    return `${provider} rate-limited the request (HTTP 429). Sentinel will retry on the next scan${suffix}`;
  }
  if (status === 0) {
    return `${provider} could not be reached${suffix}`;
  }
  return `${provider} API returned HTTP ${status}${suffix}`;
}

/** Cursor pagination guard: at most MAX_PAGES pages, and only when a cursor exists. */
export function shouldFetchNextPage(page: number, cursor: string | null | undefined): boolean {
  return page < MAX_PAGES && typeof cursor === "string" && cursor.length > 0;
}

type NeonResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string | null };

function shortMessage(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim().slice(0, 200);
  return null;
}

async function neonGet<T>(apiKey: string, path: string): Promise<NeonResult<T>> {
  try {
    const response = await fetch(`${NEON_API}${path}`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      let message: string | null = null;
      try {
        const body = (await response.json()) as { message?: unknown };
        message = shortMessage(body.message);
      } catch {
        message = null;
      }
      return { ok: false, status: response.status, message };
    }
    return { ok: true, data: (await response.json()) as T };
  } catch (error) {
    return { ok: false, status: 0, message: shortMessage(error instanceof Error ? error.message : null) };
  }
}

function connection(input: {
  state: ProviderState;
  detail: string;
  account: string | null;
  resourceCount: number | null;
}): ProviderConnection {
  const verified = input.state === "verified";
  return {
    provider: "neon",
    label: "Neon",
    state: input.state,
    verified,
    account: input.account,
    checkedAt: new Date().toISOString(),
    detail: input.detail,
    requirements: verified ? [] : credentialRequirements("neon"),
    resourceCount: input.resourceCount,
  };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

function iso(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function text(value: string | undefined, max = 200): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function failedOperations(operations: readonly NeonOperation[]): NeonOperation[] {
  return operations.filter((operation) => operation.status === "failed" || Boolean(operation.error));
}

/**
 * Discovers Neon projects, branches, databases and endpoints with the central
 * Neon API key. Every row returned here is from a Neon API response; nothing is
 * inferred from names.
 */
export async function connectNeon(credentials: CentralCredentials): Promise<{
  connection: ProviderConnection;
  resources: NeonResource[];
}> {
  const apiKey = credentials.neon.apiKey;
  if (!apiKey) {
    return {
      connection: connection({
        state: "unconfigured",
        detail: unconfiguredDetail("neon"),
        account: null,
        resourceCount: null,
      }),
      resources: [],
    };
  }

  const projects: NeonProject[] = [];
  let page = 0;
  let cursor: string | null = null;
  while (page < MAX_PAGES) {
    const query: string = `/projects?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const response: NeonResult<NeonList<NeonProject[]>> = await neonGet<NeonList<NeonProject[]>>(apiKey, query);
    if (!response.ok) {
      return {
        connection: connection({
          state: failureState(response.status),
          detail: failureDetail("Neon", response.status, response.message),
          account: null,
          resourceCount: null,
        }),
        resources: [],
      };
    }
    projects.push(...(response.data.projects ?? []));
    page += 1;
    const next: string | null = response.data.pagination?.cursor ?? response.data.cursor ?? null;
    if (!shouldFetchNextPage(page, next)) break;
    cursor = next;
  }

  const selected = projects.slice(0, MAX_PROJECTS);
  const resources: NeonResource[] = [];
  const perProject = await mapLimit(selected, 4, async (project) => {
    const base = `/projects/${encodeURIComponent(project.id)}`;
    const [branches, databases, endpoints, operations] = await Promise.all([
      neonGet<NeonList<NeonBranch[]>>(apiKey, `${base}/branches`),
      neonGet<NeonList<NeonDatabase[]>>(apiKey, `${base}/databases`),
      neonGet<NeonList<NeonEndpoint[]>>(apiKey, `${base}/endpoints`),
      neonGet<NeonList<NeonOperation[]>>(apiKey, `${base}/operations?limit=10`),
    ]);
    return { project, branches, databases, endpoints, operations };
  });

  const failures: string[] = [];
  for (const entry of perProject) {
    const projectName = text(entry.project.name) ?? entry.project.id;
    const region = text(entry.project.region_id);
    const projectId = entry.project.id;

    if (!entry.operations.ok) failures.push(`${projectName}: operations unavailable`);
    const failed = entry.operations.ok ? failedOperations(entry.operations.data.operations ?? []) : [];
    if (failed.length > 0) failures.push(`${projectName}: ${failed.length} failed operation${failed.length === 1 ? "" : "s"}`);

    const endpoints = entry.endpoints.ok ? entry.endpoints.data.endpoints ?? [] : [];
    const writeEndpoint = endpoints.find((endpoint) => endpoint.type === "read_write" && text(endpoint.host));
    const projectHost = writeEndpoint ? text(writeEndpoint.host) : null;

    resources.push({
      provider: "neon",
      type: "project",
      id: projectId,
      name: projectName,
      projectId,
      projectName,
      region,
      host: projectHost,
      database: null,
      createdAt: iso(entry.project.created_at),
      state: failed.length > 0 ? "operation failed" : entry.operations.ok ? "ok" : "operations unavailable",
    });

    if (entry.branches.ok) {
      for (const branch of entry.branches.data.branches ?? []) {
        resources.push({
          provider: "neon",
          type: "branch",
          id: branch.id,
          name: text(branch.name) ?? branch.id,
          projectId,
          projectName,
          region,
          host: null,
          database: null,
          createdAt: iso(branch.created_at),
          state: branch.default ? "default branch" : "ok",
        });
      }
    }

    if (entry.databases.ok) {
      for (const database of entry.databases.data.databases ?? []) {
        const name = text(database.name) ?? `database ${database.id ?? "unknown"}`;
        resources.push({
          provider: "neon",
          type: "database",
          id: `${projectId}:${database.branch_id ?? "branch"}:${name}`,
          name,
          projectId,
          projectName,
          region,
          host: null,
          database: name,
          createdAt: null,
          state: "ok",
        });
      }
    }

    if (!entry.branches.ok) failures.push(`${projectName}: branches unavailable`);
    if (!entry.databases.ok) failures.push(`${projectName}: databases unavailable`);
    if (!entry.endpoints.ok) failures.push(`${projectName}: endpoints unavailable`);
  }

  const trimmed = resources.slice(0, MAX_RESOURCES);
  const detail =
    failures.length > 0
      ? `Connected to Neon. ${selected.length} projects discovered; ${failures.slice(0, 3).join("; ")}.`
      : `Connected to Neon. ${selected.length} projects, ${trimmed.length} resources discovered.`;

  return {
    connection: connection({
      state: "verified",
      detail,
      account: `${selected.length} Neon project${selected.length === 1 ? "" : "s"}`,
      resourceCount: trimmed.length,
    }),
    resources: trimmed,
  };
}
