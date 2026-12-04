import assert from "node:assert/strict";
import test from "node:test";
import { connectNeon, failureDetail, failureState, MAX_PAGES, shouldFetchNextPage } from "./neon";
import { connectCloudflare, latestPagesDeployment, unwrapEnvelope } from "./cloudflare";
import type { CentralCredentials } from "./credentials";

function emptyCredentials(): CentralCredentials {
  return {
    github: { token: null, organization: "TheMarkkBradonCollective" },
    neon: { apiKey: null },
    cloudflare: { apiToken: null, accountId: null },
  };
}

test("provider failures map to explicit states", () => {
  assert.equal(failureState(401), "unauthorized");
  assert.equal(failureState(403), "unauthorized");
  assert.equal(failureState(429), "rate_limited");
  assert.equal(failureState(500), "error");
  assert.equal(failureState(0), "error");
});

test("failure details name the provider and status without echoing credentials", () => {
  const unauthorized = failureDetail("Neon", 401, "bad key");
  assert.match(unauthorized, /Neon/);
  assert.match(unauthorized, /401/);
  assert.match(unauthorized, /bad key/);
  assert.doesNotMatch(failureDetail("Cloudflare", 500, null), /Bearer|token=/i);
  assert.match(failureDetail("Cloudflare", 429, null), /rate-limited/);
});

test("Neon pagination stops at the page cap or when no cursor is returned", () => {
  assert.equal(MAX_PAGES, 3);
  assert.equal(shouldFetchNextPage(0, "cursor-1"), true);
  assert.equal(shouldFetchNextPage(2, "cursor-3"), true);
  assert.equal(shouldFetchNextPage(3, "cursor-4"), false);
  assert.equal(shouldFetchNextPage(0, null), false);
  assert.equal(shouldFetchNextPage(0, ""), false);
});

test("Cloudflare envelopes unwrap successes and surface API errors", () => {
  assert.deepEqual(unwrapEnvelope<{ id: string }>({ success: true, result: { id: "abc" } }), {
    ok: true,
    result: { id: "abc" },
  });
  const failure = unwrapEnvelope({ success: false, errors: [{ message: "Authentication error" }] });
  assert.equal(failure.ok, false);
  assert.equal(failure.ok ? "" : failure.message, "Authentication error");
  assert.equal(unwrapEnvelope(null).ok, false);
});

test("Pages deployments read both array and wrapped responses", () => {
  const direct = latestPagesDeployment([
    { id: "dep-1", created_on: "2026-01-02T03:04:05.000Z", url: "https://abc.pages.dev" },
  ]);
  assert.equal(direct?.id, "dep-1");
  assert.equal(direct?.url, "https://abc.pages.dev");

  const wrapped = latestPagesDeployment({
    deployments: [{ id: "dep-2", created_on: "2026-01-03T00:00:00.000Z", latest_stage: { status: "failure" } }],
  });
  assert.equal(wrapped?.status, "failure");
  assert.equal(latestPagesDeployment([]), null);
});

test("unconfigured providers return no resources and name the exact secret", async () => {
  const neon = await connectNeon(emptyCredentials());
  assert.equal(neon.connection.state, "unconfigured");
  assert.equal(neon.connection.verified, false);
  assert.equal(neon.resources.length, 0);
  assert.deepEqual(neon.connection.requirements.map((requirement) => requirement.env), ["NEON_API_KEY"]);

  const cloudflare = await connectCloudflare(emptyCredentials());
  assert.equal(cloudflare.connection.state, "unconfigured");
  assert.equal(cloudflare.connection.verified, false);
  assert.equal(cloudflare.resources.length, 0);
  assert.deepEqual(
    cloudflare.connection.requirements.map((requirement) => requirement.env),
    ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"],
  );
});

test("a token without an account id is still unconfigured for Cloudflare", async () => {
  const credentials = emptyCredentials();
  credentials.cloudflare.apiToken = "present-but-unusable-without-account";
  const cloudflare = await connectCloudflare(credentials);
  assert.equal(cloudflare.connection.state, "unconfigured");
  assert.equal(cloudflare.resources.length, 0);
});
