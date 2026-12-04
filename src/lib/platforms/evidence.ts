import { taskTokens, upcomingTasks } from "./markdown";
import type {
  ActivityEvent,
  ChecklistItem,
  FeatureProgress,
  Finding,
  FindingSeverity,
  ProgressBar,
  ProjectHealth,
  ProjectSignals,
  ReadinessMetric,
  TaskState,
} from "./types";

export type TaskEvaluation = {
  task: ChecklistItem;
  implemented: boolean;
  matchedTokens: string[];
  state: TaskState;
};

const HAYSTACK_SPLIT = /[^a-z0-9]+/;

function haystack(signals: ProjectSignals): { text: string; tokens: Set<string> } {
  const messages = signals.commits.map((commit) => commit.message).join("\n");
  const paths = signals.treePaths.slice(0, 4000).join("\n");
  const text = `${messages}\n${paths}`.toLowerCase();
  const tokens = new Set(text.split(HAYSTACK_SPLIT).filter(Boolean));
  return { text, tokens };
}

/**
 * A checked box is a claim, not proof. A task only counts as implemented when
 * the repository itself contains matching evidence: a commit message or a file
 * path that names the same concepts as the task.
 */
export function evaluateTasks(tasks: readonly ChecklistItem[], signals: ProjectSignals): TaskEvaluation[] {
  const corpus = haystack(signals);
  return tasks.map((task) => {
    const tokens = taskTokens(task.text);
    const matched = tokens.filter((token) => corpus.tokens.has(token) || corpus.text.includes(token));
    const strong = matched.some((token) => token.length >= 8);
    const implemented = task.checked && (matched.length >= 2 || (strong && matched.length >= 1));
    const state: TaskState = task.checked
      ? implemented
        ? "completed"
        : "claimed"
      : matched.length >= 2
        ? "in_progress"
        : "not_started";
    return { task, implemented, matchedTokens: matched, state };
  });
}

export function buildProgress(signals: ProjectSignals, evaluated: readonly TaskEvaluation[]): ProgressBar[] {
  const total = evaluated.length;
  const checked = evaluated.filter((entry) => entry.task.checked).length;
  const implemented = evaluated.filter((entry) => entry.implemented).length;
  const latestCompleted = signals.workflows.find((run) => run.status === "completed");
  const ciPassing = latestCompleted?.conclusion === "success";
  const ciFailing = latestCompleted?.conclusion === "failure" || latestCompleted?.conclusion === "timed_out";
  const deployed = signals.deployments.find((deployment) => deployment.state === "success") ?? null;
  const released = signals.releases[0] ?? null;

  const tested = ciPassing && signals.checks.testFiles > 0 ? implemented : 0;
  const deployedUnit = ciPassing && (deployed || released) ? 1 : 0;

  return [
    {
      key: "planned",
      label: "Planned",
      done: checked,
      total,
      percent: total ? Math.round((checked / total) * 100) : 0,
      basis: total
        ? `${checked} of ${total} checkbox items are marked complete in the plan documents Sentinel read.`
        : "No checkbox tasks were found in this project's plan documents.",
    },
    {
      key: "implemented",
      label: "Implemented",
      done: implemented,
      total,
      percent: total ? Math.round((implemented / total) * 100) : 0,
      basis: total
        ? `${implemented} checked items also have matching evidence in commit messages or repository file paths. ${checked - implemented} checked items have no evidence yet.`
        : "Implementation evidence needs plan tasks to compare against.",
    },
    {
      key: "tested",
      label: "Tested",
      done: tested,
      total,
      percent: total ? Math.round((tested / total) * 100) : 0,
      basis: !total
        ? "No plan tasks to test."
        : ciPassing && signals.checks.testFiles > 0
          ? `CI "${latestCompleted?.name}" passed${latestCompleted?.at ? ` on ${latestCompleted.at.slice(0, 10)}` : ""}; ${signals.checks.testFiles} test files exist in the repository.`
          : ciFailing
            ? "The latest CI run is failing, so implemented work is not counted as tested."
            : "No successful CI run with test files was found, so tested progress stays at zero.",
    },
    {
      key: "deployed",
      label: "Deployed",
      done: deployedUnit,
      total: 1,
      percent: deployedUnit ? 100 : 0,
      basis: deployed
        ? `Latest successful deployment: ${deployed.environment} at ${deployed.at.slice(0, 10)}.`
        : released
          ? `Latest release: ${released.tag} at ${released.at.slice(0, 10)}.`
          : "No successful GitHub deployment or release is visible to Sentinel.",
    },
  ];
}

export function buildFeatures(evaluated: readonly TaskEvaluation[], limit = 30): FeatureProgress[] {
  const priority: Record<TaskState, number> = { in_progress: 0, not_started: 1, claimed: 2, completed: 3 };
  return [...evaluated]
    .sort((a, b) => priority[a.state] - priority[b.state] || a.task.line - b.task.line)
    .slice(0, limit)
    .map((entry) => ({
      title: entry.task.text,
      section: entry.task.section,
      state: entry.state,
      document: entry.task.document,
      line: entry.task.line,
      evidence: entry.implemented
        ? `Matched ${entry.matchedTokens.slice(0, 3).join(", ")} in commit messages or file paths.`
        : entry.task.checked
          ? "Checked in the plan but no matching commit or file evidence was found."
          : entry.matchedTokens.length
            ? `Related code exists (${entry.matchedTokens.slice(0, 3).join(", ")}) but the plan item is unchecked.`
            : "No implementation evidence found.",
    }));
}

const SEVERITY_RANK: Record<FindingSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function finding(
  base: Omit<Finding, "detectedAt" | "status">,
  now: string,
): Finding {
  return { ...base, status: "open", detectedAt: now };
}

export function buildFindings(
  signals: ProjectSignals,
  evaluated: readonly TaskEvaluation[],
  now: string,
): Finding[] {
  const findings: Finding[] = [];
  const defaultBranchRuns = signals.workflows.filter((run) => run.branch === signals.defaultBranch);
  const latestDefault = defaultBranchRuns.find((run) => run.status === "completed");
  const latestWorkflow = signals.workflows.find((run) => run.status === "completed");

  if (latestDefault && ["failure", "timed_out", "startup_failure", "action_required"].includes(latestDefault.conclusion ?? "")) {
    findings.push(
      finding(
        {
          fingerprint: "build:ci-failing",
          category: "build",
          severity: "critical",
          title: `CI failing on ${signals.defaultBranch}`,
          detail: `Workflow "${latestDefault.name}" concluded "${latestDefault.conclusion}"${latestDefault.commitSha ? ` on commit ${latestDefault.commitSha.slice(0, 7)}` : ""}.`,
          recommendation: "Open the failed workflow run, read the failing job log, and fix or revert the change that introduced it.",
          evidenceUrl: latestDefault.url,
          commitSha: latestDefault.commitSha,
          file: ".github/workflows",
        },
        now,
      ),
    );
  } else if (!latestDefault && latestWorkflow?.conclusion === "failure") {
    findings.push(
      finding(
        {
          fingerprint: "build:ci-failing",
          category: "build",
          severity: "high",
          title: `Latest CI run failed on ${latestWorkflow.branch}`,
          detail: `Workflow "${latestWorkflow.name}" concluded "${latestWorkflow.conclusion}". No completed run was found for ${signals.defaultBranch}.`,
          recommendation: "Check the failing run and confirm whether the default branch is affected.",
          evidenceUrl: latestWorkflow.url,
          commitSha: latestWorkflow.commitSha,
          file: null,
        },
        now,
      ),
    );
  }

  if (signals.checks.workflows === 0) {
    findings.push(
      finding(
        {
          fingerprint: "build:no-ci",
          category: "build",
          severity: "medium",
          title: "No CI workflow configured",
          detail: "No workflow files were found under .github/workflows, so builds and tests are not verified automatically.",
          recommendation: "Add a CI workflow that runs the project's typecheck, lint, tests and production build on pushes and pull requests.",
          evidenceUrl: signalRepoUrl(signals),
          commitSha: null,
          file: ".github/workflows",
        },
        now,
      ),
    );
  }

  const latestDeployment = signals.deployments[0];
  if (latestDeployment && ["failure", "error", "inactive"].includes(latestDeployment.state)) {
    findings.push(
      finding(
        {
          fingerprint: "deployment:latest-failed",
          category: "deployment",
          severity: "high",
          title: `Deployment to ${latestDeployment.environment} failed`,
          detail: `The latest GitHub deployment state is "${latestDeployment.state}" (${latestDeployment.at.slice(0, 10)}).`,
          recommendation: "Inspect the deployment log for the failing step, then re-run the deployment after the fix.",
          evidenceUrl: latestDeployment.url,
          commitSha: null,
          file: null,
        },
        now,
      ),
    );
  }

  for (const vulnerability of signals.dependencies.vulnerable.slice(0, 8)) {
    const severity: FindingSeverity =
      vulnerability.severity === "critical" ? "critical" : vulnerability.severity === "high" ? "high" : vulnerability.severity === "moderate" ? "medium" : "low";
    findings.push(
      finding(
        {
          fingerprint: `dependencies:vulnerable:${vulnerability.name}:${vulnerability.url}`,
          category: "security",
          severity,
          title: `${vulnerability.severity} vulnerability in ${vulnerability.name}`,
          detail: vulnerability.summary,
          recommendation: "Review the Dependabot advisory, upgrade the affected package, and re-run CI.",
          evidenceUrl: vulnerability.url,
          commitSha: null,
          file: "package.json",
        },
        now,
      ),
    );
  }

  for (const dependency of signals.dependencies.outdated.filter((entry) => entry.major).slice(0, 5)) {
    findings.push(
      finding(
        {
          fingerprint: `dependencies:major:${dependency.name}`,
          category: "dependencies",
          severity: "low",
          title: `${dependency.name} is a major version behind`,
          detail: `Declared "${dependency.current}"; npm latest is "${dependency.latest}".`,
          recommendation: "Plan the major upgrade and verify the build and tests afterwards.",
          evidenceUrl: `https://www.npmjs.com/package/${encodeURIComponent(dependency.name)}`,
          commitSha: null,
          file: "package.json",
        },
        now,
      ),
    );
  }

  if (signals.checks.hasPackageJson && !signals.checks.lockfile) {
    findings.push(
      finding(
        {
          fingerprint: "dependencies:no-lockfile",
          category: "dependencies",
          severity: "low",
          title: "No dependency lockfile",
          detail: "package.json exists but no package-lock.json, yarn.lock, pnpm-lock.yaml or bun lockfile was found.",
          recommendation: "Commit the lockfile so installs are reproducible.",
          evidenceUrl: `${signalRepoUrl(signals)}/blob/${signals.defaultBranch}/package.json`,
          commitSha: null,
          file: "package.json",
        },
        now,
      ),
    );
  }

  const claimed = evaluated.filter((entry) => entry.task.checked && !entry.implemented);
  if (claimed.length) {
    findings.push(
      finding(
        {
          fingerprint: "plan:unverified-claims",
          category: "plan",
          severity: "medium",
          title: `${claimed.length} checked plan item${claimed.length === 1 ? "" : "s"} without implementation evidence`,
          detail: `Plan items are marked complete but no matching commit or file evidence was found: ${claimed.slice(0, 3).map((entry) => entry.task.text).join("; ")}.`,
          recommendation: "Verify the work exists, or uncheck the item and record what remains.",
          evidenceUrl: null,
          commitSha: null,
          file: claimed[0]?.task.document ?? null,
        },
        now,
      ),
    );
  }

  if (!signals.documents.some((document) => document.kind === "plan" || document.kind === "roadmap")) {
    findings.push(
      finding(
        {
          fingerprint: "plan:missing",
          category: "documentation",
          severity: "medium",
          title: "No project plan found",
          detail: "Sentinel looked for PLAN.md, plan.md, ROADMAP.md, ROADMAP in docs/, and product specifications and found no planning document.",
          recommendation: "Add a plan.md with checkbox tasks, goals, completed work and upcoming work so progress can be tracked.",
          evidenceUrl: null,
          commitSha: null,
          file: "plan.md",
        },
        now,
      ),
    );
  }

  if (!signals.documents.some((document) => document.kind === "readme")) {
    findings.push(
      finding(
        {
          fingerprint: "documentation:no-readme",
          category: "documentation",
          severity: "low",
          title: "No README",
          detail: "The repository has no README.md at the root or in docs/.",
          recommendation: "Add a README with purpose, setup commands and current status.",
          evidenceUrl: null,
          commitSha: null,
          file: "README.md",
        },
        now,
      ),
    );
  }

  const bugs = signals.issues.filter((issue) => issue.labels.some((label) => /^(bug|defect|regression|type: ?bug)$/i.test(label)));
  if (bugs.length) {
    findings.push(
      finding(
        {
          fingerprint: "issues:open-bugs",
          category: "issues",
          severity: bugs.length >= 3 ? "medium" : "low",
          title: `${bugs.length} open bug issue${bugs.length === 1 ? "" : "s"}`,
          detail: bugs.slice(0, 3).map((issue) => `#${issue.number} ${issue.title}`).join("; "),
          recommendation: "Triage the open bug reports and link the highest impact ones to plan items.",
          evidenceUrl: bugs[0].url,
          commitSha: null,
          file: null,
        },
        now,
      ),
    );
  }

  const remaining = evaluated.filter((entry) => !entry.task.checked).length;
  if (signals.pushedAt && remaining > 0) {
    const days = Math.floor((Date.now() - new Date(signals.pushedAt).getTime()) / 86_400_000);
    if (days >= 120) {
      findings.push(
        finding(
          {
            fingerprint: "repository:stale",
            category: "repository",
            severity: "low",
            title: `No pushes for ${days} days with ${remaining} open plan items`,
            detail: `The last push was ${signals.pushedAt.slice(0, 10)} while the plan still has unchecked work.`,
            recommendation: "Decide whether to resume, re-scope, or archive the remaining plan items.",
            evidenceUrl: `${signalRepoUrl(signals)}/commits/${signals.defaultBranch}`,
            commitSha: null,
            file: null,
          },
          now,
        ),
      );
    }
  }

  if (signals.archived) {
    findings.push(
      finding(
        {
          fingerprint: "repository:archived",
          category: "repository",
          severity: "low",
          title: "Repository is archived",
          detail: "GitHub marks this repository as archived, so monitoring is read-only and work is frozen.",
          recommendation: "Unarchive the repository if active development should resume.",
          evidenceUrl: signalRepoUrl(signals),
          commitSha: null,
          file: null,
        },
        now,
      ),
    );
  }

  return findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

function signalRepoUrl(signals: ProjectSignals): string {
  return signals.repoUrl;
}

export function computeHealth(
  signals: ProjectSignals,
  findings: readonly Finding[],
  evaluated: readonly TaskEvaluation[],
): { health: ProjectHealth; reasons: string[] } {
  const reasons: string[] = [];
  const open = findings.filter((entry) => entry.status === "open");
  const critical = open.filter((entry) => entry.severity === "critical");
  const high = open.filter((entry) => entry.severity === "high");
  const medium = open.filter((entry) => entry.severity === "medium");
  const planPulls = signals.pulls.filter((pull) => pull.planRun).length;
  const remaining = evaluated.filter((entry) => !entry.task.checked).length;
  const checked = evaluated.filter((entry) => entry.task.checked).length;
  const implemented = evaluated.filter((entry) => entry.implemented).length;
  const daysSincePush = signals.pushedAt ? Math.floor((Date.now() - new Date(signals.pushedAt).getTime()) / 86_400_000) : null;

  if (signals.archived) {
    reasons.push("Repository is archived.");
    return { health: "needs_attention", reasons };
  }
  if (!signals.treePaths.length && !signals.commits.length) {
    reasons.push("Sentinel could not read repository contents or history.");
    return { health: "unknown", reasons };
  }
  if (critical.length) {
    reasons.push(...critical.map((entry) => entry.title));
    return { health: "failing", reasons: reasons.slice(0, 3) };
  }
  if (high.length) {
    reasons.push(...high.map((entry) => entry.title));
    return { health: "needs_attention", reasons: reasons.slice(0, 3) };
  }
  if (planPulls > 0 || signals.waitingMarkers.length > 0) {
    if (planPulls > 0) reasons.push(`${planPulls} Sentinel plan pull request${planPulls === 1 ? " is" : "s are"} waiting for review.`);
    reasons.push(...signals.waitingMarkers.slice(0, 2));
    return { health: "waiting_on_action", reasons };
  }
  if (daysSincePush != null && daysSincePush <= 21 && evaluated.length > 0 && (remaining > 0 || checked === 0)) {
    reasons.push(`Pushed ${daysSincePush === 0 ? "today" : `${daysSincePush} day${daysSincePush === 1 ? "" : "s"} ago`} with ${remaining} open plan item${remaining === 1 ? "" : "s"}.`);
    return { health: "in_development", reasons };
  }
  if (medium.length) {
    reasons.push(...medium.map((entry) => entry.title));
    return { health: "needs_attention", reasons: reasons.slice(0, 3) };
  }
  if (evaluated.length > 0 && checked === evaluated.length && implemented === checked) {
    const ci = signals.workflows.find((run) => run.status === "completed");
    reasons.push(`All ${evaluated.length} plan items are checked with implementation evidence.`);
    if (ci) reasons.push(`Latest CI "${ci.name}" concluded "${ci.conclusion}".`);
    return { health: "healthy", reasons };
  }
  if (evaluated.length === 0) {
    reasons.push("No plan tasks were found, so completion cannot be measured.");
    return { health: "unknown", reasons };
  }
  reasons.push(`${checked} of ${evaluated.length} plan items are checked; ${implemented} have implementation evidence.`);
  return { health: "healthy", reasons };
}

export function buildReadiness(
  signals: ProjectSignals,
  evaluated: readonly TaskEvaluation[],
  findings: readonly Finding[],
): ReadinessMetric[] {
  const ci = signals.workflows.find((run) => run.status === "completed");
  const ciPassing = ci?.conclusion === "success";
  const ciFailing = ci != null && ci.conclusion !== "success";
  const bugs = signals.issues.filter((issue) => issue.labels.some((label) => /^(bug|defect|regression|type: ?bug)$/i.test(label))).length;
  const documented = ["readme", "plan", "spec", "changelog"].filter((kind) => signals.documents.some((document) => document.kind === kind)).length;
  const vulnerabilityCount = signals.dependencies.vulnerable.length;
  const outdated = signals.dependencies.outdated.length;
  const claimed = evaluated.filter((entry) => entry.task.checked && !entry.implemented).length;
  const criticalOpen = findings.filter((entry) => entry.severity === "critical" && entry.status === "open").length;

  return [
    {
      label: "Build readiness",
      percent: signals.checks.workflows === 0 ? null : ciPassing ? 100 : ciFailing ? 0 : 50,
      detail: signals.checks.workflows === 0
        ? "No CI workflow detected."
        : ci
          ? `Latest run "${ci.name}" is ${ci.conclusion ?? ci.status}.`
          : "CI is configured but no completed run was found.",
      status: signals.checks.workflows === 0 ? "unknown" : ciPassing ? "pass" : ciFailing ? "fail" : "warn",
    },
    {
      label: "Testing",
      percent: signals.checks.testFiles === 0 ? 0 : ciPassing ? 100 : 40,
      detail: `${signals.checks.testFiles} test file${signals.checks.testFiles === 1 ? "" : "s"} detected${ciPassing ? "; latest CI run passed." : "; no passing CI run recorded."}`,
      status: signals.checks.testFiles === 0 ? "fail" : ciPassing ? "pass" : "warn",
    },
    {
      label: "Documentation",
      percent: Math.round((documented / 4) * 100),
      detail: `${documented} of 4 document types found (README, plan, product spec, changelog).`,
      status: documented >= 3 ? "pass" : documented >= 1 ? "warn" : "fail",
    },
    {
      label: "Dependencies",
      percent: !signals.dependencies.checked ? null : vulnerabilityCount > 0 ? 0 : outdated > 0 ? 60 : 100,
      detail: !signals.dependencies.checked
        ? signals.dependencies.unavailableReason ?? "Dependency data is unavailable."
        : `${vulnerabilityCount} advisory${vulnerabilityCount === 1 ? "" : "ies"}, ${outdated} major-version gap${outdated === 1 ? "" : "s"} across ${signals.dependencies.total} direct dependencies.`,
      status: !signals.dependencies.checked ? "unknown" : vulnerabilityCount > 0 ? "fail" : outdated > 0 ? "warn" : "pass",
    },
    {
      label: "Open bugs",
      percent: bugs === 0 ? 100 : Math.max(0, 100 - bugs * 15),
      detail: `${bugs} open issue${bugs === 1 ? "" : "s"} labelled bug/defect/regression; ${claimed} checked plan item${claimed === 1 ? "" : "s"} lack evidence; ${criticalOpen} critical finding${criticalOpen === 1 ? "" : "s"}.`,
      status: bugs === 0 && claimed === 0 && criticalOpen === 0 ? "pass" : bugs > 2 || criticalOpen > 0 ? "fail" : "warn",
    },
  ];
}

export function buildAttention(
  signals: ProjectSignals,
  evaluated: readonly TaskEvaluation[],
) {
  const waitingOnInput = [
    ...signals.pulls.filter((pull) => pull.planRun).map((pull) => `Review Sentinel plan PR #${pull.number}: ${pull.title}`),
    ...signals.waitingMarkers,
  ];
  if (signals.dependencies.unavailableReason) {
    waitingOnInput.push(`Dependency monitoring needs attention: ${signals.dependencies.unavailableReason}`);
  }

  const bySection = (pattern: RegExp) => evaluated.filter((entry) => pattern.test(entry.task.section));
  const completed = evaluated
    .filter((entry) => entry.state === "completed")
    .slice(-10)
    .map((entry) => ({ title: entry.task.text, section: entry.task.section, document: entry.task.document, line: entry.task.line, evidence: entry.matchedTokens.slice(0, 3).join(", ") }));
  const current = [...bySection(/(current|in progress|active|next)/i).filter((entry) => entry.task.checked || entry.state === "in_progress"), ...evaluated.filter((entry) => entry.state === "in_progress")]
    .filter((entry, index, list) => list.findIndex((other) => other.task.text === entry.task.text) === index)
    .slice(0, 8)
    .map((entry) => ({ title: entry.task.text, section: entry.task.section, document: entry.task.document, line: entry.task.line, evidence: entry.matchedTokens.slice(0, 3).join(", ") }));

  return {
    waitingOnInput: [...new Set(waitingOnInput)].slice(0, 8),
    upcoming: upcomingTasks(evaluated.map((entry) => entry.task), 10).map((task) => ({ title: task.text, section: task.section, document: task.document, line: task.line })),
    completed,
    current,
  };
}

export function buildActivity(signals: ProjectSignals): ActivityEvent[] {
  const events: ActivityEvent[] = [
    ...signals.commits.slice(0, 6).map((commit) => ({
      kind: "commit" as const,
      title: commit.message.split("\n")[0].slice(0, 140),
      url: commit.url,
      at: commit.at,
      meta: `${commit.sha.slice(0, 7)} by ${commit.author}`,
    })),
    ...signals.pulls.slice(0, 4).map((pull) => ({
      kind: "pull_request" as const,
      title: `#${pull.number} ${pull.title}`,
      url: pull.url,
      at: pull.at,
      meta: `${pull.planRun ? "Sentinel plan" : "Open"} PR · ${pull.branch} → ${pull.base}`,
    })),
    ...signals.workflows.slice(0, 5).map((run) => ({
      kind: "workflow" as const,
      title: `${run.name} — ${run.conclusion ?? run.status}`,
      url: run.url,
      at: run.at,
      meta: `${run.branch}${run.commitSha ? ` · ${run.commitSha.slice(0, 7)}` : ""}`,
    })),
    ...signals.deployments.slice(0, 2).map((deployment) => ({
      kind: "deployment" as const,
      title: `Deployment to ${deployment.environment} — ${deployment.state}`,
      url: deployment.url ?? signalRepoUrl(signals),
      at: deployment.at,
      meta: deployment.environment,
    })),
    ...signals.releases.slice(0, 2).map((release) => ({
      kind: "release" as const,
      title: `${release.name} (${release.tag})`,
      url: release.url,
      at: release.at,
      meta: "Release",
    })),
    ...signals.issues.slice(0, 3).map((issue) => ({
      kind: "issue" as const,
      title: `#${issue.number} ${issue.title}`,
      url: issue.url,
      at: issue.at,
      meta: issue.labels.length ? issue.labels.join(", ") : "Open issue",
    })),
  ];
  return events
    .filter((event) => Boolean(event.at))
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
    .slice(0, 14);
}
