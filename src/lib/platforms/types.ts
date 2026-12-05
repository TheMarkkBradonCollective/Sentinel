export type DocumentKind = "plan" | "roadmap" | "spec" | "readme" | "changelog" | "checklist" | "other";

export type ChecklistItem = {
  text: string;
  checked: boolean;
  section: string;
  line: number;
  document: string;
};

export type ParsedDocument = {
  checklists: ChecklistItem[];
  sections: string[];
  waitingMarkers: string[];
};

export type ProjectArtwork = {
  path: string;
  kind: "cover" | "mark";
  url: string;
};

export type ProjectDocument = {
  path: string;
  kind: DocumentKind;
  sha: string | null;
  size: number | null;
  htmlUrl: string | null;
  updatedAt: string | null;
  totalTasks: number;
  doneTasks: number;
  reading: "read" | "metadata_only" | "unreadable";
  note?: string;
};

export type ProgressBar = {
  key: "planned" | "implemented" | "tested" | "deployed";
  label: string;
  done: number;
  total: number;
  percent: number;
  basis: string;
};

export type TaskState = "completed" | "claimed" | "in_progress" | "not_started";

export type FeatureProgress = {
  title: string;
  section: string;
  state: TaskState;
  evidence: string;
  document: string;
  line: number;
};

export type ReadinessMetric = {
  label: string;
  percent: number | null;
  detail: string;
  status: "pass" | "warn" | "fail" | "unknown";
};

export type FindingSeverity = "critical" | "high" | "medium" | "low";
export type FindingStatus = "open" | "resolved";
export type FindingCategory =
  | "build"
  | "deployment"
  | "tests"
  | "dependencies"
  | "documentation"
  | "plan"
  | "repository"
  | "issues"
  | "configuration"
  | "infrastructure"
  | "security";

export type Finding = {
  fingerprint: string;
  category: FindingCategory;
  severity: FindingSeverity;
  status: FindingStatus;
  title: string;
  detail: string;
  recommendation: string;
  evidenceUrl: string | null;
  commitSha: string | null;
  file: string | null;
  detectedAt: string;
};

export type ProjectHealth = "healthy" | "needs_attention" | "failing" | "in_development" | "waiting_on_action" | "unknown";

export type MonitorLimitation = {
  source: string;
  message: string;
};

export type CommitInfo = {
  sha: string;
  message: string;
  author: string;
  at: string;
  url: string;
};

export type WorkflowRunInfo = {
  id: string;
  name: string;
  status: string;
  conclusion: string | null;
  branch: string;
  commitSha: string | null;
  url: string;
  at: string;
};

export type DeploymentInfo = {
  id: string;
  environment: string;
  state: string;
  at: string;
  url: string | null;
};

export type ReleaseInfo = {
  name: string;
  tag: string;
  at: string;
  url: string;
};

export type PullInfo = {
  number: number;
  title: string;
  url: string;
  at: string;
  branch: string;
  base: string;
  author: string;
  planRun: boolean;
};

export type IssueInfo = {
  number: number;
  title: string;
  url: string;
  at: string;
  labels: string[];
};

export type DependencyReport = {
  checked: boolean;
  total: number;
  outdated: Array<{ name: string; current: string; latest: string; major: boolean }>;
  vulnerable: Array<{ name: string; severity: string; summary: string; url: string }>;
  unavailableReason?: string;
};

export type RepoChecks = {
  workflows: number;
  testFiles: number;
  lockfile: boolean;
  packageManager: string | null;
  hasPackageJson: boolean;
};

export type ActivityEvent = {
  kind: "commit" | "pull_request" | "workflow" | "issue" | "deployment" | "release" | "plan_change";
  title: string;
  url: string;
  at: string;
  meta: string;
};

export type LatestSignals = {
  commit: CommitInfo | null;
  workflow: WorkflowRunInfo | null;
  deployment: DeploymentInfo | null;
  release: ReleaseInfo | null;
};

export type ProjectSignals = {
  fullName: string;
  repoUrl: string;
  defaultBranch: string;
  archived: boolean;
  pushedAt: string | null;
  updatedAt: string;
  openIssues: number;
  issues: IssueInfo[];
  commits: CommitInfo[];
  workflows: WorkflowRunInfo[];
  deployments: DeploymentInfo[];
  releases: ReleaseInfo[];
  pulls: PullInfo[];
  treePaths: string[];
  documents: ProjectDocument[];
  tasks: ChecklistItem[];
  waitingMarkers: string[];
  dependencies: DependencyReport;
  checks: RepoChecks;
  deep: boolean;
  limitations: MonitorLimitation[];
  capturedAt: string;
};

export type ProjectIntelligence = {
  fullName: string;
  owner: string;
  name: string;
  description: string | null;
  htmlUrl: string;
  defaultBranch: string;
  private: boolean;
  archived: boolean;
  language: string | null;
  artwork: ProjectArtwork | null;
  /** Verified first-party infrastructure status for this project. */
  infrastructure: import("@/lib/integrations/types").ProjectInfrastructure;
  openIssues: number;
  pushedAt: string | null;
  updatedAt: string;
  health: ProjectHealth;
  healthReasons: string[];
  progress: ProgressBar[];
  features: FeatureProgress[];
  readiness: ReadinessMetric[];
  documents: ProjectDocument[];
  findings: Finding[];
  activity: ActivityEvent[];
  latest: LatestSignals;
  checks: RepoChecks;
  dependencies: DependencyReport;
  monitoring: {
    deep: boolean;
    capturedAt: string;
    limitations: MonitorLimitation[];
    watchedSources: string[];
  };
  planSummary: {
    documentsRead: number;
    tasksTotal: number;
    tasksDone: number;
    tasksImplemented: number;
    tasksClaimed: number;
    openPullRequests: number;
    planPullRequests: number;
    /** Merged pull requests among the most recent closed ones GitHub returned. */
    mergedPullRequests: number;
  };
  attention: {
    waitingOnInput: string[];
    upcoming: Array<{ title: string; section: string; document: string; line: number }>;
    completed: Array<{ title: string; section: string; document: string; line: number; evidence: string }>;
    current: Array<{ title: string; section: string; document: string; line: number; evidence: string }>;
  };
  bugs: IssueInfo[];
  pulls: PullInfo[];
};

export type PlatformSummary = {
  totalProjects: number;
  healthy: number;
  needsAttention: number;
  failing: number;
  inDevelopment: number;
  waitingOnAction: number;
  unknown: number;
  archived: number;
  totalTasks: number;
  completedTasks: number;
  implementedTasks: number;
  remainingTasks: number;
  criticalFindings: number;
  highFindings: number;
  openFindings: number;
  recentlyChanged: number;
  planDocumentsRead: number;
  limitations: number;
};

export type PlatformPayload = {
  projects: ProjectIntelligence[];
  summary: PlatformSummary;
  capturedAt: string;
  persistence: { ok: boolean; reason?: string; message?: string };
};
