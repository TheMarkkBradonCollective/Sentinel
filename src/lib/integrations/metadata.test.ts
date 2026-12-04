import assert from "node:assert/strict";
import test from "node:test";
import {
  declaredFromSources,
  matchResources,
  normalizeResourceName,
  parsePackageName,
  parseSentinelMetadata,
  parseWranglerConfig,
  stripJsonComments,
} from "./metadata";
import type { CloudflareResource, InfrastructureResource, NeonResource } from "@/lib/integrations/types";

function worker(name: string): CloudflareResource {
  return {
    provider: "cloudflare",
    type: "worker",
    id: `worker-${name}`,
    name,
    accountId: "acct",
    url: null,
    state: "deployed",
    detail: "Worker script",
    modifiedAt: null,
    latestDeployment: null,
  };
}

function bucket(name: string): CloudflareResource {
  return { ...worker(name), type: "r2", id: `r2-${name}` };
}

function neonProject(name: string): NeonResource {
  return {
    provider: "neon",
    type: "project",
    id: `neon-${name}`,
    name,
    projectId: `neon-${name}`,
    projectName: name,
    region: "aws-eu-central-1",
    host: null,
    database: null,
    createdAt: null,
    state: "ready",
  };
}

const NO_DECLARATIONS = {
  neonProjects: [],
  workers: [],
  pages: [],
  r2: [],
  durableObjects: [],
};

test("parseSentinelMetadata accepts the object form", () => {
  const parsed = parseSentinelMetadata(
    JSON.stringify({
      neon: { projects: ["sentinel", " sentinel ", "billing"] },
      cloudflare: { workers: ["sentinel"], r2: ["uploads"], durableObjects: ["Rooms"] },
    }),
  );
  assert.deepEqual(parsed, {
    neonProjects: ["sentinel", "billing"],
    workers: ["sentinel"],
    pages: [],
    r2: ["uploads"],
    durableObjects: ["Rooms"],
  });
});

test("parseSentinelMetadata accepts the array shorthand and ignores junk", () => {
  const parsed = parseSentinelMetadata(
    JSON.stringify({ neon: ["billing", 42, null, "billing"], cloudflare: { pages: ["site"], unknown: ["x"] } }),
  );
  assert.deepEqual(parsed, {
    neonProjects: ["billing"],
    workers: [],
    pages: ["site"],
    r2: [],
    durableObjects: [],
  });
});

test("parseSentinelMetadata returns null for invalid or empty metadata", () => {
  assert.equal(parseSentinelMetadata("{not json"), null);
  assert.equal(parseSentinelMetadata("[]"), null);
  assert.equal(parseSentinelMetadata(JSON.stringify({ cloudflare: { workers: [] } })), null);
});

test("parseWranglerConfig parses wrangler.toml", () => {
  const toml = `
name = "sentinel-api"
main = "src/index.ts"

[[r2_buckets]]
binding = "UPLOADS"
bucket_name = "sentinel-uploads"

[[durable_objects.bindings]]
name = "ROOMS"
class_name = "Rooms"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["Rooms", "Presence"]
`;
  const parsed = parseWranglerConfig(toml);
  assert.deepEqual(parsed.workers, ["sentinel-api"]);
  assert.deepEqual(parsed.r2, ["sentinel-uploads"]);
  assert.deepEqual(parsed.durableObjects, ["Rooms", "Presence"]);
  assert.deepEqual(parsed.pages, []);
});

test("stripJsonComments keeps URLs and removes real comments", () => {
  const jsonc = `{
    // deployment origin
    "url": "https://sentinel.example.workers.dev",
    /* block comment */
    "name": "sentinel"
  }`;
  assert.equal(JSON.parse(stripJsonComments(jsonc)).url, "https://sentinel.example.workers.dev");
  assert.equal(JSON.parse(stripJsonComments(jsonc)).name, "sentinel");
});

test("parseWranglerConfig parses wrangler.jsonc with URLs and trailing commas", () => {
  const jsonc = `{
    "name": "sentinel",
    "vars": { "APP_URL": "https://sentinel.example.workers.dev" }, // inline
    "r2_buckets": [{ "binding": "FILES", "bucket_name": "sentinel-files" },],
    "durable_objects": { "bindings": [{ "name": "ROOMS", "class_name": "Rooms" }] },
    "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Rooms"] }],
  }`;
  const parsed = parseWranglerConfig(jsonc);
  assert.deepEqual(parsed.workers, ["sentinel"]);
  assert.deepEqual(parsed.r2, ["sentinel-files"]);
  assert.deepEqual(parsed.durableObjects, ["Rooms"]);
});

test("parseWranglerConfig treats name as the Pages project only with pages_build_output_dir", () => {
  const parsed = parseWranglerConfig(
    JSON.stringify({ name: "sentinel-site", pages_build_output_dir: "./dist" }),
  );
  assert.deepEqual(parsed.pages, ["sentinel-site"]);
  assert.deepEqual(parsed.workers, []);
});

test("parseWranglerConfig never throws", () => {
  assert.deepEqual(parseWranglerConfig("<<<not config>>>"), NO_DECLARATIONS);
});

test("parsePackageName reads the package name", () => {
  assert.equal(parsePackageName(JSON.stringify({ name: "sentinel" })), "sentinel");
  assert.equal(parsePackageName("nope"), null);
});

test("normalizeResourceName ignores case and separators", () => {
  assert.equal(normalizeResourceName("My-Platform_Api"), normalizeResourceName("myplatform api"));
});

test("a sentinel.json declaration is confirmed and beats a naming suggestion", () => {
  const result = matchResources({
    repositories: [
      {
        fullName: "TheMarkkBradonCollective/sentinel",
        declared: { ...NO_DECLARATIONS, workers: ["sentinel-api"] },
        metadataFile: "sentinel.json",
        configFile: null,
      },
      {
        fullName: "TheMarkkBradonCollective/sentinel-api",
        declared: NO_DECLARATIONS,
        metadataFile: null,
        configFile: null,
      },
    ],
    resources: [worker("sentinel-api")],
    knownRepositoryNames: ["TheMarkkBradonCollective/sentinel", "TheMarkkBradonCollective/sentinel-api"],
  });

  const workerLinks = result.links.filter((entry) => entry.link.resource.id === "worker-sentinel-api");
  assert.equal(workerLinks.length, 1);
  assert.equal(workerLinks[0].repositoryFullName, "TheMarkkBradonCollective/sentinel");
  assert.equal(workerLinks[0].link.confidence, "confirmed");
  assert.equal(workerLinks[0].link.method, "metadata_file");
  assert.match(workerLinks[0].link.evidence, /sentinel\.json/);
  assert.equal(result.unmatched.length, 0);
  assert.ok(result.warnings.some((warning) => warning.includes("already declared")));
});

test("a wrangler declaration is confirmed through config_file", () => {
  const result = matchResources({
    repositories: [
      {
        fullName: "TheMarkkBradonCollective/uploads-service",
        declared: { ...NO_DECLARATIONS, r2: ["shared-uploads"], workers: ["uploads-service"] },
        metadataFile: null,
        configFile: "wrangler.jsonc",
      },
    ],
    resources: [bucket("shared-uploads"), worker("uploads-service")],
    knownRepositoryNames: ["TheMarkkBradonCollective/uploads-service"],
  });
  assert.equal(result.links.length, 2);
  for (const entry of result.links) {
    assert.equal(entry.link.confidence, "confirmed");
    assert.equal(entry.link.method, "config_file");
    assert.match(entry.link.evidence, /wrangler\.jsonc/);
  }
});

test("a name-only match is suggested, warned about, and never confirmed", () => {
  const result = matchResources({
    repositories: [
      {
        fullName: "TheMarkkBradonCollective/billing-api",
        declared: NO_DECLARATIONS,
        metadataFile: null,
        configFile: null,
      },
    ],
    resources: [worker("billing_api")],
    knownRepositoryNames: ["TheMarkkBradonCollective/billing-api"],
  });
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].link.confidence, "suggested");
  assert.equal(result.links[0].link.method, "naming");
  assert.ok(result.warnings.some((warning) => warning.includes("only matched to")));
});

test("unmatched resources stay unlinked and are surfaced", () => {
  const result = matchResources({
    repositories: [
      {
        fullName: "TheMarkkBradonCollective/sentinel",
        declared: NO_DECLARATIONS,
        metadataFile: null,
        configFile: null,
      },
    ],
    resources: [neonProject("marketing-site"), bucket("legacy-assets")],
    knownRepositoryNames: ["TheMarkkBradonCollective/sentinel"],
  });
  assert.equal(result.links.length, 0);
  assert.deepEqual(
    result.unmatched.map((resource) => resource.name).sort(),
    ["legacy-assets", "marketing-site"],
  );
});

test("a missing declared resource is reported instead of invented", () => {
  const result = matchResources({
    repositories: [
      {
        fullName: "TheMarkkBradonCollective/sentinel",
        declared: { ...NO_DECLARATIONS, neonProjects: ["does-not-exist"] },
        metadataFile: "sentinel.json",
        configFile: null,
      },
    ],
    resources: [neonProject("sentinel")],
    knownRepositoryNames: ["TheMarkkBradonCollective/sentinel"],
  });
  assert.equal(result.links.filter((entry) => entry.link.confidence === "confirmed").length, 0);
  assert.ok(result.warnings.some((warning) => warning.includes("returned no such resource")));
});

test("declaredFromSources prefers sentinel.json and merges wrangler resources", () => {
  const sources = declaredFromSources(
    {
      "sentinel.json": JSON.stringify({ neon: ["sentinel"], cloudflare: { workers: ["sentinel"] } }),
      "wrangler.jsonc": JSON.stringify({ name: "sentinel-api", r2_buckets: [{ bucket_name: "sentinel-files" }] }),
      "package.json": JSON.stringify({ name: "sentinel" }),
    },
    "sentinel",
  );
  assert.equal(sources.metadataFile, "sentinel.json");
  assert.equal(sources.configFile, "wrangler.jsonc");
  assert.deepEqual(sources.declared.neonProjects, ["sentinel"]);
  assert.deepEqual(sources.declared.workers.sort(), ["sentinel", "sentinel-api"]);
  assert.deepEqual(sources.declared.r2, ["sentinel-files"]);
});

test("declaredFromSources falls back to wrangler and never treats package.json as a declaration", () => {
  const fromWrangler = declaredFromSources(
    { "wrangler.toml": 'name = "sentinel"\n' },
    "sentinel",
  );
  assert.equal(fromWrangler.metadataFile, null);
  assert.equal(fromWrangler.configFile, "wrangler.toml");
  assert.deepEqual(fromWrangler.declared.workers, ["sentinel"]);

  const packageOnly = declaredFromSources({ "package.json": JSON.stringify({ name: "sentinel" }) }, "sentinel");
  assert.equal(packageOnly.metadataFile, null);
  assert.equal(packageOnly.configFile, null);
  assert.deepEqual(packageOnly.declared, NO_DECLARATIONS);
});

test("a shared declared resource links both repositories and warns", () => {
  const repositories = [
    {
      fullName: "TheMarkkBradonCollective/one",
      declared: { ...NO_DECLARATIONS, neonProjects: ["shared-db"] },
      metadataFile: "sentinel.json",
      configFile: null,
    },
    {
      fullName: "TheMarkkBradonCollective/two",
      declared: { ...NO_DECLARATIONS, neonProjects: ["shared-db"] },
      metadataFile: "sentinel.json",
      configFile: null,
    },
  ];
  const result = matchResources({
    repositories,
    resources: [neonProject("shared-db")],
    knownRepositoryNames: repositories.map((repository) => repository.fullName),
  });
  assert.equal(result.links.length, 2);
  assert.ok(result.warnings.some((warning) => warning.includes("declared by both")));
  assert.deepEqual(result.unmatched, [] satisfies InfrastructureResource[]);
});
