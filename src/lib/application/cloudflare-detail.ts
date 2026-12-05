import type {
  CapabilityState,
  CloudflareIntelligence,
  DnsRecord,
  Metric,
  TrafficPoint,
} from "@/lib/application/types";
import type { CentralCredentials } from "@/lib/integrations/credentials";

/**
 * Deep Cloudflare telemetry for one application.
 *
 * Every number is a Cloudflare API or GraphQL response. Anything Cloudflare did
 * not answer is returned as unavailable with the permission or dataset that is
 * missing, and a failed query is never rendered as zero.
 */

const API = "https://api.cloudflare.com/client/v4";
const TIMEOUT_MS = 12_000;
const MAX_DNS = 100;
const MAX_DEPLOYMENTS = 10;
const MAX_TRAFFIC_POINTS = 30;

type InputResource = {
  type: "worker" | "pages" | "r2" | "durable_object";
  name: string;
  state: string;
  url: string | null;
  latestDeployment: { id: string; status: string; at: string | null; url: string | null } | null;
};

export type CloudflareDetailInput = {
  credentials: CentralCredentials;
  hostname: string | null;
  resources: ReadonlyArray<InputResource>;
  now?: Date;
};

type RestResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

type GraphQlResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

type Envelope<T> = { success?: boolean; result?: T; errors?: Array<{ message?: string }> | null };

type ZoneRecord = { id?: string; name?: string; status?: string; paused?: boolean };
type DnsRecordBody = { type?: string; name?: string; content?: string; proxied?: boolean };
type CertificatePack = { certificates?: Array<{ expires_on?: string }> };
type SslSetting = { value?: string; id?: string };
type QueueBody = { queue_name?: string; queue_id?: string; name?: string };

function failureState(status: number): CapabilityState {
  if (status === 401 || status === 403) return "permission_denied";
  return "failed";
}

function metric<T>(state: CapabilityState, detail: string, value: T | null = null, requirement?: string): Metric<T> {
  return { state, detail, value, ...(requirement ? { requirement } : {}) };
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown, max = 300): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

async function cfGet<T>(token: string, path: string): Promise<RestResult<T>> {
  try {
    const response = await fetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await response.json().catch(() => null)) as Envelope<T> | null;
    if (!response.ok) {
      const message = body?.errors?.map((error) => error.message).filter(Boolean).join("; ");
      return { ok: false, status: response.status, message: message?.slice(0, 200) || `Cloudflare returned HTTP ${response.status}.` };
    }
    if (!body || body.success === false || !("result" in body)) {
      const message = body?.errors?.map((error) => error.message).filter(Boolean).join("; ");
      return { ok: false, status: response.status, message: message?.slice(0, 200) || "Cloudflare returned an unreadable response." };
    }
    return { ok: true, data: body.result as T };
  } catch (error) {
    return { ok: false, status: 0, message: error instanceof Error ? error.message.slice(0, 200) : "Cloudflare request failed." };
  }
}

async function cfGraphql<T>(token: string, query: string, variables: Record<string, unknown>): Promise<GraphQlResult<T>> {
  try {
    const response = await fetch(`${API}/graphql`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({ query, variables }),
    });
    const body = (await response.json().catch(() => null)) as
      | { data?: T; errors?: Array<{ message?: string }> }
      | null;
    if (!response.ok) {
      return { ok: false, status: response.status, message: `Cloudflare GraphQL returned HTTP ${response.status}.` };
    }
    if (!body || body.errors?.length) {
      const message = body?.errors?.map((error) => error.message).filter(Boolean).join("; ");
      return { ok: false, status: response.status, message: message?.slice(0, 200) || "Cloudflare GraphQL returned errors." };
    }
    if (!body.data) return { ok: false, status: response.status, message: "Cloudflare GraphQL returned no data." };
    return { ok: true, data: body.data };
  } catch (error) {
    return { ok: false, status: 0, message: error instanceof Error ? error.message.slice(0, 200) : "Cloudflare GraphQL request failed." };
  }
}

function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / 86_400_000);
}

export function classifyCloudflareFailure(httpStatus: number): CapabilityState {
  return failureState(httpStatus);
}

export function parseDnsRecords(records: unknown): DnsRecord[] {
  if (!Array.isArray(records)) return [];
  const output: DnsRecord[] = [];
  for (const record of records) {
    if (!record || typeof record !== "object") continue;
    const body = record as DnsRecordBody;
    const type = str(body.type, 32);
    const name = str(body.name, 255);
    const content = str(body.content, 2048);
    if (!type || !name || !content) continue;
    output.push({ type, name, content, proxied: body.proxied === true });
    if (output.length >= MAX_DNS) break;
  }
  return output;
}

/** Picks the certificate that expires soonest in the future, else the latest expiry. */
export function pickCertificateExpiry(packs: unknown, now: Date): { expiresAt: string | null; daysRemaining: number | null } | null {
  if (!Array.isArray(packs)) return null;
  const expiries: Date[] = [];
  for (const pack of packs) {
    if (!pack || typeof pack !== "object") continue;
    for (const certificate of (pack as CertificatePack).certificates ?? []) {
      const parsed = certificate?.expires_on ? new Date(certificate.expires_on) : null;
      if (parsed && !Number.isNaN(parsed.getTime())) expiries.push(parsed);
    }
  }
  if (expiries.length === 0) return null;
  expiries.sort((a, b) => a.getTime() - b.getTime());
  const upcoming = expiries.find((date) => date.getTime() >= now.getTime());
  const chosen = upcoming ?? expiries[expiries.length - 1];
  return { expiresAt: chosen.toISOString(), daysRemaining: daysBetween(now, chosen) };
}

type TrafficGroup = {
  dimensions?: { date?: string };
  sum?: { requests?: number; bytes?: number; cachedRequests?: number };
  uniq?: { uniques?: number };
};

export function parseTrafficSeries(groups: unknown): {
  series: TrafficPoint[];
  totals: { requests: number; visitors: number | null; bandwidthBytes: number; cacheHitRatio: number | null };
} {
  const series: TrafficPoint[] = [];
  if (!Array.isArray(groups)) {
    return { series, totals: { requests: 0, visitors: null, bandwidthBytes: 0, cacheHitRatio: null } };
  }
  let requests = 0;
  let bandwidth = 0;
  let cached = 0;
  let visitors = 0;
  let visitorSamples = 0;
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const body = group as TrafficGroup;
    const date = str(body.dimensions?.date, 20);
    if (!date) continue;
    const dayRequests = num(body.sum?.requests) ?? 0;
    const dayBytes = num(body.sum?.bytes) ?? 0;
    const dayCached = num(body.sum?.cachedRequests) ?? 0;
    const dayVisitors = num(body.uniq?.uniques);
    requests += dayRequests;
    bandwidth += dayBytes;
    cached += dayCached;
    if (dayVisitors != null) {
      visitors += dayVisitors;
      visitorSamples += 1;
    }
    series.push({
      date,
      requests: Math.max(0, Math.round(dayRequests)),
      visitors: dayVisitors == null ? null : Math.max(0, Math.round(dayVisitors)),
      bandwidthBytes: Math.max(0, Math.round(dayBytes)),
      cacheHitRatio: dayRequests > 0 ? Math.min(1, Math.max(0, dayCached / dayRequests)) : null,
      errors: null,
    });
  }
  series.sort((a, b) => a.date.localeCompare(b.date));
  return {
    series: series.slice(-MAX_TRAFFIC_POINTS),
    totals: {
      requests: Math.round(requests),
      visitors: visitorSamples > 0 ? Math.round(visitors) : null,
      bandwidthBytes: Math.round(bandwidth),
      cacheHitRatio: requests > 0 ? Math.min(1, Math.max(0, cached / requests)) : null,
    },
  };
}

type SecurityGroup = { count?: number; dimensions?: { action?: string } };

export function parseSecurityActions(groups: unknown): { events: number; blocked: number; rateLimited: number; actions: string[] } {
  let events = 0;
  let blocked = 0;
  let rateLimited = 0;
  const actions: string[] = [];
  if (!Array.isArray(groups)) return { events, blocked, rateLimited, actions };
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const body = group as SecurityGroup;
    const count = Math.max(0, Math.round(num(body.count) ?? 0));
    const action = str(body.dimensions?.action, 40)?.toLowerCase() ?? "unknown";
    events += count;
    if (!actions.includes(action)) actions.push(action);
    if (/^(block|challenge|jschallenge|managed_challenge|connection_close)$/.test(action)) blocked += count;
    if (action === "rate_limit") rateLimited += count;
  }
  return { events: Math.round(events), blocked: Math.round(blocked), rateLimited: Math.round(rateLimited), actions };
}

type Deployment = { id: string; status: string; at: string | null; url: string | null };

export function buildDeployments(resources: ReadonlyArray<InputResource>): {
  production: Deployment | null;
  previews: Deployment[];
  history: Deployment[];
} {
  const candidates: Array<{ deployment: Deployment; successful: boolean }> = [];
  for (const resource of resources) {
    const deployment = resource.latestDeployment;
    if (!deployment) continue;
    candidates.push({
      deployment: {
        id: deployment.id,
        status: deployment.status,
        at: deployment.at,
        url: deployment.url ?? resource.url,
      },
      successful: /success|active|deployed|recorded/i.test(deployment.status),
    });
  }
  candidates.sort(
    (a, b) => (b.deployment.at ?? "").localeCompare(a.deployment.at ?? "") || Number(b.successful) - Number(a.successful),
  );
  const productionCandidate = candidates.find((entry) => entry.successful) ?? null;
  const history = candidates.slice(0, MAX_DEPLOYMENTS).map((entry) => entry.deployment);
  const previews = candidates
    .filter((entry) => entry !== productionCandidate && /preview|staging|branch/i.test(entry.deployment.status))
    .slice(0, 5)
    .map((entry) => entry.deployment);
  const production = productionCandidate?.deployment ?? null;
  return { production, previews, history };
}

const TRAFFIC_QUERY = `query SentinelTraffic($zoneTag: String!, $since: Time!, $until: Time!) {
  viewer {
    zones(filter: { zoneTag: $zoneTag }) {
      httpRequests1dGroups(limit: 7, filter: { date_geq: $since, date_leq: $until }, orderBy: [date_ASC]) {
        dimensions { date }
        sum { requests bytes cachedRequests }
        uniq { uniques }
      }
    }
  }
}`;

const SECURITY_QUERY = `query SentinelSecurity($zoneTag: String!, $since: Time!, $until: Time!) {
  viewer {
    zones(filter: { zoneTag: $zoneTag }) {
      firewallEventsAdaptiveGroups(limit: 1000, filter: { datetime_geq: $since, datetime_leq: $until }) {
        count
        dimensions { action }
      }
    }
  }
}`;

const WORKERS_QUERY = `query SentinelWorkers($accountTag: String!, $since: Time!, $until: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      workersInvocationsAdaptiveGroups(limit: 1000, filter: { datetime_geq: $since, datetime_leq: $until }) {
        sum { requests errors }
        dimensions { date }
      }
    }
  }
}`;

type TrafficResponse = { viewer?: { zones?: Array<{ httpRequests1dGroups?: unknown }> } };
type SecurityResponse = { viewer?: { zones?: Array<{ firewallEventsAdaptiveGroups?: unknown }> } };
type WorkersResponse = { viewer?: { accounts?: Array<{ workersInvocationsAdaptiveGroups?: unknown }> } };

function unavailableIntelligence(detail: string, requirement: string): CloudflareIntelligence {
  const state: CapabilityState = "unavailable";
  return {
    state,
    detail,
    requirement,
    zone: null,
    dns: metric("unavailable", detail, null, requirement),
    ssl: metric("unavailable", detail, null, requirement),
    deployments: { production: null, previews: [], history: [] },
    resources: [],
    traffic: metric("unavailable", detail, null, requirement),
    r2: metric("unavailable", detail, null, requirement),
    durableObjects: metric("unavailable", detail, null, requirement),
    queues: metric("unavailable", detail, null, requirement),
    workerErrors: metric("unavailable", detail, null, requirement),
    security: {
      events: metric("unavailable", detail, null, requirement),
      blocked: metric("unavailable", detail, null, requirement),
      rateLimited: metric("unavailable", detail, null, requirement),
      waf: metric("unavailable", detail, null, requirement),
    },
    warnings: [],
  };
}

/**
 * Reads the Cloudflare control center for one application: zone, DNS, TLS,
 * traffic, security, queues, deployments and Worker errors.
 */
export async function collectCloudflare(input: CloudflareDetailInput): Promise<CloudflareIntelligence> {
  const { credentials, hostname, resources } = input;
  const now = input.now ?? new Date();
  const token = credentials.cloudflare.apiToken;
  const accountId = credentials.cloudflare.accountId;
  if (!token || !accountId) {
    const detail = "Cloudflare credentials are not configured, so no Cloudflare metric can be read.";
    const requirement = "Set CLOUDFLARE_API_TOKEN (Workers Scripts:Read, Cloudflare Pages:Read, R2:Read, Account Settings:Read, Zone:Read, Analytics:Read) and CLOUDFLARE_ACCOUNT_ID as Worker secrets.";
    return unavailableIntelligence(detail, requirement);
  }

  const warnings: string[] = [];
  const deployments = buildDeployments(resources);
  const resourceRows: CloudflareIntelligence["resources"] = resources
    .slice(0, 50)
    .map((resource) => ({ type: resource.type, name: resource.name, state: resource.state }));

  let zone: CloudflareIntelligence["zone"] = null;
  let zoneFailure: { state: CapabilityState; detail: string } | null = null;
  if (hostname) {
    const zoneResult = await cfGet<ZoneRecord[]>(token, `/zones?name=${encodeURIComponent(hostname)}`);
    if (zoneResult.ok && zoneResult.data.length > 0) {
      const found = zoneResult.data[0];
      const id = str(found.id, 64);
      const name = str(found.name, 255);
      if (id && name) {
        zone = { id, name, status: str(found.status, 40) ?? "unknown", paused: found.paused === true };
      }
    } else if (!zoneResult.ok) {
      zoneFailure = {
        state: failureState(zoneResult.status),
        detail: `Cloudflare zone lookup for ${hostname} failed: ${zoneResult.message}`,
      };
      warnings.push(zoneFailure.detail);
    } else {
      zoneFailure = { state: "unavailable", detail: `Cloudflare returned no zone for ${hostname}; DNS and TLS cannot be read.` };
      warnings.push(zoneFailure.detail);
    }
  } else {
    warnings.push("No website hostname is declared, so the Cloudflare zone, DNS and TLS status are unknown.");
  }

  const zonePath = zone ? `/zones/${encodeURIComponent(zone.id)}` : null;
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const dateFrom = since.toISOString().slice(0, 10);
  const dateTo = now.toISOString().slice(0, 10);

  const [dnsResult, sslResult, certResult, queuesResult, trafficResult, securityResult, workersResult] = await Promise.all([
    zonePath ? cfGet<unknown[]>(token, `${zonePath}/dns_records?per_page=100`) : Promise.resolve(null),
    zonePath ? cfGet<SslSetting>(token, `${zonePath}/settings/ssl`) : Promise.resolve(null),
    zonePath ? cfGet<unknown[]>(token, `${zonePath}/ssl/certificate_packs?status=active`) : Promise.resolve(null),
    cfGet<QueueBody[]>(token, `/accounts/${encodeURIComponent(accountId)}/queues`),
    zone ? cfGraphql<TrafficResponse>(token, TRAFFIC_QUERY, { zoneTag: zone.id, since: dateFrom, until: dateTo }) : Promise.resolve(null),
    zone ? cfGraphql<SecurityResponse>(token, SECURITY_QUERY, { zoneTag: zone.id, since: `${since.toISOString()}`, until: now.toISOString() }) : Promise.resolve(null),
    cfGraphql<WorkersResponse>(token, WORKERS_QUERY, { accountTag: accountId, since: `${since.toISOString()}`, until: now.toISOString() }),
  ]);

  // DNS
  let dns: Metric<DnsRecord[]>;
  if (!zonePath) {
    dns = metric(
      "not_instrumented",
      "No Cloudflare zone is associated with this project, so DNS records cannot be read.",
      null,
      "Declare `application.website` or `application.cloudflareZone` in sentinel.json, or map the zone on the infrastructure mapping screen.",
    );
  } else if (dnsResult?.ok) {
    const records = parseDnsRecords(dnsResult.data);
    dns = metric("available", `${records.length} DNS record${records.length === 1 ? "" : "s"} returned by Cloudflare.`, records);
  } else {
    const status = dnsResult && !dnsResult.ok ? dnsResult.status : 0;
    const detail = dnsResult && !dnsResult.ok ? dnsResult.message : "DNS records could not be read.";
    dns = metric(failureState(status), detail, null, "The Cloudflare token needs Zone → DNS:Read.");
    warnings.push(`DNS records unavailable: ${detail}`);
  }

  // TLS mode + certificate expiry
  let ssl: Metric<{ mode: string | null; certExpiresAt: string | null; daysRemaining: number | null }>;
  if (!zonePath) {
    ssl = metric(
      "not_instrumented",
      "TLS status needs a Cloudflare zone for this hostname.",
      null,
      "Declare the application website in sentinel.json so Sentinel can resolve its zone.",
    );
  } else if (sslResult?.ok) {
    const mode = str(sslResult.data.value, 40);
    const expiry = certResult?.ok ? pickCertificateExpiry(certResult.data, now) : null;
    const detail = expiry
      ? `TLS mode "${mode ?? "unknown"}". Certificate expires ${expiry.expiresAt} (${expiry.daysRemaining} days).`
      : `TLS mode "${mode ?? "unknown"}". No active certificate pack was returned for this zone.`;
    ssl = metric("available", detail, {
      mode,
      certExpiresAt: expiry?.expiresAt ?? null,
      daysRemaining: expiry?.daysRemaining ?? null,
    });
  } else {
    const detail = sslResult && !sslResult.ok ? sslResult.message : "TLS settings could not be read.";
    ssl = metric(
      sslResult && !sslResult.ok ? failureState(sslResult.status) : "failed",
      detail,
      null,
      "The Cloudflare token needs Zone → SSL and Certificates:Read.",
    );
    warnings.push(`TLS status unavailable: ${detail}`);
  }

  // Queues
  let queues: Metric<{ count: number; names: string[] }>;
  if (queuesResult.ok) {
    const names = (queuesResult.data ?? [])
      .map((queue) => str(queue.queue_name, 100) ?? str(queue.name, 100))
      .filter((name): name is string => name != null)
      .slice(0, 50);
    queues = metric("available", `${names.length} Cloudflare Queue${names.length === 1 ? "" : "s"} returned.`, { count: names.length, names });
    for (const name of names) resourceRows.push({ type: "queue", name, state: "listed" });
  } else {
    queues = metric(
      failureState(queuesResult.status),
      queuesResult.message,
      null,
      "The Cloudflare token needs Account → Queues:Read.",
    );
    warnings.push(`Queues unavailable: ${queuesResult.message}`);
  }

  // Traffic
  let traffic: Metric<{
    requests: number | null;
    visitors: number | null;
    bandwidthBytes: number | null;
    cacheHitRatio: number | null;
    series: TrafficPoint[];
  }>;
  if (!zone) {
    traffic = metric(
      zoneFailure?.state ?? "not_instrumented",
      zoneFailure?.detail ?? "Traffic needs a Cloudflare zone.",
      null,
      "Declare the application website (or its Cloudflare zone) so Sentinel can query analytics.",
    );
  } else if (trafficResult?.ok) {
    const groups = trafficResult.data.viewer?.zones?.[0]?.httpRequests1dGroups;
    const parsed = parseTrafficSeries(groups);
    traffic = metric(
      "available",
      parsed.series.length > 0
        ? `${parsed.totals.requests} requests over the last ${parsed.series.length} day${parsed.series.length === 1 ? "" : "s"}; unique visitors are summed daily uniques, not a monthly figure.`
        : "Cloudflare returned no traffic groups for the last 7 days.",
      {
        requests: parsed.totals.requests,
        visitors: parsed.totals.visitors,
        bandwidthBytes: parsed.totals.bandwidthBytes,
        cacheHitRatio: parsed.totals.cacheHitRatio,
        series: parsed.series,
      },
    );
  } else {
    const result = trafficResult;
    const detail = result && !result.ok ? result.message : "Traffic analytics did not run.";
    traffic = metric(
      result && !result.ok ? failureState(result.status) : "failed",
      detail,
      null,
      "The Cloudflare token needs Zone → Analytics:Read and access to the httpRequests1dGroups dataset.",
    );
    warnings.push(`Traffic analytics unavailable: ${detail}`);
  }

  // Security
  let eventsMetric: Metric<number>;
  let blockedMetric: Metric<number>;
  let rateLimitedMetric: Metric<number>;
  const wafMetric: Metric<number> = metric(
    "unavailable",
    "The firewallEventsAdaptiveGroups dataset exposes event actions, not WAF rule identifiers, so Sentinel cannot attribute events to WAF rules.",
    null,
    "A WAF-specific analytics dataset (for example firewallEventsAdaptive with rule/source dimensions) or a Logpush job is required.",
  );
  if (!zone) {
    const detail = zoneFailure?.detail ?? "Security events need a Cloudflare zone.";
    eventsMetric = metric(zoneFailure?.state ?? "not_instrumented", detail, null, "Declare the application website so Sentinel can resolve its zone.");
    blockedMetric = metric(zoneFailure?.state ?? "not_instrumented", detail, null);
    rateLimitedMetric = metric(zoneFailure?.state ?? "not_instrumented", detail, null);
  } else if (securityResult?.ok) {
    const groups = securityResult.data.viewer?.zones?.[0]?.firewallEventsAdaptiveGroups;
    const parsed = parseSecurityActions(groups);
    eventsMetric = metric("available", `${parsed.events} security events in the last 7 days (actions: ${parsed.actions.join(", ") || "none"}).`, parsed.events);
    blockedMetric = metric(
      "available",
      `${parsed.blocked} requests blocked or challenged; derived from the event actions Cloudflare returned.`,
      parsed.blocked,
    );
    rateLimitedMetric = metric(
      parsed.actions.includes("rate_limit")
        ? "available"
        : "unavailable",
      parsed.actions.includes("rate_limit")
        ? `${parsed.rateLimited} rate-limit events in the last 7 days.`
        : "No rate-limit action appeared in the returned events; this is not proof that rate limiting is configured.",
      parsed.actions.includes("rate_limit") ? parsed.rateLimited : null,
    );
  } else {
    const result = securityResult;
    const detail = result && !result.ok ? result.message : "Security analytics did not run.";
    const state = result && !result.ok ? failureState(result.status) : "failed";
    const requirement = "The Cloudflare token needs Zone → Analytics:Read and access to the firewallEventsAdaptiveGroups dataset.";
    eventsMetric = metric(state, detail, null, requirement);
    blockedMetric = metric(state, detail, null);
    rateLimitedMetric = metric(state, detail, null);
    warnings.push(`Security analytics unavailable: ${detail}`);
  }

  // Worker errors
  let workerErrors: Metric<{ errors: number | null; series: Array<{ date: string; errors: number }> }>;
  if (workersResult.ok) {
    const groups = workersResult.data.viewer?.accounts?.[0]?.workersInvocationsAdaptiveGroups;
    let errors = 0;
    const series: Array<{ date: string; errors: number }> = [];
    if (Array.isArray(groups)) {
      for (const group of groups) {
        if (!group || typeof group !== "object") continue;
        const body = group as { sum?: { errors?: number }; dimensions?: { date?: string } };
        const count = Math.max(0, Math.round(num(body.sum?.errors) ?? 0));
        const date = str(body.dimensions?.date, 20);
        errors += count;
        if (date) series.push({ date, errors: count });
      }
    }
    series.sort((a, b) => a.date.localeCompare(b.date));
    workerErrors = metric("available", `${errors} Worker invocation errors in the last 7 days.`, { errors, series: series.slice(-MAX_TRAFFIC_POINTS) });
  } else {
    workerErrors = metric(
      failureState(workersResult.status),
      workersResult.message,
      null,
      "The Cloudflare token needs Account → Workers Scripts:Read and access to the workersInvocationsAdaptiveGroups dataset.",
    );
    warnings.push(`Worker error metrics unavailable: ${workersResult.message}`);
  }

  // R2 (resource count is verified; storage metrics are not exposed to this client)
  const r2Resources = resources.filter((resource) => resource.type === "r2");
  const r2: Metric<{ buckets: number; storageBytes: number | null; objects: number | null }> = metric(
    "available",
    `${r2Resources.length} R2 bucket${r2Resources.length === 1 ? "" : "s"} linked to this project. Cloudflare does not expose bucket storage usage through the REST endpoints Sentinel is permitted to call.`,
    { buckets: r2Resources.length, storageBytes: null, objects: null },
    "R2 storage usage requires R2 analytics (GraphQL `r2StorageAdaptiveGroups`) or a Logpush/metrics export; only bucket inventory is verified here.",
  );

  const succeeded = Boolean(zone) || queuesResult.ok || trafficResult?.ok === true || workersResult.ok;
  const failureDetail =
    zoneFailure?.detail ??
    (succeeded ? "Cloudflare answered for the resources this project declares." : "No Cloudflare request succeeded for this project.");

  return {
    state: succeeded ? "available" : "failed",
    detail: failureDetail,
    requirement: succeeded ? null : (zoneFailure ? "Check the zone name and the Cloudflare token's Zone and Account permissions." : "Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID."),
    zone,
    dns,
    ssl,
    deployments,
    resources: resourceRows,
    traffic,
    r2,
    durableObjects: metric(
      "available",
      `${resources.filter((resource) => resource.type === "durable_object").length} Durable Object namespaces linked to this project.`,
      { namespaces: resources.filter((resource) => resource.type === "durable_object").length },
    ),
    queues,
    workerErrors,
    security: { events: eventsMetric, blocked: blockedMetric, rateLimited: rateLimitedMetric, waf: wafMetric },
    warnings,
  };
}
