import type { SentinelSession } from "@/lib/session";

const API = "https://api.github.com";

export type GitHubRepo = {
  id: number; name: string; full_name: string; description: string | null;
  html_url: string; language: string | null; stargazers_count: number;
  forks_count: number; open_issues_count: number; default_branch: string;
  updated_at: string; private: boolean; archived: boolean;
  pushed_at: string | null; visibility: string;
};

export type GitHubTreeEntry = { path: string; type: string; size?: number; sha: string };
export type GitHubTree = { tree: GitHubTreeEntry[]; truncated: boolean };
export type GitHubCommit = {
  sha: string; html_url: string;
  commit: { message: string; author: { name: string; date: string } | null };
  author: { login: string } | null;
};
export type GitHubWorkflowRun = {
  id: number; name: string; status: string; conclusion: string | null; html_url: string;
  updated_at: string; head_branch: string | null; head_sha: string | null;
  run_started_at: string | null; event: string;
};
export type GitHubPull = {
  id: number; number: number; title: string; state: string; html_url: string;
  created_at: string; updated_at: string; draft?: boolean; merged_at?: string | null;
  user: { login: string } | null;
  head: { ref: string; sha?: string };
  base: { ref: string };
};
export type GitHubIssue = {
  id: number; number: number; title: string; state: string; html_url: string;
  updated_at: string; labels: Array<{ name: string } | string>;
  pull_request?: unknown; comments?: number;
};
export type GitHubDeployment = {
  id: number; environment: string; created_at: string; updated_at: string;
  ref: string; sha: string; html_url?: string;
  creator?: { login: string } | null;
};
export type GitHubDeploymentStatus = { state: string; created_at: string; target_url?: string | null; environment_url?: string | null };
export type GitHubRelease = {
  id: number; name: string | null; tag_name: string; html_url: string;
  published_at: string | null; created_at: string;
};
export type GitHubDependabotAlert = {
  number: number; state: string;
  dependency: { package: { name: string } };
  security_advisory: { ghsa_id: string; summary: string; severity: string };
  html_url: string;
};

export class GitHubApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

function headers(session: SentinelSession): Record<string, string> {
  return {
    Authorization: `Bearer ${session.accessToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "Sentinel-Command-Center",
  };
}

function messageForStatus(status: number): string {
  if (status === 401) return "GitHub authorization expired. Reconnect your account.";
  if (status === 403) return "GitHub rate limit or permission restriction. Try again later.";
  if (status === 404) return "GitHub resource not found or not visible to this account.";
  return `GitHub API returned ${status}.`;
}

export async function githubRequest<T>(session: SentinelSession, path: string): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    headers: headers(session),
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new GitHubApiError(messageForStatus(response.status), response.status);
  return response.json() as Promise<T>;
}

export type GitHubResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; message: string };

/** Like githubRequest, but returns the failure instead of throwing. */
export async function githubTry<T>(session: SentinelSession, path: string, init: RequestInit = {}): Promise<GitHubResult<T>> {
  try {
    const response = await fetch(`${API}${path}`, {
      ...init,
      headers: { ...headers(session), ...(init.headers as Record<string, string> | undefined) },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return { ok: false, status: response.status, message: messageForStatus(response.status) };
    return { ok: true, data: (await response.json()) as T };
  } catch (error) {
    return { ok: false, status: 0, message: error instanceof Error ? error.message : "GitHub request failed." };
  }
}

/** Reads a repository file as raw text. Returns null when the file does not exist. */
export async function githubFileText(session: SentinelSession, owner: string, repo: string, path: string, ref: string): Promise<GitHubResult<string>> {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  try {
    const response = await fetch(`${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, {
      headers: { ...headers(session), Accept: "application/vnd.github.raw" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return { ok: false, status: response.status, message: messageForStatus(response.status) };
    const text = await response.text();
    return { ok: true, data: text.slice(0, 200_000) };
  } catch (error) {
    return { ok: false, status: 0, message: error instanceof Error ? error.message : "Could not read repository file." };
  }
}

export async function getRepositories(session: SentinelSession) {
  const repos = await githubRequest<GitHubRepo[]>(session, "/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member");
  return repos;
}

export async function getRepoOverview(session: SentinelSession, owner: string, repo: string) {
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const [details, workflows, pulls, issues] = await Promise.all([
    githubRequest<GitHubRepo>(session, base),
    githubTry<{ workflow_runs: GitHubWorkflowRun[] }>(session, `${base}/actions/runs?per_page=8`).then((result) => (result.ok ? result.data : { workflow_runs: [] })),
    githubRequest<GitHubPull[]>(session, `${base}/pulls?state=open&per_page=8`),
    githubRequest<GitHubIssue[]>(session, `${base}/issues?state=open&per_page=8`),
  ]);
  return {
    details,
    workflows: workflows.workflow_runs,
    pulls,
    issues: issues.filter((item) => !item.pull_request),
  };
}
