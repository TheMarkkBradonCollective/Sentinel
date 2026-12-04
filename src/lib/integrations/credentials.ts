import type { CredentialRequirement, ProviderId } from "@/lib/integrations/types";

/**
 * Central, first-party credentials. These are read from the Worker environment
 * only. They are never exposed to the browser, never stored in the database and
 * never returned by an API response.
 */
export type CentralCredentials = {
  github: { token: string | null; organization: string };
  neon: { apiKey: string | null };
  cloudflare: { apiToken: string | null; accountId: string | null };
};

export const DEFAULT_GITHUB_ORGANIZATION = "TheMarkkBradonCollective";

function read(value: string | undefined | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function readCentralCredentials(env: NodeJS.ProcessEnv = process.env): CentralCredentials {
  return {
    github: {
      token: read(env.SENTINEL_GITHUB_TOKEN),
      organization: read(env.SENTINEL_GITHUB_ORG) ?? DEFAULT_GITHUB_ORGANIZATION,
    },
    neon: { apiKey: read(env.NEON_API_KEY) },
    cloudflare: {
      apiToken: read(env.CLOUDFLARE_API_TOKEN),
      accountId: read(env.CLOUDFLARE_ACCOUNT_ID),
    },
  };
}

/**
 * Exactly what an operator must provide for each provider. Shown in the UI and
 * returned by the API while a provider is not verified, so a missing connection
 * is never displayed as a working one.
 */
export function credentialRequirements(provider: ProviderId): CredentialRequirement[] {
  if (provider === "github") {
    return [
      {
        env: "SENTINEL_GITHUB_TOKEN",
        purpose: "Read the organization's repositories, contents, Actions runs, deployments and security alerts without a personal session.",
        permissions:
          "Fine-grained PAT (or GitHub App installation token) scoped to TheMarkkBradonCollective with Metadata, Contents, Pull requests, Issues, Actions, Deployments and Dependabot alerts: read.",
        setupUrl: "https://github.com/settings/personal-access-tokens",
      },
      {
        env: "SENTINEL_GITHUB_ORG",
        purpose: "Limit discovery to the organization Sentinel owns. Optional; defaults to TheMarkkBradonCollective.",
        permissions: "Plain organization slug.",
        setupUrl: "https://github.com/TheMarkkBradonCollective",
      },
    ];
  }
  if (provider === "neon") {
    return [
      {
        env: "NEON_API_KEY",
        purpose: "Discover Neon projects, branches, databases and endpoints, and read recent operations for failures.",
        permissions: "Neon organization API key with read access to the projects Sentinel monitors.",
        setupUrl: "https://console.neon.tech/app/settings/api-keys",
      },
    ];
  }
  return [
    {
      env: "CLOUDFLARE_API_TOKEN",
      purpose: "Discover Workers, Pages projects, R2 buckets and Durable Object namespaces, and read their latest deployments.",
      permissions:
        "API token with Account → Workers Scripts:Read, Cloudflare Pages:Read, Workers R2 Storage:Read, Account Settings:Read (read-only).",
      setupUrl: "https://dash.cloudflare.com/profile/api-tokens",
    },
    {
      env: "CLOUDFLARE_ACCOUNT_ID",
      purpose: "Select the Cloudflare account that owns the resources.",
      permissions: "Account ID from the Cloudflare dashboard overview.",
      setupUrl: "https://dash.cloudflare.com",
    },
  ];
}

export function unconfiguredDetail(provider: ProviderId): string {
  if (provider === "github") return "SENTINEL_GITHUB_TOKEN is not set, so Sentinel has no organization-level GitHub connection.";
  if (provider === "neon") return "NEON_API_KEY is not set, so Neon projects cannot be discovered.";
  return "CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID is not set, so Cloudflare resources cannot be discovered.";
}

/** True when every provider has a credential. Does not prove any of them works. */
export function credentialsPresent(credentials: CentralCredentials): Record<ProviderId, boolean> {
  return {
    github: credentials.github.token != null,
    neon: credentials.neon.apiKey != null,
    cloudflare: credentials.cloudflare.apiToken != null && credentials.cloudflare.accountId != null,
  };
}
