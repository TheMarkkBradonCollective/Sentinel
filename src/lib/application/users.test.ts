import assert from "node:assert/strict";
import test from "node:test";
import { checkApiHealth, collectUsers, parseUserMetrics } from "@/lib/application/users";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response): { fetchImpl: typeof fetch; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function config() {
  return { endpoint: "https://app.example.com/api/sentinel/metrics", tokenEnv: "SENTINEL_METRICS_TOKEN" };
}

test("accepts finite non-negative counts and floors fractions", () => {
  const parsed = parseUserMetrics({ registeredUsers: 120, activeUsers: 12.9, newRegistrations: 3, dau: 4, wau: 9, mau: 30, activeSessions: 2, guests: 0 });
  assert.deepEqual(parsed.metrics, {
    registeredUsers: 120,
    activeUsers: 12,
    newRegistrations: 3,
    dau: 4,
    wau: 9,
    mau: 30,
    activeSessions: 2,
    guests: 0,
  });
  assert.deepEqual(parsed.rejected, []);
});

test("rejects strings, booleans, negatives, NaN and unsafe numbers", () => {
  const parsed = parseUserMetrics({
    registeredUsers: "120",
    activeUsers: -3,
    newRegistrations: Number.NaN,
    dau: Number.POSITIVE_INFINITY,
    wau: true,
    mau: Number.MAX_SAFE_INTEGER + 2,
  });
  assert.deepEqual(parsed.metrics, {});
  assert.deepEqual(parsed.rejected.sort(), ["activeUsers", "dau", "mau", "newRegistrations", "registeredUsers", "wau"]);
});

test("normalizes growth, drops invalid dates and keeps the latest 365 points", () => {
  const rows: Array<{ date: string; registered?: number; active?: number }> = Array.from({ length: 400 }, (_, index) => {
    const date = new Date(Date.UTC(2025, 0, 1 + index)).toISOString();
    return { date, registered: index };
  });
  rows.push({ date: "not-a-date", registered: 999 });
  rows.push({ date: "2026-12-01", registered: -1, active: 5 });

  const parsed = parseUserMetrics({ growth: rows });
  assert.equal(parsed.growth.length, 365);
  assert.equal(parsed.growth[364]?.date, "2026-12-01");
  assert.equal(parsed.growth[364]?.registered, null);
  assert.equal(parsed.growth[364]?.active, 5);
  // Sorted ascending: the first retained point is later than the first generated one.
  assert.ok(new Date(parsed.growth[0].date).getTime() < new Date(parsed.growth[364].date).getTime());
});

test("an application without a declared metrics endpoint is not instrumented", async () => {
  const result = await collectUsers({ config: null, token: null });
  assert.equal(result.state, "not_instrumented");
  assert.equal(result.source, "none");
  assert.equal(result.registeredUsers.value, null);
  assert.match(result.requirement ?? "", /application/);
  assert.match(result.requirement ?? "", /auth\/user database/);
});

test("a missing token refuses to call the endpoint", async () => {
  const { fetchImpl, calls } = stubFetch(() => jsonResponse({ registeredUsers: 1 }));
  const result = await collectUsers({ config: config(), token: null, fetchImpl });
  assert.equal(calls.length, 0);
  assert.equal(result.state, "unavailable");
  assert.match(result.detail, /SENTINEL_METRICS_TOKEN/);
  assert.ok(result.requirement?.includes("SENTINEL_METRICS_TOKEN"));
});

test("a rejected credential is reported as permission denied, without leaking the token", async () => {
  const token = "super-secret-token-value";
  const { fetchImpl, calls } = stubFetch(() => jsonResponse({ error: "nope" }, 401));
  const result = await collectUsers({ config: config(), token, fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, config().endpoint);
  assert.equal((calls[0]?.init?.headers as Record<string, string>).Authorization, `Bearer ${token}`);
  assert.equal(result.state, "permission_denied");
  assert.equal(result.registeredUsers.value, null);
  assert.equal(JSON.stringify(result).includes(token), false);
});

test("a missing route is not instrumented rather than failed", async () => {
  const { fetchImpl } = stubFetch(() => jsonResponse({}, 404));
  const result = await collectUsers({ config: config(), token: "t", fetchImpl });
  assert.equal(result.state, "not_instrumented");
  assert.match(result.detail, /404/);
});

test("missing fields stay explicitly unavailable and name the field", async () => {
  const { fetchImpl } = stubFetch(() => jsonResponse({ registeredUsers: 42, generatedAt: "2026-12-04T10:00:00.000Z" }));
  const result = await collectUsers({ config: config(), token: "t", fetchImpl });
  assert.equal(result.state, "available");
  assert.equal(result.source, "application_metrics_endpoint");
  assert.equal(result.registeredUsers.value, 42);
  assert.equal(result.capturedAt, "2026-12-04T10:00:00.000Z");
  assert.equal(result.activeUsers.value, null);
  assert.match(result.activeUsers.detail, /did not return active users/);
  assert.match(result.activeUsers.requirement ?? "", /activeUsers/);
});

test("invalid counts are surfaced as unavailable instead of zero", async () => {
  const { fetchImpl } = stubFetch(() => jsonResponse({ registeredUsers: "many", mau: 10 }));
  const result = await collectUsers({ config: config(), token: "t", fetchImpl });
  assert.equal(result.registeredUsers.value, null);
  assert.match(result.registeredUsers.detail, /invalid registeredUsers/);
  assert.equal(result.mau.value, 10);
});

test("an endpoint that answers without counts is unavailable", async () => {
  const { fetchImpl } = stubFetch(() => jsonResponse({ generatedAt: "2026-12-04T10:00:00.000Z" }));
  const result = await collectUsers({ config: config(), token: "t", fetchImpl });
  assert.equal(result.state, "unavailable");
  assert.match(result.detail, /no valid user counts/);
});

test("network failure and server failure are reported as failed", async () => {
  const broken = (async () => {
    throw new Error("connection refused");
  }) as unknown as typeof fetch;
  const network = await collectUsers({ config: config(), token: "t", fetchImpl: broken });
  assert.equal(network.state, "failed");
  assert.match(network.detail, /could not be reached/);

  const { fetchImpl } = stubFetch(() => jsonResponse({}, 500));
  const server = await collectUsers({ config: config(), token: "t", fetchImpl });
  assert.equal(server.state, "failed");
});

test("API health is only available when the route answers 2xx", async () => {
  const healthy = await checkApiHealth("https://app.example.com/api/health", stubFetch(() => jsonResponse({ ok: true })).fetchImpl);
  assert.equal(healthy.state, "available");
  assert.equal(healthy.httpStatus, 200);
  assert.ok(healthy.responseMs != null);

  const failing = await checkApiHealth("https://app.example.com/api/health", stubFetch(() => jsonResponse({}, 503)).fetchImpl);
  assert.equal(failing.state, "failed");
  assert.equal(failing.httpStatus, 503);

  const none = await checkApiHealth(null);
  assert.equal(none.state, "not_instrumented");
  assert.match(none.requirement ?? "", /apiHealthUrl/);
});
