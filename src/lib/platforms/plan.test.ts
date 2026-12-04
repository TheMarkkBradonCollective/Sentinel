import assert from "node:assert/strict";
import test from "node:test";
import { dedupeTasks, parsePlanMarkdown, taskTokens, upcomingTasks } from "./markdown";
import { buildFindings, buildProgress, computeHealth, evaluateTasks } from "./evidence";
import { __testing, classifyDocument, summarizePlatforms } from "./collect";
import type { ProjectIntelligence, ProjectSignals } from "./types";

const PLAN = `# LoftLife Plan

## Current state
- [x] Character creator implemented in src/character/creator.ts
- [x] Authentication
- [ ] Multiplayer synchronization

## Upcoming work
- [ ] Mobile compatibility
- [ ] Interiors for player housing

## Blockers
Waiting on the Neon production credentials before deployment.

## Change history
- [x] Earlier work that should still be counted
`;

function makeSignals(overrides: Partial<ProjectSignals> = {}): ProjectSignals {
  const parsed = parsePlanMarkdown(PLAN, "plan.md");
  const base: ProjectSignals = {
    fullName: "TheMarkkBradonCollective/LoftLife",
    repoUrl: "https://github.com/TheMarkkBradonCollective/LoftLife",
    defaultBranch: "main",
    archived: false,
    pushedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    openIssues: 1,
    issues: [],
    commits: [
      { sha: "abcdef123456", message: "add character creator", author: "mark", at: new Date().toISOString(), url: "https://github.com/x/y/commit/abcdef1" },
      { sha: "1234567890ab", message: "implement authentication middleware", author: "mark", at: new Date().toISOString(), url: "https://github.com/x/y/commit/1234567" },
    ],
    workflows: [
      { id: "1", name: "CI", status: "completed", conclusion: "success", branch: "main", commitSha: "abcdef123456", url: "https://github.com/x/y/actions/1", at: new Date().toISOString() },
    ],
    deployments: [],
    releases: [],
    pulls: [],
    treePaths: ["src/character/creator.ts", "src/auth/middleware.ts", "src/player/interiors.ts", "package-lock.json", "src/app/page.test.ts"],
    documents: [
      { path: "plan.md", kind: "plan", sha: "sha1", size: 100, htmlUrl: null, updatedAt: null, totalTasks: parsed.checklists.length, doneTasks: 3, reading: "read" },
    ],
    tasks: parsed.checklists,
    waitingMarkers: parsed.waitingMarkers,
    dependencies: { checked: true, total: 2, outdated: [], vulnerable: [] },
    checks: { workflows: 1, testFiles: 1, lockfile: true, packageManager: "npm", hasPackageJson: true },
    deep: false,
    limitations: [],
    capturedAt: new Date().toISOString(),
  };
  return { ...base, ...overrides };
}

test("parses checkbox tasks with their sections and waits", () => {
  const parsed = parsePlanMarkdown(PLAN, "plan.md");
  assert.equal(parsed.checklists.length, 6);
  assert.equal(parsed.checklists.filter((task) => task.checked).length, 3);
  assert.equal(parsed.checklists[0].section, "Current state");
  assert.equal(parsed.checklists[0].document, "plan.md");
  assert.equal(parsed.checklists.some((task) => task.text === "Mobile compatibility" && task.section === "Upcoming work"), true);
  assert.equal(parsed.waitingMarkers.length, 1);
  assert.match(parsed.waitingMarkers[0], /Neon production credentials/);
  assert.equal(parsed.sections.includes("Change history"), true);
});

test("deduplicates the same task across plan and roadmap documents", () => {
  const a = parsePlanMarkdown("- [ ] Mobile compatibility", "plan.md");
  const b = parsePlanMarkdown("- [x] Mobile compatibility", "ROADMAP.md");
  const tasks = dedupeTasks([...a.checklists, ...b.checklists]);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].document, "plan.md");
});

test("unchecked upcoming work is preferred for the next-work list", () => {
  const parsed = parsePlanMarkdown(PLAN, "plan.md");
  const upcoming = upcomingTasks(parsed.checklists, 5);
  assert.deepEqual(upcoming.map((task) => task.text), ["Mobile compatibility", "Interiors for player housing"]);
});

test("task tokens drop generic words that would match everything", () => {
  assert.deepEqual(taskTokens("Add multiplayer synchronization support"), ["multiplayer", "synchronization"]);
});

test("a checked box without repository evidence is a claim, not completion", () => {
  const signals = makeSignals();
  const evaluated = evaluateTasks(signals.tasks, signals);
  const character = evaluated.find((entry) => entry.task.text.startsWith("Character creator"));
  const authentication = evaluated.find((entry) => entry.task.text === "Authentication");
  const multiplayer = evaluated.find((entry) => entry.task.text === "Multiplayer synchronization");
  assert.equal(character?.state, "completed");
  assert.equal(character?.implemented, true);
  assert.equal(authentication?.state, "completed");
  assert.equal(multiplayer?.state, "not_started");
  assert.equal(multiplayer?.implemented, false);
});

test("claimed work is detected when a checkbox has no matching commit or file", () => {
  const signals = makeSignals({
    commits: [],
    treePaths: ["README.md"],
  });
  const evaluated = evaluateTasks(signals.tasks, signals);
  const claimed = evaluated.filter((entry) => entry.task.checked && !entry.implemented);
  assert.equal(claimed.length > 0, true);
  const findings = buildFindings(signals, evaluated, new Date().toISOString());
  assert.equal(findings.some((finding) => finding.fingerprint === "plan:unverified-claims"), true);
});

test("progress separates planned, implemented, tested and deployed evidence", () => {
  const signals = makeSignals({
    deployments: [{ id: "d1", environment: "production", state: "success", at: new Date().toISOString(), url: null }],
    releases: [{ name: "v1", tag: "v1.0.0", at: new Date().toISOString(), url: "https://github.com/x/y/releases/v1" }],
  });
  const evaluated = evaluateTasks(signals.tasks, signals);
  const bars = buildProgress(signals, evaluated);
  const planned = bars.find((bar) => bar.key === "planned");
  const implemented = bars.find((bar) => bar.key === "implemented");
  const tested = bars.find((bar) => bar.key === "tested");
  const deployed = bars.find((bar) => bar.key === "deployed");
  assert.equal(planned?.done, 3);
  assert.equal(planned?.total, 6);
  assert.equal(implemented?.done, 2);
  assert.equal(tested?.done, 2);
  assert.equal(deployed?.percent, 100);
  assert.match(tested?.basis ?? "", /passed/);
});

test("tested progress stays zero when CI is failing", () => {
  const signals = makeSignals({
    workflows: [{ id: "1", name: "CI", status: "completed", conclusion: "failure", branch: "main", commitSha: "abcdef123456", url: "https://x", at: new Date().toISOString() }],
  });
  const evaluated = evaluateTasks(signals.tasks, signals);
  const bars = buildProgress(signals, evaluated);
  assert.equal(bars.find((bar) => bar.key === "tested")?.done, 0);
  assert.equal(bars.find((bar) => bar.key === "deployed")?.percent, 0);
});

test("failing CI on the default branch produces a critical finding and failing health", () => {
  const signals = makeSignals({
    workflows: [{ id: "1", name: "CI", status: "completed", conclusion: "failure", branch: "main", commitSha: "abcdef123456", url: "https://x", at: new Date().toISOString() }],
  });
  const evaluated = evaluateTasks(signals.tasks, signals);
  const findings = buildFindings(signals, evaluated, new Date().toISOString());
  const buildFinding = findings.find((finding) => finding.fingerprint === "build:ci-failing");
  assert.equal(buildFinding?.severity, "critical");
  assert.equal(computeHealth(signals, findings, evaluated).health, "failing");
});

test("a Sentinel plan pull request puts the project in waiting-on-action", () => {
  const signals = makeSignals({
    pulls: [{ number: 7, title: "Sentinel plan: LoftLife", url: "https://x/pull/7", at: new Date().toISOString(), branch: "sentinel/plan-1", base: "main", author: "mark", planRun: true }],
  });
  const evaluated = evaluateTasks(signals.tasks, signals);
  const findings = buildFindings(signals, evaluated, new Date().toISOString());
  assert.equal(computeHealth(signals, findings, evaluated).health, "waiting_on_action");
});

test("recent pushes with remaining plan work read as in development", () => {
  const signals = makeSignals({ waitingMarkers: [] });
  const evaluated = evaluateTasks(signals.tasks, signals);
  const findings = buildFindings(signals, evaluated, new Date().toISOString());
  assert.equal(computeHealth(signals, findings, evaluated).health, "in_development");
});

test("a repository with no plan is reported, not guessed", () => {
  const signals = makeSignals({ tasks: [], documents: [], waitingMarkers: [] });
  const findings = buildFindings(signals, [], new Date().toISOString());
  assert.equal(findings.some((finding) => finding.fingerprint === "plan:missing"), true);
  assert.equal(computeHealth(signals, findings, []).health, "needs_attention");
});

test("document names are matched in every supported case", () => {
  assert.equal(classifyDocument("PLAN.md")?.kind, "plan");
  assert.equal(classifyDocument("plan.md")?.kind, "plan");
  assert.equal(classifyDocument("docs/ROADMAP.md")?.kind, "roadmap");
  assert.equal(classifyDocument("PRODUCT_SPEC.md")?.kind, "spec");
  assert.equal(classifyDocument("docs/product-spec.md")?.kind, "spec");
  assert.equal(classifyDocument("README.md")?.kind, "readme");
  assert.equal(classifyDocument("docs/README.md")?.kind, "readme");
  assert.equal(classifyDocument("CHANGELOG.md")?.kind, "changelog");
  assert.equal(classifyDocument("docs/implementation-plan.md")?.kind, "checklist");
  assert.equal(classifyDocument("src/index.ts"), null);
});

test("only major version gaps count as outdated majors", () => {
  assert.equal(__testing.declaredMajor("^1.2.3"), 1);
  assert.equal(__testing.declaredMajor(">=2.0.0"), 2);
  assert.equal(__testing.declaredMajor("workspace:*"), null);
  assert.equal(__testing.declaredMajor("*"), null);
  assert.deepEqual(__testing.parsePackageJson('{"dependencies":{"next":"15.5.6"}}'), { dependencies: { next: "15.5.6" }, devDependencies: {} });
  assert.equal(__testing.parsePackageJson("not json"), null);
});

test("platform summary counts real health and task totals", () => {
  const signals = makeSignals();
  const evaluated = evaluateTasks(signals.tasks, signals);
  const project = {
    health: "in_development",
    archived: false,
    pushedAt: signals.pushedAt,
    planSummary: { tasksTotal: 6, tasksDone: 3, tasksImplemented: 2, documentsRead: 1 },
    findings: [{ severity: "high" }, { severity: "critical" }],
    monitoring: { limitations: [{ source: "x", message: "y" }] },
  } as unknown as ProjectIntelligence;
  const summary = summarizePlatforms([project]);
  assert.equal(summary.totalProjects, 1);
  assert.equal(summary.inDevelopment, 1);
  assert.equal(summary.totalTasks, 6);
  assert.equal(summary.completedTasks, 3);
  assert.equal(summary.remainingTasks, 3);
  assert.equal(summary.criticalFindings, 1);
  assert.equal(summary.highFindings, 1);
  assert.equal(summary.limitations, 1);
  assert.equal(evaluated.length, 6);
});
