/**
 * Shared contract for Sentinel's first-party infrastructure integrations.
 *
 * Sentinel is wired to one GitHub organization, one Neon account and one
 * Cloudflare account through centrally configured server credentials. Nothing
 * in this module invents a connection: a provider is only "verified" after its
 * API answered with the configured credential, and every resource listed here
 * came from that API response.
 */

export type ProviderId = "github" | "neon" | "cloudflare";

export type ProviderState =
  | "verified"
  | "unconfigured"
  | "unauthorized"
  | "rate_limited"
  | "error";

export type CredentialRequirement = {
  /** Environment variable or Worker secret that must be set. */
  env: string;
  purpose: string;
  permissions: string;
  setupUrl: string;
};

export type ProviderConnection = {
  provider: ProviderId;
  label: string;
  state: ProviderState;
  /** True only when the provider API answered successfully during this check. */
  verified: boolean;
  account: string | null;
  checkedAt: string;
  detail: string;
  /** Populated only while the provider is not verified. */
  requirements: CredentialRequirement[];
  resourceCount: number | null;
};

export type NeonResource = {
  provider: "neon";
  type: "project" | "branch" | "database";
  id: string;
  name: string;
  projectId: string;
  projectName: string;
  region: string | null;
  /** Pooled connection hostname for a branch endpoint, when Neon returned one. */
  host: string | null;
  database: string | null;
  createdAt: string | null;
  state: string;
};

export type CloudflareResourceKind = "worker" | "pages" | "r2" | "durable_object";

export type CloudflareDeploymentSummary = {
  id: string;
  status: string;
  at: string | null;
  url: string | null;
};

export type CloudflareResource = {
  provider: "cloudflare";
  type: CloudflareResourceKind;
  id: string;
  name: string;
  accountId: string;
  url: string | null;
  state: string;
  detail: string;
  modifiedAt: string | null;
  latestDeployment: CloudflareDeploymentSummary | null;
};

export type InfrastructureResource = NeonResource | CloudflareResource;

export type LinkConfidence = "confirmed" | "suggested";
export type LinkMethod = "metadata_file" | "config_file" | "manual" | "naming";

export type ResourceLink = {
  resource: InfrastructureResource;
  /**
   * "confirmed" comes from an explicit declaration (`sentinel.json` or the
   * repository's own `wrangler` configuration). "suggested" comes from a name
   * collision and must be reviewed before it is treated as real.
   */
  confidence: LinkConfidence;
  method: LinkMethod;
  evidence: string;
};

export type ProviderLinkSummary = {
  state: "linked" | "not_linked" | "provider_unavailable";
  links: ResourceLink[];
  detail: string;
};

export type ProjectInfrastructure = {
  github: { state: ProviderState; detail: string; checkedAt: string };
  neon: ProviderLinkSummary;
  cloudflare: ProviderLinkSummary;
  /**
   * "complete" — every provider required for this project is verified and
   * linked; "partial" — GitHub only, or some providers are not linked;
   * "unavailable" — not even GitHub could be read.
   */
  verification: "complete" | "partial" | "unavailable";
  checkedAt: string;
};

export type RepositoryMetadataSource = {
  fullName: string;
  /** Path of the `sentinel.json` that declared infrastructure, when present. */
  metadataFile: string | null;
  /** Path of the `wrangler.jsonc`/`wrangler.toml` that declared resources. */
  configFile: string | null;
  declared: {
    neonProjects: string[];
    workers: string[];
    pages: string[];
    r2: string[];
    durableObjects: string[];
  };
};

export type InfrastructureDiscovery = {
  connections: ProviderConnection[];
  resources: InfrastructureResource[];
  links: Array<{ repositoryFullName: string; link: ResourceLink }>;
  /** Resources no repository claims. Shown for review; never auto-assigned. */
  unmatched: InfrastructureResource[];
  repositories: RepositoryMetadataSource[];
  capturedAt: string;
  warnings: string[];
};

export type InfrastructureRunRecord = {
  id: string;
  startedAt: string;
  finishedAt: string;
  trigger: "scheduled" | "manual" | "dashboard";
  providerStates: Record<ProviderId, ProviderState>;
  repositories: number;
  resources: number;
  links: number;
  unmatched: number;
  error: string | null;
};
