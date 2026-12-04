import type { CloudflareResource, CloudflareDeploymentSummary, ProviderConnection, ProviderState } from "@/lib/integrations/types";
import { credentialRequirements, unconfiguredDetail, type CentralCredentials } from "@/lib/integrations/credentials";
import { failureDetail, failureState } from "@/lib/integrations/neon";

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const REQUEST_TIMEOUT_MS = 12_000;
export const MAX_RESOURCES = 200;
const MAX_WORKER_DEPLOYMENT_LOOKUPS = 15;
const MAX_PAGES_DEPLOYMENT_LOOKUPS = 15;

type CloudflareEnvelope<T> = {
  success?: boolean;
  result?: T;
  errors?: Array<{ code?: number; message?: string }> | null;
  messages?: unknown;
};

type CloudflareWorker = { id?: string; name?: string; modified_on?: string; created_on?: string };
type CloudflarePagesProject = { id?: string; name?: string; subdomain?: string; created_on?: string };
type CloudflareBucket = { name?: string; creation_date?: string };
type CloudflareNamespace = { id?: string; name?: string; class?: string; script?: string };
type CloudflareWorkerDeployment = { id?: string; created_on?: string; source?: string };
type CloudflarePagesDeployment = { id?: string; created_on?: string; url?: string; environment?: string };
type CloudflareVerify = { id?: string; status?: string };

/** Cloudflare wraps every response in `{ success, result, errors }`. */
export function unwrapEnvelope<T>(body: unknown): { ok: true; result: T } | { ok: false; message: string } {
  if (!body || typeof body !== "object") return { ok: false, message: "Cloudflare returned an unreadable response." };
  const envelope = body as CloudflareEnvelope<T>;
  if (envelope.success === false) {
    const message = envelope.errors?.map((error) => error.message).filter(Boolean).join("; ");
    return { ok: false, message: message ? message.slice(0, 200) : "Cloudflare reported an unsuccessful request." };
  }
  if (!("result" in envelope)) return { ok: false, message: "Cloudflare response did not include a result." };
  return { ok: true, result: envelope.result as T };
}

type CloudflareResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string | null };

async function cloudflareGet<T>(token: string, path: string): Promise<CloudflareResult<T>> {
  try {
    const response = await fetch(`${CLOUDFLARE_API}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body: unknown = await response.json().catch(() => null);
    const unwrapped = unwrapEnvelope<T>(body);
    if (!response.ok) {
      return { ok: false, status: response.status, message: unwrapped.ok ? null : unwrapped.message };
    }
    if (!unwrapped.ok) return { ok: false, status: response.status, message: unwrapped.message };
    return { ok: true, data: unwrapped.result };
  } catch (error) {
    return { ok: false, status: 0, message: error instanceof Error ? error.message.slice(0, 200) : null };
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
    provider: "cloudflare",
    label: "Cloudflare",
    state: input.state,
    verified,
    account: input.account,
    checkedAt: new Date().toISOString(),
    detail: input.detail,
    requirements: verified ? [] : credentialRequirements("cloudflare"),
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

/** Latest Pages deployment, from the real deployment record. */
export function latestPagesDeployment(result: unknown): CloudflareDeploymentSummary | null {
  if (!result) return null;
  const record = Array.isArray(result)
    ? (result[0] as CloudflarePagesDeployment | undefined)
    : ((result as { deployments?: CloudflarePagesDeployment[] }).deployments?.[0] ?? null);
  if (!record) return null;
  const status = (record as { latest_stage?: { status?: string } }).latest_stage?.status;
  return {
    id: record.id ?? "unknown",
    status: status ?? "recorded",
    at: iso(record.created_on),
    url: text(record.url, 2048),
  };
}

/**
 * Discovers Cloudflare Workers, Pages projects, R2 buckets and Durable Object
 * namespaces in the configured account, plus each Worker's and Pages project's
 * latest deployment record.
 */
export async function connectCloudflare(credentials: CentralCredentials): Promise<{
  connection: ProviderConnection;
  resources: CloudflareResource[];
}> {
  const token = credentials.cloudflare.apiToken;
  const accountId = credentials.cloudflare.accountId;
  if (!token || !accountId) {
    return {
      connection: connection({
        state: "unconfigured",
        detail: unconfiguredDetail("cloudflare"),
        account: null,
        resourceCount: null,
      }),
      resources: [],
    };
  }

  const verify = await cloudflareGet<CloudflareVerify>(token, "/user/tokens/verify");
  if (!verify.ok) {
    return {
      connection: connection({
        state: failureState(verify.status),
        detail: failureDetail("Cloudflare", verify.status, verify.message),
        account: null,
        resourceCount: null,
      }),
      resources: [],
    };
  }
  if (verify.data.status && verify.data.status !== "active") {
    return {
      connection: connection({
        state: "unauthorized",
        detail: `Cloudflare reports the token status as "${verify.data.status.slice(0, 40)}".`,
        account: null,
        resourceCount: null,
      }),
      resources: [],
    };
  }

  const account = `/accounts/${encodeURIComponent(accountId)}`;
  const [workersResult, pagesResult, bucketsResult, namespacesResult] = await Promise.all([
    cloudflareGet<CloudflareWorker[]>(token, `${account}/workers/scripts`),
    cloudflareGet<CloudflarePagesProject[]>(token, `${account}/pages/projects`),
    cloudflareGet<CloudflareBucket[]>(token, `${account}/r2/buckets`),
    cloudflareGet<CloudflareNamespace[]>(token, `${account}/workers/durable_objects/namespaces`),
  ]);

  const failures: string[] = [];
  for (const [label, result] of [
    ["Workers", workersResult],
    ["Pages", pagesResult],
    ["R2 buckets", bucketsResult],
    ["Durable Objects", namespacesResult],
  ] as const) {
    if (!result.ok) failures.push(`${label}: ${failureDetail("Cloudflare", result.status, result.message)}`);
  }

  const workers = workersResult.ok ? (workersResult.data ?? []).slice(0, MAX_WORKER_DEPLOYMENT_LOOKUPS) : [];
  const pagesProjects = pagesResult.ok ? (pagesResult.data ?? []).slice(0, MAX_PAGES_DEPLOYMENT_LOOKUPS) : [];
  const buckets = bucketsResult.ok ? bucketsResult.data ?? [] : [];
  const namespaces = namespacesResult.ok ? namespacesResult.data ?? [] : [];

  const [workerDeployments, pagesDeployments] = await Promise.all([
    mapLimit(workers, 4, (worker) => {
      const name = worker.id ?? worker.name ?? "";
      return cloudflareGet<CloudflareWorkerDeployment[]>(
        token,
        `${account}/workers/scripts/${encodeURIComponent(name)}/deployments?per_page=1`,
      );
    }),
    mapLimit(pagesProjects, 4, (project) => {
      const name = project.name ?? project.id ?? "";
      return cloudflareGet<unknown>(token, `${account}/pages/projects/${encodeURIComponent(name)}/deployments?per_page=1`);
    }),
  ]);

  const resources: CloudflareResource[] = [];

  workers.forEach((worker, index) => {
    const name = worker.id ?? worker.name ?? "";
    if (!name) return;
    const deployments = workerDeployments[index];
    const record = deployments?.ok ? (Array.isArray(deployments.data) ? deployments.data[0] : undefined) : undefined;
    resources.push({
      provider: "cloudflare",
      type: "worker",
      id: `worker:${name}`,
      name,
      accountId,
      url: null,
      state: record ? "deployment recorded" : "no deployment listed",
      detail: record
        ? `Latest Worker deployment recorded${record.source ? ` from ${record.source}` : ""}.`
        : "Cloudflare listed this Worker script but returned no deployment record.",
      modifiedAt: iso(worker.modified_on ?? worker.created_on),
      latestDeployment: record
        ? { id: record.id ?? "unknown", status: "recorded", at: iso(record.created_on), url: null }
        : null,
    });
  });

  pagesProjects.forEach((project, index) => {
    const name = project.name ?? project.id ?? "";
    if (!name) return;
    const deploymentResult = pagesDeployments[index];
    const deployment = deploymentResult?.ok ? latestPagesDeployment(deploymentResult.data) : null;
    const url = project.subdomain ? `https://${project.subdomain}` : `https://${name}.pages.dev`;
    resources.push({
      provider: "cloudflare",
      type: "pages",
      id: `pages:${name}`,
      name,
      accountId,
      url,
      state: deployment?.status ?? "no deployment listed",
      detail: deployment
        ? `Latest Pages deployment status: ${deployment.status}.`
        : "Cloudflare listed this Pages project but returned no deployment record.",
      modifiedAt: iso(project.created_on),
      latestDeployment: deployment,
    });
  });

  for (const bucket of buckets) {
    const name = text(bucket.name);
    if (!name) continue;
    resources.push({
      provider: "cloudflare",
      type: "r2",
      id: `r2:${name}`,
      name,
      accountId,
      url: null,
      state: "listed",
      detail: bucket.creation_date ? `Bucket created ${iso(bucket.creation_date) ?? bucket.creation_date}.` : "Bucket returned by the R2 API.",
      modifiedAt: null,
      latestDeployment: null,
    });
  }

  for (const namespace of namespaces) {
    const name = text(namespace.class) ?? text(namespace.name) ?? text(namespace.id);
    if (!name) continue;
    resources.push({
      provider: "cloudflare",
      type: "durable_object",
      id: `durable_object:${namespace.id ?? name}`,
      name,
      accountId,
      url: null,
      state: "listed",
      detail: namespace.script
        ? `Durable Object namespace used by Worker ${namespace.script.slice(0, 100)}.`
        : "Durable Object namespace returned by the API.",
      modifiedAt: null,
      latestDeployment: null,
    });
  }

  const trimmed = resources.slice(0, MAX_RESOURCES);
  const failureNote =
    failures.length > 0
      ? `Some resources could not be read: ${failures.slice(0, 3).join("; ")}`
      : resources.length === 0
        ? "The account returned no Workers, Pages projects, R2 buckets or Durable Object namespaces."
        : `Latest deployment status read for ${Math.min(workers.length + pagesProjects.length, trimmed.length)} resources.`;

  return {
    connection: connection({
      state: "verified",
      detail: `Connected to Cloudflare account ${accountId.slice(0, 32)}. ${failureNote}`,
      account: accountId,
      resourceCount: trimmed.length,
    }),
    resources: trimmed,
  };
}
