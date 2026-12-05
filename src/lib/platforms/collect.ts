import {
  githubFileText,
  githubTry,
  type GitHubCommit,
  type GitHubDependabotAlert,
  type GitHubDeployment,
  type GitHubDeploymentStatus,
  type GitHubIssue,
  type GitHubPull,
  type GitHubRelease,
  type GitHubRepo,
  type GitHubTree,
  type GitHubWorkflowRun,
} from "@/lib/github";
import { parsePlanMarkdown, dedupeTasks } from "@/lib/platforms/markdown";
import { buildActivity, buildAttention, buildFeatures, buildFindings, buildProgress, buildReadiness, computeHealth, evaluateTasks } from "@/lib/platforms/evidence";
import type {
  ChecklistItem,
  CommitInfo,
  DependencyReport,
  DocumentKind,
  DeploymentInfo,
  IssueInfo,
  PlatformSummary,
  ProjectDocument,
  ProjectIntelligence,
  ProjectSignals,
  PullInfo,
  ReleaseInfo,
  WorkflowRunInfo,
} from "@/lib/platforms/types";
import { findArtworkPath } from "@/lib/platforms/shelf";
import { buildInfrastructureFindings, infrastructureFor, verificationNote } from "@/lib/integrations/project";
import type { InfrastructureDiscovery } from "@/lib/integrations/types";
import type { SentinelSession } from "@/lib/session";

export type CollectOptions = { deep?: boolean; fresh?: boolean; discovery?: InfrastructureDiscovery | null };

type DocRule = { kind: DocumentKind; pattern: RegExp; planning: boolean };

// Order matters: the first matching rule wins.
const DOC_RULES: DocRule[] = [
  { kind: "plan", pattern: /^(docs\/)?plan\.md$/i, planning: true },
  { kind: "roadmap", pattern: /^(docs\/)?roadmap\.md$/i, planning: true },
  { kind: "spec", pattern: /^(docs\/)?product[-_ ]?spec(ification)?\.md$/i, planning: true },
  { kind: "checklist", pattern: /^(docs\/)?(tasks|todo|checklist|implementation[-_]?plan|feature[-_]?plan|backlog)\.md$/i, planning: true },
  { kind: "changelog", pattern: /^(docs\/)?(changelog|changes|history|release[-_]?notes)(\.md|\.markdown)?$/i, planning: false },
  { kind: "readme", pattern: /^(docs\/)?readme(\.md|\.markdown)?$/i, planning: false },
];

const TEST_FILE = /(\.|-|_)(test|spec)\.[cm]?[jt]sx?$|(^|\/)(__tests__|tests?)\//i;
const LOCKFILES: Array<{ file: string; manager: string }> = [
  { file: "package-lock.json", manager: "npm" },
  { file: "pnpm-lock.yaml", manager: "pnpm" },
  { file: "yarn.lock", manager: "yarn" },
  { file: "bun.lockb", manager: "bun" },
  { file: "bun.lock", manager: "bun" },
];

export function classifyDocument(path: string): DocRule | null {
  return DOC_RULES.find((rule) => rule.pattern.test(path)) ?? null;
}

const CACHE_TTL_MS = 90_000;
const cache = new Map<string, { at: number; value: ProjectIntelligence }>();
const registryCache = new Map<string, { at: number; latest: string }>();
const REGISTRY_TTL_MS = 60 * 60 * 1000;

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function asArray<T>(result: { ok: true; data: T } | { ok: false }): T | null {
  return result.ok ? result.data : null;
}

function firstLine(value: string): string {
  return value.split("\n")[0].trim().slice(0, 200);
}

function toCommit(commit: GitHubCommit): CommitInfo {
  return {
    sha: commit.sha,
    message: firstLine(commit.commit.message),
    author: commit.author?.login ?? commit.commit.author?.name ?? "unknown",
    at: commit.commit.author?.date ?? "",
    url: commit.html_url,
  };
}

function toRun(run: GitHubWorkflowRun): WorkflowRunInfo {
  return {
    id: String(run.id),
    name: run.name,
    status: run.status,
    conclusion: run.conclusion,
    branch: run.head_branch ?? "unknown",
    commitSha: run.head_sha ?? null,
    url: run.html_url,
    at: run.run_started_at ?? run.updated_at,
  };
}

function toPull(pull: GitHubPull): PullInfo {
  return {
    number: pull.number,
    title: pull.title,
    url: pull.html_url,
    at: pull.updated_at || pull.created_at,
    branch: pull.head.ref,
    base: pull.base.ref,
    author: pull.user?.login ?? "unknown",
    planRun: pull.head.ref.startsWith("sentinel/plan-"),
  };
}

function toIssue(issue: GitHubIssue): IssueInfo {
  return {
    number: issue.number,
    title: issue.title,
    url: issue.html_url,
    at: issue.updated_at,
    labels: issue.labels.map((label) => (typeof label === "string" ? label : label.name)).filter(Boolean).slice(0, 8),
  };
}

function toDeployment(deployment: GitHubDeployment, status: GitHubDeploymentStatus | null): DeploymentInfo {
  return {
    id: String(deployment.id),
    environment: deployment.environment,
    state: status?.state ?? "pending",
    at: status?.created_at ?? deployment.updated_at ?? deployment.created_at,
    url: status?.environment_url ?? status?.target_url ?? deployment.html_url ?? null,
  };
}

function toRelease(release: GitHubRelease): ReleaseInfo {
  return {
    name: release.name || release.tag_name,
    tag: release.tag_name,
    at: release.published_at ?? release.created_at,
    url: release.html_url,
  };
}

async function readDocument(
  session: SentinelSession,
  repo: GitHubRepo,
  path: string,
  kind: DocumentKind,
  sha: string | null,
  size: number | null,
  planning: boolean,
): Promise<{ document: ProjectDocument; tasks: ChecklistItem[]; waiting: string[] }> {
  const htmlUrl = `${repo.html_url}/blob/${encodeURIComponent(repo.default_branch)}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const base: ProjectDocument = {
    path,
    kind,
    sha,
    size,
    htmlUrl,
    updatedAt: null,
    totalTasks: 0,
    doneTasks: 0,
    reading: "metadata_only",
  };
  const result = await githubFileText(session, repo.full_name.split("/")[0], repo.name, path, repo.default_branch);
  if (!result.ok) {
    return { document: { ...base, reading: "unreadable", note: result.message }, tasks: [], waiting: [] };
  }
  const parsed = parsePlanMarkdown(result.data, path);
  return {
    document: {
      ...base,
      totalTasks: parsed.checklists.length,
      doneTasks: parsed.checklists.filter((task) => task.checked).length,
      reading: "read",
    },
    tasks: planning ? parsed.checklists : [],
    waiting: planning ? parsed.waitingMarkers : [],
  };
}

function parsePackageJson(text: string): { dependencies: Record<string, string>; devDependencies: Record<string, string> } | null {
  try {
    const parsed = JSON.parse(text) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return { dependencies: parsed.dependencies ?? {}, devDependencies: parsed.devDependencies ?? {} };
  } catch {
    return null;
  }
}

function declaredMajor(range: string): number | null {
  if (!range || /^[~^*]?(workspace|file|link|portal|git|https?):/i.test(range) || range === "*" || range === "latest") return null;
  const match = /(\d+)/.exec(range);
  if (!match) return null;
  return Number(match[1]);
}

async function latestVersion(name: string): Promise<string | null> {
  const cached = registryCache.get(name);
  if (cached && Date.now() - cached.at < REGISTRY_TTL_MS) return cached.latest;
  try {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/latest`, {
      headers: { Accept: "application/json", "User-Agent": "Sentinel-Command-Center" },
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { version?: string };
    if (!data.version) return null;
    registryCache.set(name, { at: Date.now(), latest: data.version });
    return data.version;
  } catch {
    return null;
  }
}

async function dependencyReport(
  packageJson: { dependencies: Record<string, string>; devDependencies: Record<string, string> } | null,
  alerts: GitHubDependabotAlert[] | null,
  alertsUnavailable: string | null,
): Promise<{ dependency: DependencyReport; limitation: string | null }> {
  const vulnerable = (alerts ?? []).map((alert) => ({
    name: alert.dependency?.package?.name ?? "unknown package",
    severity: alert.security_advisory?.severity ?? "unknown",
    summary: alert.security_advisory?.summary ?? "Dependabot advisory",
    url: alert.html_url,
  }));
  if (!packageJson) {
    return {
      dependency: {
        checked: false,
        total: 0,
        outdated: [],
        vulnerable,
        unavailableReason: alertsUnavailable ?? "No package.json was found, so dependency versions could not be compared.",
      },
      limitation: alertsUnavailable,
    };
  }
  const names = Object.keys(packageJson.dependencies).sort().slice(0, 5);
  const versions = await mapWithConcurrency(names, 3, (name) => latestVersion(name));
  const outdated: DependencyReport["outdated"] = [];
  names.forEach((name, index) => {
    const current = packageJson.dependencies[name];
    const latest = versions[index];
    if (!latest) return;
    const currentMajor = declaredMajor(current);
    const latestMajor = declaredMajor(latest);
    if (currentMajor == null || latestMajor == null) return;
    if (latest !== current.replace(/^[~^]/, "") || latestMajor > currentMajor) {
      outdated.push({ name, current, latest, major: latestMajor > currentMajor });
    }
  });
  return {
    dependency: {
      checked: true,
      total: Object.keys(packageJson.dependencies).length,
      outdated,
      vulnerable,
      ...(alertsUnavailable ? { unavailableReason: alertsUnavailable } : {}),
    },
    limitation: alertsUnavailable,
  };
}

export async function collectProject(session: SentinelSession, repo: GitHubRepo, options: CollectOptions = {}): Promise<ProjectIntelligence> {
  const infrastructure = infrastructureFor(repo.full_name, options.discovery);
  const infrastructureKey = [
    infrastructure.verification,
    ...infrastructure.neon.links.map((link) => `${link.resource.id}:${link.resource.state}`),
    ...infrastructure.cloudflare.links.map((link) =>
      `${link.resource.id}:${link.resource.provider === "cloudflare" ? link.resource.latestDeployment?.status ?? link.resource.state : link.resource.state}`,
    ),
  ].join("|");
  const key = `${repo.full_name}:${options.deep ? "deep" : "light"}:${infrastructureKey}`;
  const cached = cache.get(key);
  if (!options.fresh && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  const owner = repo.full_name.split("/")[0];
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo.name)}`;
  const limitations: ProjectSignals["limitations"] = [];
  const capturedAt = new Date().toISOString();

  const [treeResult, commitsResult, pullsResult, mergedPullsResult, issuesResult, runsResult, deploymentsResult, releasesResult, alertsResult] = await Promise.all([
    githubTry<GitHubTree>(session, `${base}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`),
    githubTry<GitHubCommit[]>(session, `${base}/commits?per_page=20`),
    githubTry<GitHubPull[]>(session, `${base}/pulls?state=open&per_page=30`),
    githubTry<GitHubPull[]>(session, `${base}/pulls?state=closed&per_page=30`),
    githubTry<GitHubIssue[]>(session, `${base}/issues?state=open&per_page=30`),
    githubTry<{ workflow_runs: GitHubWorkflowRun[] }>(session, `${base}/actions/runs?per_page=15`),
    githubTry<GitHubDeployment[]>(session, `${base}/deployments?per_page=4`),
    githubTry<GitHubRelease[]>(session, `${base}/releases?per_page=3`),
    githubTry<GitHubDependabotAlert[]>(session, `${base}/dependabot/alerts?state=open&per_page=100`),
  ]);

  if (!treeResult.ok) limitations.push({ source: "repository tree", message: treeResult.message });
  if (!commitsResult.ok) limitations.push({ source: "commit history", message: commitsResult.message });
  if (!pullsResult.ok) limitations.push({ source: "pull requests", message: pullsResult.message });
  if (!issuesResult.ok) limitations.push({ source: "issues", message: issuesResult.message });
  if (!runsResult.ok) limitations.push({ source: "GitHub Actions", message: runsResult.message });
  if (!deploymentsResult.ok) limitations.push({ source: "deployments", message: deploymentsResult.message });
  if (!releasesResult.ok) limitations.push({ source: "releases", message: releasesResult.message });

  let alertsUnavailable: string | null = null;
  if (!alertsResult.ok) {
    alertsUnavailable =
      alertsResult.status === 403 || alertsResult.status === 404
        ? "Dependabot alerts are not readable with this account's permissions (needs security_events)."
        : alertsResult.message;
    limitations.push({ source: "Dependabot alerts", message: alertsUnavailable });
  }

  const tree = asArray(treeResult);
  if (tree?.truncated) limitations.push({ source: "repository tree", message: "GitHub truncated the file tree, so some files and documents may be missed." });
  const treePaths = (tree?.tree ?? []).filter((entry) => entry.type === "blob").map((entry) => entry.path);
  const commits = (asArray(commitsResult) ?? []).map(toCommit).filter((commit) => commit.at);
  const pulls = (asArray(pullsResult) ?? []).map(toPull);
  const mergedPullRequests = (asArray(mergedPullsResult) ?? []).filter((pull) => pull.merged_at != null).length;
  const issues = (asArray(issuesResult) ?? []).filter((issue) => !issue.pull_request).map(toIssue);
  const workflows = (asArray(runsResult)?.workflow_runs ?? []).map(toRun);
  const releases = (asArray(releasesResult) ?? []).map(toRelease);

  const deploymentsRaw = asArray(deploymentsResult) ?? [];
  const deployments: DeploymentInfo[] = await mapWithConcurrency(deploymentsRaw, 2, async (deployment) => {
    const status = await githubTry<GitHubDeploymentStatus[]>(session, `${base}/deployments/${deployment.id}/statuses?per_page=1`);
    return toDeployment(deployment, status.ok ? status.data[0] ?? null : null);
  });

  // Discover documentation from the real file tree instead of assuming filenames.
  const documentEntries = treePaths
    .map((path) => ({ path, rule: classifyDocument(path), entry: tree?.tree.find((item) => item.path === path) }))
    .filter((item): item is { path: string; rule: DocRule; entry: GitHubTree["tree"][number] | undefined } => item.rule != null)
    .filter((item) => !item.path.startsWith(".github/"))
    .slice(0, 12);

  const planningEntries = documentEntries.filter((item) => item.rule.planning).slice(0, 4);
  const readmeEntries = options.deep ? documentEntries.filter((item) => !item.rule.planning).slice(0, 2) : [];
  const packageEntry = treePaths.find((path) => path === "package.json");
  const reads = await mapWithConcurrency([...planningEntries, ...readmeEntries], 4, (item) =>
    readDocument(session, repo, item.path, item.rule.kind, item.entry?.sha ?? null, item.entry?.size ?? null, item.rule.planning),
  );

  const artworkCandidate = findArtworkPath(treePaths);
  const artwork = artworkCandidate
    ? {
        path: artworkCandidate.path,
        kind: artworkCandidate.kind,
        url: `/api/projects/${encodeURIComponent(owner)}/${encodeURIComponent(repo.name)}/artwork?path=${encodeURIComponent(artworkCandidate.path)}`,
      }
    : null;

  const documents: ProjectDocument[] = documentEntries.map((item) => {
    const read = reads.find((entry) => entry.document.path === item.path);
    if (read) return read.document;
    return {
      path: item.path,
      kind: item.rule.kind,
      sha: item.entry?.sha ?? null,
      size: item.entry?.size ?? null,
      htmlUrl: `${repo.html_url}/blob/${encodeURIComponent(repo.default_branch)}/${item.path.split("/").map(encodeURIComponent).join("/")}`,
      updatedAt: null,
      totalTasks: 0,
      doneTasks: 0,
      reading: "metadata_only",
    };
  });
  for (const read of reads) {
    if (read.document.reading === "unreadable") limitations.push({ source: read.document.path, message: read.document.note ?? "Document could not be read." });
  }

  let packageJson: { dependencies: Record<string, string>; devDependencies: Record<string, string> } | null = null;
  if (packageEntry) {
    const packageRead = await githubFileText(session, owner, repo.name, packageEntry, repo.default_branch);
    if (packageRead.ok) {
      packageJson = parsePackageJson(packageRead.data);
      if (!packageJson) limitations.push({ source: "package.json", message: "package.json could not be parsed." });
    } else {
      limitations.push({ source: "package.json", message: packageRead.message });
    }
  }

  const { dependency, limitation } = await dependencyReport(packageJson, asArray(alertsResult), alertsUnavailable);
  if (limitation && !limitations.some((entry) => entry.message === limitation)) limitsPush(limitations, limitation);

  const tasks = dedupeTasks(reads.flatMap((read) => read.tasks));
  const waitingMarkers = [...new Set(reads.flatMap((read) => read.waiting))];
  const workflowFiles = treePaths.filter((path) => /^\.github\/workflows\/.+\.ya?ml$/i.test(path)).length;
  const lockfile = LOCKFILES.find((entry) => treePaths.includes(entry.file)) ?? null;

  const signals: ProjectSignals = {
    fullName: repo.full_name,
    repoUrl: repo.html_url,
    defaultBranch: repo.default_branch,
    archived: repo.archived,
    pushedAt: repo.pushed_at,
    updatedAt: repo.updated_at,
    openIssues: repo.open_issues_count,
    issues,
    commits,
    workflows,
    deployments,
    releases,
    pulls,
    treePaths,
    documents,
    tasks,
    waitingMarkers,
    dependencies: dependency,
    checks: {
      workflows: workflowFiles,
      testFiles: treePaths.filter((path) => TEST_FILE.test(path)).length,
      lockfile: lockfile != null,
      packageManager: lockfile?.manager ?? (packageEntry ? "npm (no lockfile)" : null),
      hasPackageJson: Boolean(packageEntry),
    },
    deep: options.deep === true,
    limitations,
    capturedAt,
  };

  const evaluated = evaluateTasks(tasks, signals);
  const findings = [...buildFindings(signals, evaluated, capturedAt), ...buildInfrastructureFindings(infrastructure, capturedAt)];
  const { health, reasons } = computeHealth(signals, findings, evaluated);
  const healthReasons = infrastructure.verification === "complete" ? reasons : [...reasons.slice(0, 3), verificationNote(infrastructure)];
  const latestCompleted = workflows.find((run) => run.status === "completed") ?? workflows[0] ?? null;

  const intelligence: ProjectIntelligence = {
    fullName: repo.full_name,
    owner,
    name: repo.name,
    description: repo.description,
    htmlUrl: repo.html_url,
    defaultBranch: repo.default_branch,
    private: repo.private,
    archived: repo.archived,
    language: repo.language,
    artwork,
    infrastructure,
    openIssues: repo.open_issues_count,
    pushedAt: repo.pushed_at,
    updatedAt: repo.updated_at,
    health,
    healthReasons,
    progress: buildProgress(signals, evaluated),
    features: buildFeatures(evaluated),
    readiness: buildReadiness(signals, evaluated, findings),
    documents,
    findings,
    activity: buildActivity(signals),
    latest: {
      commit: commits[0] ?? null,
      workflow: latestCompleted,
      deployment: deployments[0] ?? null,
      release: releases[0] ?? null,
    },
    checks: signals.checks,
    dependencies: dependency,
    monitoring: {
      deep: signals.deep,
      capturedAt,
      limitations,
      watchedSources: [
        "repository metadata",
        "commit history",
        "pull requests",
        "issues",
        "GitHub Actions workflows",
        "deployments",
        "releases",
        "Dependabot alerts",
        "plan documents",
        "package.json",
        "Neon projects and databases",
        "Cloudflare Workers, Pages, R2 and Durable Objects",
      ],
    },
    planSummary: {
      documentsRead: documents.filter((document) => document.reading === "read").length,
      tasksTotal: tasks.length,
      tasksDone: tasks.filter((task) => task.checked).length,
      tasksImplemented: evaluated.filter((entry) => entry.implemented).length,
      tasksClaimed: evaluated.filter((entry) => entry.task.checked && !entry.implemented).length,
      openPullRequests: pulls.length,
      planPullRequests: pulls.filter((pull) => pull.planRun).length,
      mergedPullRequests,
    },
    attention: buildAttention(signals, evaluated),
    bugs: issues.filter((issue) => issue.labels.some((label) => /^(bug|defect|regression|type: ?bug)$/i.test(label))),
    pulls,
  };

  cache.set(key, { at: Date.now(), value: intelligence });
  return intelligence;
}

function limitsPush(limitations: ProjectSignals["limitations"], message: string) {
  if (!limitations.some((entry) => entry.source === "Dependabot alerts")) {
    limitations.push({ source: "Dependabot alerts", message });
  }
}

export async function collectAll(session: SentinelSession, repos: readonly GitHubRepo[], options: CollectOptions = {}): Promise<ProjectIntelligence[]> {
  return mapWithConcurrency(repos, 4, (repo) => collectProject(session, repo, options));
}

export function summarizePlatforms(projects: readonly ProjectIntelligence[]): PlatformSummary {
  const summary: PlatformSummary = {
    totalProjects: projects.length,
    healthy: 0,
    needsAttention: 0,
    failing: 0,
    inDevelopment: 0,
    waitingOnAction: 0,
    unknown: 0,
    archived: 0,
    totalTasks: 0,
    completedTasks: 0,
    implementedTasks: 0,
    remainingTasks: 0,
    criticalFindings: 0,
    highFindings: 0,
    openFindings: 0,
    recentlyChanged: 0,
    planDocumentsRead: 0,
    limitations: 0,
  };
  const weekAgo = Date.now() - 7 * 86_400_000;
  for (const project of projects) {
    if (project.health === "healthy") summary.healthy += 1;
    else if (project.health === "needs_attention") summary.needsAttention += 1;
    else if (project.health === "failing") summary.failing += 1;
    else if (project.health === "in_development") summary.inDevelopment += 1;
    else if (project.health === "waiting_on_action") summary.waitingOnAction += 1;
    else summary.unknown += 1;
    if (project.archived) summary.archived += 1;
    summary.totalTasks += project.planSummary.tasksTotal;
    summary.completedTasks += project.planSummary.tasksDone;
    summary.implementedTasks += project.planSummary.tasksImplemented;
    summary.remainingTasks += project.planSummary.tasksTotal - project.planSummary.tasksDone;
    summary.criticalFindings += project.findings.filter((finding) => finding.severity === "critical").length;
    summary.highFindings += project.findings.filter((finding) => finding.severity === "high").length;
    summary.openFindings += project.findings.length;
    summary.planDocumentsRead += project.planSummary.documentsRead;
    summary.limitations += project.monitoring.limitations.length;
    if (project.pushedAt && new Date(project.pushedAt).getTime() >= weekAgo) summary.recentlyChanged += 1;
  }
  return summary;
}

/** Static helpers that let tests build signals without network access. */
export const __testing = { classifyDocument, dependencyReport, parsePackageJson, declaredMajor };
