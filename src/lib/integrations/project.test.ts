import assert from "node:assert/strict";
import test from "node:test";
import { buildInfrastructureFindings, infrastructureFor, verificationNote } from "@/lib/integrations/project";
import type { InfrastructureDiscovery, ProviderConnection, ProviderState } from "@/lib/integrations/types";

function connection(provider: ProviderConnection["provider"], state: ProviderState): ProviderConnection {
  return {
    provider,
    label: provider,
    state,
    verified: state === "verified",
    account: provider === "github" ? "@org" : null,
    checkedAt: "2026-12-04T10:00:00.000Z",
    detail: `${provider} ${state}`,
    requirements: [],
    resourceCount: state === "verified" ? 1 : null,
  };
}

function discoveryWith(confidence: "confirmed" | "suggested"): InfrastructureDiscovery {
  return {
    connections: [connection("github", "verified"), connection("neon", "verified"), connection("cloudflare", "verified")],
    resources: [],
    links: [
      {
        repositoryFullName: "TheMarkkBradonCollective/sentinel",
        link: {
          confidence,
          method: confidence === "confirmed" ? "metadata_file" : "naming",
          evidence: "sentinel.json declares worker sentinel",
          resource: {
            provider: "cloudflare",
            type: "worker",
            id: "worker-sentinel",
            name: "sentinel",
            accountId: "acc",
            url: "https://sentinel.example.workers.dev",
            state: "deployed",
            detail: "script",
            modifiedAt: null,
            latestDeployment: { id: "dep-1", status: "failure", at: "2026-12-04T09:00:00.000Z", url: null },
          },
        },
      },
      {
        repositoryFullName: "TheMarkkBradonCollective/sentinel",
        link: {
          confidence,
          method: "config_file",
          evidence: "wrangler.jsonc declares neon project sentinel",
          resource: {
            provider: "neon",
            type: "project",
            id: "neon-sentinel",
            name: "sentinel",
            projectId: "neon-sentinel",
            projectName: "sentinel",
            region: "aws-eu-central-1",
            host: null,
            database: null,
            createdAt: null,
            state: confidence === "confirmed" ? "operation failed" : "ok",
          },
        },
      },
    ],
    unmatched: [],
    repositories: [],
    capturedAt: "2026-12-04T10:00:00.000Z",
    warnings: [],
  };
}

test("a failed deployment only becomes a finding when the link is confirmed", () => {
  const confirmed = buildInfrastructureFindings(infrastructureFor("TheMarkkBradonCollective/sentinel", discoveryWith("confirmed")), "2026-12-04T10:00:00.000Z");
  assert.equal(confirmed.length, 2);
  assert.deepEqual(confirmed.map((finding) => finding.category), ["infrastructure", "infrastructure"]);
  assert.ok(confirmed.every((finding) => finding.severity === "high"));

  const suggested = buildInfrastructureFindings(infrastructureFor("TheMarkkBradonCollective/sentinel", discoveryWith("suggested")), "2026-12-04T10:00:00.000Z");
  assert.equal(suggested.length, 0, "name-only suggestions must never change health");
});

test("verification is complete only when both cloud providers are confirmed and verified", () => {
  const complete = infrastructureFor("TheMarkkBradonCollective/sentinel", discoveryWith("confirmed"));
  assert.equal(complete.verification, "complete");
  assert.equal(verificationNote(complete), "GitHub, Neon and Cloudflare are verified for this project.");

  const partial = infrastructureFor("TheMarkkBradonCollective/sentinel", discoveryWith("suggested"));
  assert.equal(partial.verification, "partial");
  assert.equal(partial.cloudflare.state, "linked");
  assert.equal(partial.cloudflare.links.filter((link) => link.confidence === "confirmed").length, 0);
  assert.match(verificationNote(partial), /reflects GitHub only/);
});

test("an unverified provider is reported as unavailable, never as linked", () => {
  const discovery = discoveryWith("confirmed");
  discovery.connections = [connection("github", "verified"), connection("neon", "unconfigured"), connection("cloudflare", "verified")];
  const infrastructure = infrastructureFor("TheMarkkBradonCollective/sentinel", discovery);
  assert.equal(infrastructure.neon.state, "provider_unavailable");
  assert.equal(infrastructure.neon.detail, "neon unconfigured");
  assert.equal(infrastructure.verification, "partial");
});

test("a repository with no declared resources is not linked, and a missing discovery says so", () => {
  const discovery = discoveryWith("confirmed");
  const other = infrastructureFor("TheMarkkBradonCollective/other", discovery);
  assert.equal(other.cloudflare.state, "not_linked");
  assert.equal(other.neon.state, "not_linked");
  assert.equal(other.verification, "partial");

  const missing = infrastructureFor("TheMarkkBradonCollective/sentinel", null);
  assert.equal(missing.verification, "partial");
  assert.equal(missing.neon.state, "provider_unavailable");
  assert.match(missing.github.detail, /did not run/);
  assert.equal(buildInfrastructureFindings(missing, "2026-12-04T10:00:00.000Z").length, 0);
});
