import type { GitHubRepo } from "@/lib/github";
import type { CentralCredentials } from "@/lib/integrations/credentials";
import { credentialRequirements, unconfiguredDetail } from "@/lib/integrations/credentials";
import type { ProviderConnection } from "@/lib/integrations/types";

/**
 * The organization-level GitHub connection.
 *
 * This is deliberately separate from the per-user OAuth session: Sentinel must
 * be able to discover and monitor the organization's repositories without a
 * person signed in, which is what a scheduled monitoring run needs.
 */

const API = "https://api.github.com";
const MAX_PAGES = 3;

export type CentralResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string };

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "Sentinel-Command-Center",
  };
}

function messageForStatus(status: number): string {
  if (status === 401) return "The central GitHub credential was rejected (401).";
  if (status === 403) return "The central GitHub credential is rate limited or lacks a required permission (403).";
  if (status === 404) return "The organization or resource is not visible to the central GitHub credential (404).";
  return `GitHub returned ${status}.`;
}

export async function centralGitHub<T>(token: string, path: string): Promise<CentralResult<T>> {
  try {
    const response = await fetch(`${API}${path}`, {
      headers: headers(token),
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return { ok: false, status: response.status, message: messageForStatus(response.status) };
    return { ok: true, data: (await response.json()) as T };
  } catch (error) {
    return { ok: false, status: 0, message: error instanceof Error ? error.message : "GitHub request failed." };
  }
}

/** Reads one file as raw text through the central credential. Null means unreadable or absent. */
export async function centralFileText(
  token: string,
  owner: string,
  repo: string,
  path: string,
  ref: string,
): Promise<string | null> {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  try {
    const response = await fetch(
      `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`,
      {
        headers: { ...headers(token), Accept: "application/vnd.github.raw" },
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) return null;
    return (await response.text()).slice(0, 200_000);
  } catch {
    return null;
  }
}

function connection(state: ProviderConnection["state"], detail: string, account: string | null, resourceCount: number | null): ProviderConnection {
  return {
    provider: "github",
    label: "GitHub organization",
    state,
    verified: state === "verified",
    account,
    checkedAt: new Date().toISOString(),
    detail,
    requirements: state === "verified" ? [] : credentialRequirements("github"),
    resourceCount,
  };
}

/**
 * Verifies the central token and lists the organization's repositories.
 * A verified connection always means GitHub answered this call.
 */
export async function connectGitHub(credentials: CentralCredentials): Promise<{
  connection: ProviderConnection;
  repositories: GitHubRepo[];
  warnings: string[];
}> {
  const token = credentials.github.token;
  if (!token) {
    return { connection: connection("unconfigured", unconfiguredDetail("github"), null, null), repositories: [], warnings: [] };
  }
  const organization = credentials.github.organization;
  const warnings: string[] = [];

  const identity = await centralGitHub<{ login: string }>(token, "/user");
  if (!identity.ok) {
    return { connection: connection("unauthorized", identity.message, null, null), repositories: [], warnings };
  }

  const repositories: GitHubRepo[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const result = await centralGitHub<GitHubRepo[]>(
      token,
      `/orgs/${encodeURIComponent(organization)}/repos?type=all&sort=updated&per_page=100&page=${page}`,
    );
    if (!result.ok) {
      if (result.status === 404) {
        warnings.push(`The central credential cannot see the organization "${organization}".`);
        return {
          connection: connection("unauthorized", `GitHub token is valid for @${identity.data.login}, but the organization "${organization}" is not visible to it (404).`, `@${identity.data.login}`, null),
          repositories: [],
          warnings,
        };
      }
      const state = result.status === 429 || result.status === 403 ? "rate_limited" : "error";
      return { connection: connection(state, result.message, `@${identity.data.login}`, null), repositories: [], warnings };
    }
    repositories.push(...result.data);
    if (result.data.length < 100) break;
  }

  return {
    connection: connection("verified", `Connected as @${identity.data.login}; ${repositories.length} repositories returned for ${organization}.`, `@${identity.data.login} · ${organization}`, repositories.length),
    repositories,
    warnings,
  };
}
