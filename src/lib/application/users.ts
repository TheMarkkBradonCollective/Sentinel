import type {
  ApiIntelligence,
  CapabilityState,
  Metric,
  UserGrowthPoint,
  UserIntelligence,
} from "@/lib/application/types";
import { USER_METRICS_CONTRACT } from "@/lib/application/types";

/**
 * User and API-health collection.
 *
 * Sentinel is not allowed to infer users from traffic or analytics. The only
 * accepted source is an endpoint the application itself exposes, backed by its
 * real authentication or user database. When that endpoint, its token or a
 * particular field is missing, the result says so instead of estimating.
 */

const REQUEST_TIMEOUT_MS = 8_000;

const COUNT_KEYS = [
  "registeredUsers",
  "activeUsers",
  "newRegistrations",
  "dau",
  "wau",
  "mau",
  "activeSessions",
  "guests",
] as const;

type CountKey = (typeof COUNT_KEYS)[number];

const COUNT_LABEL: Record<CountKey, string> = {
  registeredUsers: "total registered users",
  activeUsers: "active users",
  newRegistrations: "new registrations",
  dau: "daily active users",
  wau: "weekly active users",
  mau: "monthly active users",
  activeSessions: "active sessions",
  guests: "guest users",
};

export type UserMetricsPayload = {
  registeredUsers?: unknown;
  activeUsers?: unknown;
  newRegistrations?: unknown;
  dau?: unknown;
  wau?: unknown;
  mau?: unknown;
  activeSessions?: unknown;
  guests?: unknown;
  growth?: unknown;
  generatedAt?: unknown;
  definitions?: unknown;
};

export type ParsedUserMetrics = {
  metrics: Partial<Record<CountKey, number>>;
  growth: UserGrowthPoint[];
  generatedAt: string | null;
  definitions: string | null;
  rejected: string[];
};

const MAX_GROWTH_POINTS = 365;

function asCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const floored = Math.floor(value);
  return Number.isSafeInteger(floored) ? floored : null;
}

function asIso(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function asDateKey(value: unknown): { key: string; at: number } | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return { key: value.trim(), at: parsed.getTime() };
}

/**
 * Validates the application's metrics response. Only finite, non-negative,
 * safe integers are accepted; everything else is reported as rejected so the
 * UI can name the field rather than quietly showing a zero.
 */
export function parseUserMetrics(body: unknown): ParsedUserMetrics {
  const rejected: string[] = [];
  const metrics: Partial<Record<CountKey, number>> = {};
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { metrics, growth: [], generatedAt: null, definitions: null, rejected: ["response"] };
  }
  const payload = body as UserMetricsPayload;

  for (const key of COUNT_KEYS) {
    const raw = payload[key];
    if (raw === undefined || raw === null) continue;
    const value = asCount(raw);
    if (value == null) {
      rejected.push(key);
      continue;
    }
    metrics[key] = value;
  }

  const growth: Array<UserGrowthPoint & { at: number }> = [];
  if (Array.isArray(payload.growth)) {
    for (const row of payload.growth.slice(0, MAX_GROWTH_POINTS * 4)) {
      if (!row || typeof row !== "object") continue;
      const record = row as Record<string, unknown>;
      const date = asDateKey(record.date);
      if (!date) continue;
      const registered = asCount(record.registered);
      const active = asCount(record.active);
      growth.push({ date: date.key, registered, active, at: date.at });
    }
  }
  growth.sort((a, b) => a.at - b.at);
  const trimmedGrowth: UserGrowthPoint[] = growth
    .slice(-MAX_GROWTH_POINTS)
    .map((point) => ({ date: point.date, registered: point.registered, active: point.active }));

  const definitions =
    typeof payload.definitions === "string" && payload.definitions.trim()
      ? payload.definitions.trim().slice(0, 1000)
      : null;

  return {
    metrics,
    growth: trimmedGrowth,
    generatedAt: asIso(payload.generatedAt),
    definitions,
    rejected,
  };
}

function countMetric(value: number | null, state: CapabilityState, detail: string, requirement?: string): Metric<number> {
  return { state, value, detail, ...(requirement ? { requirement } : {}) };
}

function unavailableCounts(detail: string, requirement?: string): Record<CountKey, Metric<number>> {
  return Object.fromEntries(COUNT_KEYS.map((key) => [key, countMetric(null, "unavailable", detail, requirement)])) as Record<CountKey, Metric<number>>;
}

function buildUsers(input: {
  source: UserIntelligence["source"];
  endpoint: string | null;
  state: CapabilityState;
  detail: string;
  requirement: string | null;
  counts: Record<CountKey, Metric<number>>;
  growth?: UserGrowthPoint[];
  capturedAt?: string | null;
  definitions?: string | null;
}): UserIntelligence {
  return {
    source: input.source,
    endpoint: input.endpoint,
    state: input.state,
    detail: input.detail,
    requirement: input.requirement,
    capturedAt: input.capturedAt ?? null,
    registeredUsers: input.counts.registeredUsers,
    activeUsers: input.counts.activeUsers,
    newRegistrations: input.counts.newRegistrations,
    dau: input.counts.dau,
    wau: input.counts.wau,
    mau: input.counts.mau,
    activeSessions: input.counts.activeSessions,
    guests: input.counts.guests,
    growth: input.growth ?? [],
    definitions: input.definitions ?? null,
  };
}

function contractRequirement(): string {
  return 'Add "application": { "users": { "endpoint": "https://your-app/api/sentinel/metrics", "tokenEnv": "SENTINEL_METRICS_TOKEN" } } to sentinel.json and serve the documented JSON contract (registeredUsers, activeUsers, newRegistrations, dau, wau, mau, activeSessions, guests, growth, generatedAt, definitions) from the application\'s auth/user database.';
}

/**
 * Reads the application's user counts from its declared metrics endpoint.
 * Traffic, requests and analytics are never used as substitutes.
 */
export async function collectUsers(input: {
  config: { endpoint: string; tokenEnv: string } | null;
  token: string | null;
  fetchImpl?: typeof fetch;
}): Promise<UserIntelligence> {
  if (!input.config) {
    const detail = "No user metrics endpoint is declared for this application, so Sentinel has no source for real user counts.";
    return buildUsers({
      source: "none",
      endpoint: null,
      state: "not_instrumented",
      detail,
      requirement: contractRequirement(),
      counts: unavailableCounts(detail, contractRequirement()),
    });
  }

  const endpoint = input.config.endpoint;
  const tokenEnv = input.config.tokenEnv;
  if (!input.token) {
    const detail = `${tokenEnv} is not set, so Sentinel will not call ${endpoint}.`;
    return buildUsers({
      source: "application_metrics_endpoint",
      endpoint,
      state: "unavailable",
      detail,
      requirement: `Set ${tokenEnv} as a Worker secret with the bearer token the application expects at ${endpoint}.`,
      counts: unavailableCounts(detail, `Set ${tokenEnv} as a Worker secret.`),
    });
  }

  const doFetch = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(endpoint, {
      method: USER_METRICS_CONTRACT.method,
      headers: {
        Authorization: `Bearer ${input.token}`,
        Accept: "application/json",
        "User-Agent": "Sentinel-Command-Center",
      },
      cache: "no-store",
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const detail = `The metrics endpoint could not be reached: ${error instanceof Error ? error.message.slice(0, 200) : "network error"}.`;
    return buildUsers({
      source: "application_metrics_endpoint",
      endpoint,
      state: "failed",
      detail,
      requirement: "Confirm the URL is publicly reachable from the Worker and returns JSON within 8 seconds.",
      counts: unavailableCounts(detail),
    });
  }

  if (response.status === 401 || response.status === 403) {
    const detail = `The metrics endpoint rejected the ${tokenEnv} credential (HTTP ${response.status}).`;
    return buildUsers({
      source: "application_metrics_endpoint",
      endpoint,
      state: "permission_denied",
      detail,
      requirement: `Rotate ${tokenEnv} and grant it read access to the application's user metrics route.`,
      counts: unavailableCounts(detail),
    });
  }
  if (response.status === 404) {
    const detail = `No metrics route exists at ${endpoint} (HTTP 404).`;
    return buildUsers({
      source: "application_metrics_endpoint",
      endpoint,
      state: "not_instrumented",
      detail,
      requirement: contractRequirement(),
      counts: unavailableCounts(detail, contractRequirement()),
    });
  }
  if (!response.ok) {
    const detail = `The metrics endpoint returned HTTP ${response.status}.`;
    return buildUsers({
      source: "application_metrics_endpoint",
      endpoint,
      state: "failed",
      detail,
      requirement: "Fix the application route or its upstream dependency, then re-scan.",
      counts: unavailableCounts(detail),
    });
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    const detail = "The metrics endpoint returned a body that is not valid JSON.";
    return buildUsers({
      source: "application_metrics_endpoint",
      endpoint,
      state: "failed",
      detail,
      requirement: contractRequirement(),
      counts: unavailableCounts(detail, contractRequirement()),
    });
  }

  const parsed = parseUserMetrics(body);
  const counts = {} as Record<CountKey, Metric<number>>;
  let available = 0;

  for (const key of COUNT_KEYS) {
    const value = parsed.metrics[key];
    if (value != null) {
      available += 1;
      counts[key] = countMetric(value, "available", `Reported by ${endpoint}.`);
      continue;
    }
    if (parsed.rejected.includes(key)) {
      counts[key] = countMetric(
        null,
        "unavailable",
        `The application returned an invalid ${key} value; it must be a non-negative whole number.`,
        `Return a numeric ${key} derived from the auth/user database.`,
      );
      continue;
    }
    counts[key] = countMetric(
      null,
      "unavailable",
      `The application did not return ${COUNT_LABEL[key]}.`,
      `Include ${key} in the metrics response, derived from the auth/user database.`,
    );
  }

  const capturedAt = parsed.generatedAt ?? new Date().toISOString();
  if (available === 0) {
    const detail = "The metrics endpoint answered, but returned no valid user counts.";
    return buildUsers({
      source: "application_metrics_endpoint",
      endpoint,
      state: "unavailable",
      detail,
      requirement: contractRequirement(),
      counts,
      growth: parsed.growth,
      capturedAt,
      definitions: parsed.definitions,
    });
  }

  return buildUsers({
    source: "application_metrics_endpoint",
    endpoint,
    state: "available",
    detail: `${available} real user count${available === 1 ? "" : "s"} read from ${endpoint}.`,
    requirement: null,
    counts,
    growth: parsed.growth,
    capturedAt,
    definitions: parsed.definitions,
  });
}

/** A real request to the application's declared health route. */
export async function checkApiHealth(url: string | null, fetchImpl?: typeof fetch): Promise<ApiIntelligence> {
  if (!url) {
    return {
      healthEndpoint: null,
      state: "not_instrumented",
      detail: "No API health endpoint is declared for this application.",
      requirement:
        'Declare "application": { "apiHealthUrl": "https://your-app/api/health" } in sentinel.json; the route should return 2xx JSON while the backend is healthy.',
      httpStatus: null,
      responseMs: null,
      checkedAt: null,
    };
  }

  const doFetch = fetchImpl ?? fetch;
  const startedAt = Date.now();
  try {
    const response = await doFetch(url, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "Sentinel-Command-Center" },
      cache: "no-store",
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const responseMs = Date.now() - startedAt;
    const checkedAt = new Date().toISOString();
    if (response.ok) {
      return {
        healthEndpoint: url,
        state: "available",
        detail: `The API health route answered HTTP ${response.status} in ${responseMs} ms.`,
        requirement: null,
        httpStatus: response.status,
        responseMs,
        checkedAt,
      };
    }
    return {
      healthEndpoint: url,
      state: "failed",
      detail: `The API health route answered HTTP ${response.status} in ${responseMs} ms.`,
      requirement: "Inspect the application's health route and its backend dependencies.",
      httpStatus: response.status,
      responseMs,
      checkedAt,
    };
  } catch (error) {
    return {
      healthEndpoint: url,
      state: "failed",
      detail: `The API health route could not be reached: ${error instanceof Error ? error.message.slice(0, 200) : "network error"}.`,
      requirement: "Confirm the route is reachable from the Worker and responds within 8 seconds.",
      httpStatus: null,
      responseMs: null,
      checkedAt: new Date().toISOString(),
    };
  }
}
