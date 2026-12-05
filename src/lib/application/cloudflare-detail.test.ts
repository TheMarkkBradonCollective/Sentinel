import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDeployments,
  classifyCloudflareFailure,
  collectCloudflare,
  parseDnsRecords,
  parseSecurityActions,
  parseTrafficSeries,
  pickCertificateExpiry,
} from "@/lib/application/cloudflare-detail";

const NOW = new Date("2026-12-05T12:00:00.000Z");

test("traffic groups become an ascending series with totals and a cache ratio", () => {
  const parsed = parseTrafficSeries([
    {
      dimensions: { date: "2026-12-04" },
      sum: { requests: 600, bytes: 1200, cachedRequests: 300 },
      uniq: { uniques: 40 },
    },
    {
      dimensions: { date: "2026-12-03" },
      sum: { requests: 400, bytes: 800, cachedRequests: 100 },
      uniq: { uniques: 25 },
    },
  ]);
  assert.deepEqual(parsed.series.map((point) => point.date), ["2026-12-03", "2026-12-04"]);
  assert.equal(parsed.totals.requests, 1000);
  assert.equal(parsed.totals.bandwidthBytes, 2000);
  assert.equal(parsed.totals.visitors, 65);
  assert.equal(parsed.totals.cacheHitRatio, 0.4);
});

test("zero requests produce a null cache ratio instead of a fake percentage", () => {
  const parsed = parseTrafficSeries([{ dimensions: { date: "2026-12-01" }, sum: { requests: 0, bytes: 0, cachedRequests: 0 } }]);
  assert.equal(parsed.totals.requests, 0);
  assert.equal(parsed.totals.cacheHitRatio, null);
  assert.equal(parsed.series[0]?.cacheHitRatio, null);
  assert.equal(parsed.totals.visitors, null);
});

test("malformed traffic payloads are ignored, never invented", () => {
  assert.deepEqual(parseTrafficSeries(null).series, []);
  assert.deepEqual(parseTrafficSeries([{ dimensions: {} }, "nope"]).series, []);
});

test("security actions map block, challenge, rate limit and leave unknown actions unclassified", () => {
  const parsed = parseSecurityActions([
    { count: 7, dimensions: { action: "block" } },
    { count: 2, dimensions: { action: "managed_challenge" } },
    { count: 3, dimensions: { action: "rate_limit" } },
    { count: 1, dimensions: { action: "log" } },
  ]);
  assert.equal(parsed.events, 13);
  assert.equal(parsed.blocked, 9);
  assert.equal(parsed.rateLimited, 3);
  assert.deepEqual(parsed.actions, ["block", "managed_challenge", "rate_limit", "log"]);
});

test("DNS records are mapped and records without name or content are dropped", () => {
  const records = parseDnsRecords([
    { type: "A", name: "loftlife.app", content: "192.0.2.10", proxied: true },
    { type: "CNAME", name: "www.loftlife.app", content: "loftlife.app" },
    { type: "TXT", name: "", content: "ignored" },
    null,
  ]);
  assert.equal(records.length, 2);
  assert.deepEqual(records[0], { type: "A", name: "loftlife.app", content: "192.0.2.10", proxied: true });
  assert.equal(records[1]?.proxied, false);
});

test("certificate expiry chooses the soonest future certificate and reports remaining days", () => {
  const packs = [
    { certificates: [{ expires_on: "2027-03-01T00:00:00.000Z" }] },
    { certificates: [{ expires_on: "2026-12-20T00:00:00.000Z" }] },
  ];
  const picked = pickCertificateExpiry(packs, NOW);
  assert.equal(picked?.expiresAt, "2026-12-20T00:00:00.000Z");
  assert.equal(picked?.daysRemaining, 15);
  assert.equal(pickCertificateExpiry([], NOW), null);
  assert.equal(pickCertificateExpiry([{ certificates: [{ expires_on: "not-a-date" }] }], NOW), null);
});

test("Cloudflare failures separate permission problems from other failures", () => {
  assert.equal(classifyCloudflareFailure(401), "permission_denied");
  assert.equal(classifyCloudflareFailure(403), "permission_denied");
  assert.equal(classifyCloudflareFailure(500), "failed");
  assert.equal(classifyCloudflareFailure(0), "failed");
});

test("deployments come only from resources that returned a real deployment record", () => {
  const deployments = buildDeployments([
    {
      type: "pages",
      name: "loftlife",
      state: "success",
      url: "https://loftlife.pages.dev",
      latestDeployment: { id: "dep-2", status: "success", at: "2026-12-05T09:00:00.000Z", url: "https://loftlife.pages.dev" },
    },
    {
      type: "worker",
      name: "guardr",
      state: "no deployment listed",
      url: null,
      latestDeployment: null,
    },
    {
      type: "worker",
      name: "frea",
      state: "recorded",
      url: null,
      latestDeployment: { id: "dep-1", status: "recorded", at: "2026-12-04T08:00:00.000Z", url: null },
    },
  ]);
  assert.equal(deployments.production?.id, "dep-2", "the newest successful deployment is production");
  assert.equal(deployments.history.length, 2);
  assert.equal(deployments.history[0]?.id, "dep-2");
  assert.equal(deployments.previews.length, 0);
});

test("without Cloudflare credentials every metric is unavailable and names the required secrets", async () => {
  const result = await collectCloudflare({
    credentials: { github: { token: null, organization: "TheMarkkBradonCollective" }, neon: { apiKey: null }, cloudflare: { apiToken: null, accountId: null } },
    hostname: "loftlife.app",
    resources: [],
    now: NOW,
  });
  assert.equal(result.state, "unavailable");
  assert.match(result.requirement ?? "", /CLOUDFLARE_API_TOKEN/);
  assert.equal(result.dns.state, "unavailable");
  assert.equal(result.traffic.value, null);
  assert.equal(result.security.events.value, null);
  assert.equal(result.deployments.history.length, 0);
  assert.deepEqual(result.resources, []);
});
