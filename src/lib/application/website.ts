import type {
  AndroidRelease,
  Capability,
  Metric,
  UptimeWindow,
  WebsiteCheck,
  WebsiteDomain,
  WebsiteIntelligence,
  WebsiteState,
} from "@/lib/application/types";

/**
 * Website availability, measured directly.
 *
 * Sentinel performs the request itself. A response is only "up" when an HTTP
 * response actually arrived with a 2xx/3xx status; uptime percentages are
 * computed from stored checks, never inferred from traffic.
 */

const USER_AGENT = "Sentinel-Monitor/1.0 (+https://sentinel.themarkkbrandoncollective.workers.dev)";
const TIMEOUT_MS = 10_000;
const SLOW_MS = 2_500;

type FetchLike = typeof fetch;
type Clock = () => number;

function text(value: string | null | undefined, max = 500): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function normalizeUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function metric<T>(state: Metric<T>["state"], detail: string, value: T | null = null, requirement?: string): Metric<T> {
  return { state, detail, value, ...(requirement ? { requirement } : {}) };
}

function capability(state: Capability["state"], detail: string, requirement?: string): Capability {
  return { state, detail, ...(requirement ? { requirement } : {}) };
}

/** Whether an HTTP result counts as available for uptime. 4xx/5xx do not. */
function isOkStatus(status: number | null): boolean {
  return status != null && status >= 200 && status < 400;
}

export async function checkWebsite(
  url: string,
  fetchImpl: FetchLike = fetch,
  clock: Clock = () => performance.now(),
): Promise<{ state: WebsiteState; httpStatus: number | null; responseMs: number | null; checkedAt: string; error: string | null }> {
  const checkedAt = new Date().toISOString();
  const normalized = normalizeUrl(url);
  if (!normalized) {
    return { state: "unverified", httpStatus: null, responseMs: null, checkedAt, error: "The website URL is not a valid http(s) URL." };
  }
  const started = clock();
  try {
    const response = await fetchImpl(normalized, {
      method: "GET",
      redirect: "follow",
      cache: "no-store",
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const responseMs = Math.max(0, Math.round(clock() - started));
    const status = Number.isFinite(response.status) ? response.status : null;
    let state: WebsiteState;
    if (status == null || status >= 500) state = "down";
    else if (status >= 400 || responseMs > SLOW_MS) state = "degraded";
    else state = "up";
    return {
      state,
      httpStatus: status,
      responseMs,
      checkedAt,
      error: status == null ? "The response did not include an HTTP status." : null,
    };
  } catch (error) {
    const responseMs = Math.max(0, Math.round(clock() - started));
    const message = error instanceof Error ? error.message : "The website did not respond.";
    return {
      state: "down",
      httpStatus: null,
      responseMs,
      checkedAt,
      error: text(message, 300) ?? "The website did not respond.",
    };
  }
}

/** Availability per window, from stored checks only. */
export function buildUptime(history: readonly WebsiteCheck[], now: Date = new Date()): UptimeWindow[] {
  const windows: Array<{ window: UptimeWindow["window"]; ms: number }> = [
    { window: "24h", ms: 24 * 60 * 60 * 1000 },
    { window: "7d", ms: 7 * 24 * 60 * 60 * 1000 },
    { window: "30d", ms: 30 * 24 * 60 * 60 * 1000 },
  ];
  const nowMs = now.getTime();
  return windows.map(({ window, ms }) => {
    const cutoff = nowMs - ms;
    const rows = history.filter((entry) => {
      const at = new Date(entry.at).getTime();
      return Number.isFinite(at) && at >= cutoff && at <= nowMs;
    });
    const up = rows.filter((entry) => entry.ok).length;
    return {
      window,
      checks: rows.length,
      up,
      percent: rows.length === 0 ? null : Math.round((up / rows.length) * 1000) / 10,
    };
  });
}

/** Down if the last check failed, degraded when most of the recent checks failed. */
export function classify(history: readonly WebsiteCheck[]): WebsiteState {
  if (history.length === 0) return "unverified";
  const latest = history[history.length - 1];
  if (!latest.ok) return "down";
  const recent = history.slice(-10);
  const failures = recent.filter((entry) => !entry.ok).length;
  return failures * 2 >= recent.length ? "degraded" : "up";
}

const FRAMEWORKS: Array<{ key: string; name: string }> = [
  { key: "next", name: "Next.js" },
  { key: "@remix-run/react", name: "Remix" },
  { key: "@sveltejs/kit", name: "SvelteKit" },
  { key: "nuxt", name: "Nuxt" },
  { key: "@angular/core", name: "Angular" },
  { key: "astro", name: "Astro" },
  { key: "solid-js", name: "Solid" },
  { key: "svelte", name: "Svelte" },
  { key: "vue", name: "Vue" },
  { key: "react", name: "React" },
];

export function detectFramework(files: Record<string, string>): { name: string; version: string | null } | null {
  const raw = files["package.json"];
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const dependencies = record.dependencies && typeof record.dependencies === "object" ? (record.dependencies as Record<string, unknown>) : {};
  const devDependencies = record.devDependencies && typeof record.devDependencies === "object" ? (record.devDependencies as Record<string, unknown>) : {};
  for (const framework of FRAMEWORKS) {
    const declared = dependencies[framework.key] ?? devDependencies[framework.key];
    if (typeof declared === "string") {
      return { name: framework.name, version: declared.slice(0, 40) };
    }
  }
  return null;
}

export function detectPwa(treePaths: readonly string[], files: Record<string, string>): { manifest: boolean; serviceWorker: boolean } {
  const paths = new Set(treePaths.map((path) => path.replace(/^\.\//, "")));
  const manifest =
    ["public/manifest.json", "public/manifest.webmanifest", "app/manifest.ts", "app/manifest.js", "src/app/manifest.ts", "src/app/manifest.js"].some((path) =>
      paths.has(path),
    ) || Object.keys(files).some((path) => /^(public\/manifest\.(json|webmanifest)|(src\/)?app\/manifest\.(ts|js))$/.test(path));
  const serviceWorkerFiles = [
    "public/sw.js",
    "public/service-worker.js",
    "src/service-worker.ts",
    "src/service-worker.js",
    "src/sw.ts",
    "src/sw.js",
  ].some((path) => paths.has(path));
  let pwaDependency = false;
  try {
    const parsed = JSON.parse(files["package.json"] ?? "{}") as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
    const names = [...Object.keys(parsed.dependencies ?? {}), ...Object.keys(parsed.devDependencies ?? {})];
    pwaDependency = names.some((name) => /^(workbox-|next-pwa$|@ducanh2912\/next-pwa$)/.test(name));
  } catch {
    pwaDependency = false;
  }
  return { manifest, serviceWorker: serviceWorkerFiles || pwaDependency };
}

export function detectAndroid(input: {
  treePaths: readonly string[];
  buildGradle: string | null;
  releases: ReadonlyArray<{
    tag_name: string;
    name: string | null;
    published_at: string | null;
    html_url: string;
    assets?: Array<{ name?: string }>;
  }>;
}): AndroidRelease | null {
  const hasAndroid = input.treePaths.some((path) => path.startsWith("android/")) || input.buildGradle != null;
  if (!hasAndroid) return null;
  const applicationIdMatch = input.buildGradle ? /applicationId\s+["']([^"']+)["']/.exec(input.buildGradle) : null;
  const applicationId = applicationIdMatch ? text(applicationIdMatch[1], 200) : null;
  const withAssets = input.releases.find((release) =>
    (release.assets ?? []).some((asset) => /\.(apk|aab)$/i.test(asset.name ?? "")),
  );
  const latest = withAssets ?? input.releases[0] ?? null;
  if (!latest) {
    return { applicationId, latestTag: null, publishedAt: null, url: null, assetCount: null };
  }
  return {
    applicationId,
    latestTag: text(latest.tag_name, 120),
    publishedAt: text(latest.published_at, 40),
    url: text(latest.html_url, 2048),
    assetCount: latest.assets ? latest.assets.length : null,
  };
}

export async function collectWebsite(input: {
  url: string | null;
  apiHealthUrl: string | null;
  history: readonly WebsiteCheck[];
  deployment: { environment: string | null; id: string | null; url: string | null; at: string | null } | null;
  version: string | null;
  domain: WebsiteDomain;
  framework: { name: string; version: string | null } | null;
  environment: string | null;
  pwa: { manifest: boolean; serviceWorker: boolean } | null;
  android: AndroidRelease | null;
  now?: Date;
  fetchImpl?: FetchLike;
  clock?: Clock;
}): Promise<WebsiteIntelligence> {
  const versionMetric: Metric<string> = input.version
    ? metric("available", `Version ${input.version} reported by the application.`, input.version)
    : metric("not_instrumented", "No production version is observable yet.", null, "Expose a version endpoint or declare application.version in sentinel.json.");
  const frameworkMetric: Metric<{ name: string; version: string | null }> = input.framework
    ? metric("available", `Detected ${input.framework.name}${input.framework.version ? ` ${input.framework.version}` : ""} from package.json.`, input.framework)
    : metric("unavailable", "No recognised frontend framework was found in package.json.", null);
  const pwaMetric: Metric<{ manifest: boolean; serviceWorker: boolean }> = input.pwa
    ? metric("available", input.pwa.manifest || input.pwa.serviceWorker ? "PWA assets were found in the repository." : "No PWA manifest or service worker was found.", input.pwa)
    : metric("unavailable", "The repository tree could not be read, so PWA assets could not be checked.", null);
  const androidMetric: Metric<AndroidRelease> = input.android
    ? metric("available", input.android.latestTag ? `Android build ${input.android.latestTag} is published.` : "An Android project exists but no release is published.", input.android)
    : metric("not_instrumented", "No Android project or release was found for this application.", null, "Add an android/ project with a build.gradle, or publish a release with an .apk/.aab asset.");

  if (!input.url) {
    return {
      url: null,
      check: capability("not_instrumented", "No website URL is declared for this application.", "Add application.website to the repository's sentinel.json (for example https://app.example.com)."),
      state: "unverified",
      httpStatus: null,
      responseMs: null,
      checkedAt: null,
      uptime: buildUptime(input.history, input.now),
      history: [...input.history],
      deployment: input.deployment,
      version: versionMetric,
      domain: input.domain,
      framework: frameworkMetric,
      environment: input.environment,
      pwa: pwaMetric,
      android: androidMetric,
    };
  }

  const result = await checkWebsite(input.url, input.fetchImpl ?? fetch, input.clock ?? (() => performance.now()));
  const check: WebsiteCheck = {
    at: result.checkedAt,
    ok: isOkStatus(result.httpStatus),
    httpStatus: result.httpStatus,
    responseMs: result.responseMs,
    error: result.error,
  };
  const history = [...input.history.slice(-199), check];
  const checkCapability: Capability =
    result.httpStatus != null
      ? capability(
          "available",
          `HTTP ${result.httpStatus} in ${result.responseMs ?? "?"} ms at ${result.checkedAt}.`,
        )
      : capability("failed", result.error ?? "The website did not respond.", "Confirm the URL is correct and reachable from the public internet.");

  return {
    url: input.url,
    check: checkCapability,
    state: result.state,
    httpStatus: result.httpStatus,
    responseMs: result.responseMs,
    checkedAt: result.checkedAt,
    uptime: buildUptime(history, input.now),
    history,
    deployment: input.deployment,
    version: versionMetric,
    domain: input.domain,
    framework: frameworkMetric,
    environment: input.environment,
    pwa: pwaMetric,
    android: androidMetric,
  };
}

export const __testing = { normalizeUrl, isOkStatus, SLOW_MS };
