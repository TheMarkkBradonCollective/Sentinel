/**
 * Application-level intelligence contract.
 *
 * Every value is either observed by Sentinel, returned by a provider, or
 * explicitly marked unavailable with the instrumentation or permission that is
 * missing. Nothing here is estimated: traffic is never used as a user count,
 * and a check that did not run is never rendered as healthy.
 */

export type CapabilityState =
  | "available"
  | "unavailable"
  | "not_instrumented"
  | "permission_denied"
  | "failed";

export type Capability = {
  state: CapabilityState;
  /** Human explanation of the state, or of what is missing. */
  detail: string;
  /** Exact instrumentation, permission or configuration required, when missing. */
  requirement?: string;
};

export type Metric<T> = Capability & { value: T | null };

export type WebsiteState = "up" | "degraded" | "down" | "unverified";

export type UptimeWindow = {
  window: "24h" | "7d" | "30d";
  checks: number;
  up: number;
  percent: number | null;
};

export type WebsiteCheck = {
  at: string;
  ok: boolean;
  httpStatus: number | null;
  responseMs: number | null;
  error: string | null;
};

export type DnsRecord = { type: string; name: string; content: string; proxied: boolean };

export type WebsiteDomain = {
  host: string | null;
  dns: Metric<DnsRecord[]>;
  ssl: Metric<{ mode: string | null; issuer: string | null; expiresAt: string | null; daysRemaining: number | null }>;
};

export type AndroidRelease = {
  applicationId: string | null;
  latestTag: string | null;
  publishedAt: string | null;
  url: string | null;
  assetCount: number | null;
};

export type WebsiteIntelligence = {
  url: string | null;
  /** Whether Sentinel could perform a check at all. */
  check: Capability;
  state: WebsiteState;
  httpStatus: number | null;
  responseMs: number | null;
  checkedAt: string | null;
  uptime: UptimeWindow[];
  history: WebsiteCheck[];
  deployment: { environment: string | null; id: string | null; url: string | null; at: string | null } | null;
  version: Metric<string>;
  domain: WebsiteDomain;
  framework: Metric<{ name: string; version: string | null }>;
  environment: string | null;
  pwa: Metric<{ manifest: boolean; serviceWorker: boolean }>;
  android: Metric<AndroidRelease>;
};

export type UserGrowthPoint = { date: string; registered: number | null; active: number | null };

export type UserIntelligence = {
  /** Where the numbers came from. "none" means no application metric endpoint was observed. */
  source: "application_metrics_endpoint" | "none";
  endpoint: string | null;
  state: CapabilityState;
  detail: string;
  requirement: string | null;
  capturedAt: string | null;
  registeredUsers: Metric<number>;
  activeUsers: Metric<number>;
  newRegistrations: Metric<number>;
  dau: Metric<number>;
  wau: Metric<number>;
  mau: Metric<number>;
  activeSessions: Metric<number>;
  guests: Metric<number>;
  growth: UserGrowthPoint[];
  /** What each number means, as declared by the application contract. */
  definitions: string | null;
};

export type DatabaseIntelligence = {
  state: CapabilityState;
  detail: string;
  requirement: string | null;
  project: { id: string; name: string; region: string | null; pgVersion: number | null; createdAt: string | null } | null;
  database: string | null;
  branches: Array<{ id: string; name: string; isDefault: boolean; createdAt: string | null }>;
  compute: Metric<{ state: string; minCu: number | null; maxCu: number | null; suspendSeconds: number | null }>;
  storageBytes: Metric<number>;
  connections: Metric<{ active: number | null; limit: number | null }>;
  computeUtilization: Metric<number>;
  queryPerformance: Metric<{ p50Ms: number | null; p95Ms: number | null }>;
  slowQueries: Metric<Array<{ query: string; meanMs: number | null; calls: number | null }>>;
  errors: Metric<Array<{ action: string; at: string | null; error: string | null }>>;
  schemaChanges: Metric<Array<{ at: string | null; action: string; status: string }>>;
  migrations: Metric<{ repositoryMigrations: string[]; appliedInDatabase: number | null }>;
  backups: Metric<{ historyWindowSeconds: number | null; restoreWindowSeconds: number | null }>;
  history: Array<{ at: string; storageBytes: number | null; activeTimeSeconds: number | null }>;
};

export type TrafficPoint = { date: string; requests: number; visitors: number | null; bandwidthBytes: number | null; cacheHitRatio: number | null; errors: number | null };

export type CloudflareIntelligence = {
  state: CapabilityState;
  detail: string;
  requirement: string | null;
  zone: { id: string; name: string; status: string; paused: boolean } | null;
  dns: Metric<DnsRecord[]>;
  ssl: Metric<{ mode: string | null; certExpiresAt: string | null; daysRemaining: number | null }>;
  deployments: {
    production: { id: string; status: string; at: string | null; url: string | null } | null;
    previews: Array<{ id: string; status: string; at: string | null; url: string | null }>;
    history: Array<{ id: string; status: string; at: string | null; url: string | null }>;
  };
  resources: Array<{ type: "worker" | "pages" | "r2" | "durable_object" | "queue"; name: string; state: string }>;
  traffic: Metric<{ requests: number | null; visitors: number | null; bandwidthBytes: number | null; cacheHitRatio: number | null; series: TrafficPoint[] }>;
  r2: Metric<{ buckets: number; storageBytes: number | null; objects: number | null }>;
  durableObjects: Metric<{ namespaces: number }>;
  queues: Metric<{ count: number; names: string[] }>;
  workerErrors: Metric<{ errors: number | null; series: Array<{ date: string; errors: number }> }>;
  security: {
    events: Metric<number>;
    blocked: Metric<number>;
    rateLimited: Metric<number>;
    waf: Metric<number>;
  };
  warnings: string[];
};

export type ApiIntelligence = {
  healthEndpoint: string | null;
  state: CapabilityState;
  detail: string;
  requirement: string | null;
  httpStatus: number | null;
  responseMs: number | null;
  checkedAt: string | null;
};

export type SubsystemKey =
  | "website"
  | "users"
  | "database"
  | "cloudflare"
  | "github"
  | "api"
  | "security"
  | "deployment";

export type SubsystemStatus = "healthy" | "degraded" | "down" | "unknown";

export type SubsystemHealth = {
  key: SubsystemKey;
  label: string;
  status: SubsystemStatus;
  detail: string;
  /** "verified" when the subsystem was actually read during this pass. */
  verification: "verified" | "partial" | "unverified";
};

export type ApplicationHealth = {
  overall: SubsystemStatus;
  summary: string;
  subsystems: SubsystemHealth[];
  /** A subsystem that is down and was hidden by a healthy website is the failure this guards against. */
  worst: SubsystemKey | null;
  updatedAt: string;
};

export type ApplicationConfig = {
  website: string | null;
  apiHealthUrl: string | null;
  environment: string | null;
  /** Declared production version when the repository records one. */
  version: string | null;
  users: { endpoint: string; tokenEnv: string } | null;
  neonProject: string | null;
  cloudflareZone: string | null;
  androidApplicationId: string | null;
  notes: string[];
};

export type ApplicationIntelligence = {
  config: ApplicationConfig;
  website: WebsiteIntelligence;
  users: UserIntelligence;
  database: DatabaseIntelligence;
  cloudflare: CloudflareIntelligence;
  api: ApiIntelligence;
  health: ApplicationHealth;
  /** Every source, what was collected, what is missing. */
  coverage: Array<{
    source: string;
    state: CapabilityState;
    collected: string[];
    missing: string[];
  }>;
  capturedAt: string;
};

/** The documented contract an application implements to expose real user counts. */
export const USER_METRICS_CONTRACT = {
  method: "GET",
  response: {
    registeredUsers: "number",
    activeUsers: "number",
    newRegistrations: "number",
    dau: "number",
    wau: "number",
    mau: "number",
    activeSessions: "number",
    guests: "number",
    growth: "Array<{ date: string; registered?: number; active?: number }>",
    generatedAt: "ISO timestamp",
    definitions: "string describing how each count is derived",
  },
} as const;
