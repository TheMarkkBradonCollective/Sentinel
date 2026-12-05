import assert from "node:assert/strict";
import test from "node:test";
import { computeApplicationHealth, __testing } from "@/lib/application/health";
import type {
  ApiIntelligence,
  CloudflareIntelligence,
  DatabaseIntelligence,
  UserIntelligence,
  WebsiteIntelligence,
} from "@/lib/application/types";

const website = (state: WebsiteIntelligence["state"]): WebsiteIntelligence => ({
  url: "https://loftlife.example",
  check: { state: "available", detail: "Checked." },
  state,
  httpStatus: state === "up" ? 200 : state === "down" ? 503 : 404,
  responseMs: 120,
  checkedAt: "2026-12-05T09:00:00.000Z",
  uptime: [],
  history: [],
  deployment: null,
  version: { state: "not_instrumented", detail: "none", value: null },
  domain: {
    host: "loftlife.example",
    dns: { state: "available", detail: "dns", value: [] },
    ssl: { state: "available", detail: "ssl", value: { mode: "full", issuer: null, expiresAt: null, daysRemaining: 80 } },
  },
  framework: { state: "available", detail: "next", value: { name: "Next.js", version: "15.5.6" } },
  environment: "production",
  pwa: { state: "available", detail: "pwa", value: { manifest: true, serviceWorker: true } },
  android: { state: "not_instrumented", detail: "none", value: null },
});

const users = (value: number | null): UserIntelligence => ({
  source: value == null ? "none" : "application_metrics_endpoint",
  endpoint: value == null ? null : "https://loftlife.example/api/sentinel/metrics",
  state: value == null ? "not_instrumented" : "available",
  detail: value == null ? "No metrics endpoint." : "Reported by the application.",
  requirement: value == null ? "Instrument the application." : null,
  capturedAt: "2026-12-05T09:00:00.000Z",
  registeredUsers: { state: value == null ? "unavailable" : "available", detail: "", value },
  activeUsers: { state: "unavailable", detail: "", value: null },
  newRegistrations: { state: "unavailable", detail: "", value: null },
  dau: { state: "unavailable", detail: "", value: null },
  wau: { state: "unavailable", detail: "", value: null },
  mau: { state: "unavailable", detail: "", value: null },
  activeSessions: { state: "unavailable", detail: "", value: null },
  guests: { state: "unavailable", detail: "", value: null },
  growth: [],
  definitions: null,
});

const database = (errors: number, state: DatabaseIntelligence["state"] = "available"): DatabaseIntelligence => ({
  state,
  detail: state === "available" ? "Neon project loftlife is available." : "NEON_API_KEY is not configured.",
  requirement: state === "available" ? null : "Set NEON_API_KEY.",
  project: state === "available" ? { id: "p", name: "loftlife", region: "aws-eu", pgVersion: 17, createdAt: null } : null,
  database: "loftlife",
  branches: [],
  compute: { state: "available", detail: "", value: { state: "active", minCu: 0.25, maxCu: 1, suspendSeconds: 300 } },
  storageBytes: { state: "available", detail: "", value: 1024 },
  connections: { state: "unavailable", detail: "not exposed", value: null },
  computeUtilization: { state: "unavailable", detail: "not exposed", value: null },
  queryPerformance: { state: "unavailable", detail: "not exposed", value: null },
  slowQueries: { state: "unavailable", detail: "not exposed", value: null },
  errors: {
    state: errors > 0 ? "available" : "available",
    detail: "",
    value: Array.from({ length: errors }, (_, index) => ({ action: `migration-${index}`, at: null, error: "boom" })),
  },
  schemaChanges: { state: "unavailable", detail: "", value: null },
  migrations: { state: "unavailable", detail: "", value: null },
  backups: { state: "unavailable", detail: "", value: null },
  history: [],
});

const cloudflare = (deploymentStatus: string | null, zoneStatus = "active"): CloudflareIntelligence => ({
  state: "available",
  detail: "Connected to Cloudflare.",
  requirement: null,
  zone: { id: "z", name: "loftlife.example", status: zoneStatus, paused: false },
  dns: { state: "available", detail: "", value: [] },
  ssl: { state: "available", detail: "", value: { mode: "full", certExpiresAt: null, daysRemaining: 80 } },
  deployments: {
    production: deploymentStatus ? { id: "d", status: deploymentStatus, at: null, url: null } : null,
    previews: [],
    history: [],
  },
  resources: [],
  traffic: { state: "available", detail: "", value: { requests: 10, visitors: 5, bandwidthBytes: 100, cacheHitRatio: 0.5, series: [] } },
  r2: { state: "unavailable", detail: "", value: null },
  durableObjects: { state: "available", detail: "", value: { namespaces: 0 } },
  queues: { state: "available", detail: "", value: { count: 0, names: [] } },
  workerErrors: { state: "available", detail: "", value: { errors: 0, series: [] } },
  security: {
    events: { state: "available", detail: "", value: 0 },
    blocked: { state: "available", detail: "", value: 0 },
    rateLimited: { state: "available", detail: "", value: 0 },
    waf: { state: "unavailable", detail: "", value: null },
  },
  warnings: [],
});

const api = (state: ApiIntelligence["state"]): ApiIntelligence => ({
  healthEndpoint: "https://loftlife.example/api/health",
  state,
  detail: state === "available" ? "Health check answered 200." : "No health endpoint is declared.",
  requirement: state === "available" ? null : "Declare application.apiHealthUrl.",
  httpStatus: state === "available" ? 200 : null,
  responseMs: state === "available" ? 40 : null,
  checkedAt: "2026-12-05T09:00:00.000Z",
});

const base = {
  projectHealth: "healthy" as const,
  findings: [],
  latestGithubDeployment: { state: "success", at: null },
};

test("a healthy website never hides a failing database", () => {
  const health = computeApplicationHealth({
    ...base,
    website: website("up"),
    users: users(120),
    database: database(2),
    cloudflare: cloudflare("success"),
    api: api("available"),
  });
  assert.equal(health.overall, "degraded");
  assert.equal(health.worst, "database");
  const db = health.subsystems.find((entry) => entry.key === "database");
  assert.equal(db?.status, "degraded");
  assert.match(health.summary, /degraded/);
});

test("a down website makes the application down even when everything else is healthy", () => {
  const health = computeApplicationHealth({
    ...base,
    website: website("down"),
    users: users(10),
    database: database(0),
    cloudflare: cloudflare("success"),
    api: api("available"),
  });
  assert.equal(health.overall, "down");
  assert.equal(health.worst, "website");
});

test("failed deployments and a paused zone degrade without claiming the app is down", () => {
  const health = computeApplicationHealth({
    ...base,
    website: website("up"),
    users: users(10),
    database: database(0),
    cloudflare: cloudflare("failure", "pending"),
    api: api("available"),
  });
  assert.equal(health.overall, "degraded");
  assert.equal(health.subsystems.find((entry) => entry.key === "deployment")?.status, "degraded");
  assert.equal(health.subsystems.find((entry) => entry.key === "cloudflare")?.status, "degraded");
});

test("uninstrumented sources are unknown, not healthy and not failing", () => {
  const health = computeApplicationHealth({
    ...base,
    website: website("up"),
    users: users(null),
    database: database(0, "unavailable"),
    cloudflare: cloudflare("success"),
    api: api("not_instrumented"),
  });
  assert.equal(health.subsystems.find((entry) => entry.key === "users")?.status, "unknown");
  assert.equal(health.subsystems.find((entry) => entry.key === "users")?.verification, "unverified");
  assert.equal(health.subsystems.find((entry) => entry.key === "api")?.status, "unknown");
  assert.equal(health.overall, "healthy", "unknown instrumentation must not be reported as a failure");
  assert.match(health.summary, /not instrumented/);
});

test("nothing verified produces an unknown overall status", () => {
  const health = computeApplicationHealth({
    ...base,
    projectHealth: "unknown",
    website: { ...website("unverified"), check: { state: "not_instrumented", detail: "No website URL is declared." } },
    users: users(null),
    database: database(0, "unavailable"),
    cloudflare: { ...cloudflare(null), state: "unavailable", zone: null },
    api: api("not_instrumented"),
    latestGithubDeployment: null,
  });
  assert.equal(health.overall, "unknown");
  assert.equal(health.worst, null);
});

test("worstStatus ordering is down, degraded, healthy, unknown", () => {
  assert.equal(__testing.worstStatus(["unknown", "healthy"]), "healthy");
  assert.equal(__testing.worstStatus(["unknown", "degraded", "healthy"]), "degraded");
  assert.equal(__testing.worstStatus(["degraded", "down"]), "down");
  assert.equal(__testing.worstStatus(["unknown", "unknown"]), "unknown");
});
