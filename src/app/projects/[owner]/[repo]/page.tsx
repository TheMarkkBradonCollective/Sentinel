import Link from "next/link";
import { notFound } from "next/navigation";
import {
  Activity, AlertTriangle, ArrowLeft, ArrowUpRight, Boxes, CheckCircle2, Clock3, Command,
  FileText, GitBranch, GitCommitHorizontal, GitPullRequest, Github, LockKeyhole, RefreshCw,
  ShieldCheck, Workflow,
} from "lucide-react";
import { HealthBadge, MetricView, ProgressView, SeverityBadge, formatDate, formatDateTime, shortSha, timeAgo } from "@/components/platforms-ui";
import InfrastructurePanel from "@/components/InfrastructurePanel";
import { collectProject } from "@/lib/platforms/collect";
import { discoverInfrastructure } from "@/lib/integrations/discover";
import { readProjectHistory, saveProjectIntelligence } from "@/lib/platforms/store";
import { getRepositories } from "@/lib/github";
import { readSession } from "@/lib/session";
import type { Finding, ProjectIntelligence } from "@/lib/platforms/types";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  plan: "Plan",
  roadmap: "Roadmap",
  spec: "Product spec",
  readme: "README",
  changelog: "Changelog",
  checklist: "Checklist",
  other: "Document",
};

function FindingRow({ finding }: { finding: Finding }) {
  return (
    <li className="pf-finding">
      <SeverityBadge severity={finding.severity} />
      <div className="pf-finding-body">
        <div className="pf-finding-top">
          <b>{finding.title}</b>
          <span className="pf-tag">{finding.category}</span>
          <span className="pf-dim">{formatDate(finding.detectedAt)}</span>
        </div>
        <p>{finding.detail}</p>
        <small><b>Next step:</b> {finding.recommendation}</small>
        {(finding.evidenceUrl || finding.commitSha || finding.file) && (
          <div className="pf-finding-meta">
            {finding.file && <span><FileText size={11} /> {finding.file}</span>}
            {finding.commitSha && <span><GitCommitHorizontal size={11} /> {shortSha(finding.commitSha)}</span>}
            {finding.evidenceUrl && <a href={finding.evidenceUrl} target="_blank" rel="noreferrer">Evidence <ArrowUpRight size={11} /></a>}
          </div>
        )}
      </div>
    </li>
  );
}

function projectRepoUrl(project: ProjectIntelligence, suffix = ""): string {
  return `${project.htmlUrl}${suffix}`;
}

export default async function ProjectPage({ params, searchParams }: {
  params: Promise<{ owner: string; repo: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { owner, repo } = await params;
  const query = await searchParams;
  const session = await readSession();
  if (!session) return (
    <main className="pf-page">
      <section className="pf-empty"><Github size={24} /><h1>Connect GitHub to open this project</h1><a className="pf-primary" href="/api/auth/login">Connect GitHub</a></section>
    </main>
  );

  let project: ProjectIntelligence;
  let repoId = 0;
  let persistence = "Not saved";
  let history: Awaited<ReturnType<typeof readProjectHistory>> = [];
  try {
    const outcome = await discoverInfrastructure({ session, trigger: "dashboard", fresh: query.fresh === "1" });
    const repositories = outcome.repositories.length > 0 ? outcome.repositories : await getRepositories(session);
    const match = repositories.find((item) => item.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase());
    if (!match) notFound();
    repoId = match.id;
    project = await collectProject(session, match, { deep: true, fresh: query.fresh === "1", discovery: outcome.discovery });
    const saved = await saveProjectIntelligence(session, project, repoId);
    persistence = saved.ok ? "Saved to Neon" : saved.reason === "not_configured" ? "Neon not configured" : "Snapshot not saved";
    if (saved.ok) history = await readProjectHistory(repoId, 20);
  } catch {
    notFound();
  }

  const critical = project.findings.filter((finding) => finding.severity === "critical");
  const high = project.findings.filter((finding) => finding.severity === "high");
  const other = project.findings.filter((finding) => finding.severity === "medium" || finding.severity === "low");
  const openTasks = project.attention.upcoming;
  const docsPlan = project.documents.filter((document) => document.kind === "plan" || document.kind === "roadmap" || document.kind === "spec" || document.kind === "checklist");
  const otherDocs = project.documents.filter((document) => !docsPlan.includes(document));

  return (
    <main className="pf-page pf-detail">
      <header className="pf-topbar">
        <Link href="/platforms" className="pf-back"><ArrowLeft size={15} /> MyPlatforms</Link>
        <div className="pf-topbar-actions">
          <Link href="/plan" className="pf-ghost"><Command size={14} /> Planner</Link>
          <a href={query.fresh === "1" ? `/projects/${project.owner}/${project.name}` : `/projects/${project.owner}/${project.name}?fresh=1`} className="pf-ghost"><RefreshCw size={14} /> Re-scan</a>
          <a href={project.htmlUrl} target="_blank" rel="noreferrer" className="pf-ghost"><Github size={14} /> Open on GitHub</a>
        </div>
      </header>

      <section className="pf-project-head">
        <div>
          <div className="pf-eyebrow">PROJECT COMMAND CENTER · {project.owner}</div>
          <h1>{project.name}</h1>
          <p>{project.description || "No description in GitHub."}</p>
          <div className="pf-health-line">
            <HealthBadge health={project.health} />
            {project.healthReasons.map((reason) => <span key={reason} className="pf-reason">{reason}</span>)}
          </div>
        </div>
        <div className="pf-head-side">
          <span className={`pf-visibility ${project.private ? "private" : ""}`}>{project.private ? <LockKeyhole size={11} /> : null}{project.private ? "Private" : "Public"}</span>
          <small>Scanned {formatDateTime(project.monitoring.capturedAt)}</small>
        </div>
      </section>

      <section className="pf-meta-strip">
        <div><span>DEFAULT BRANCH</span><b><GitBranch size={13} /> {project.defaultBranch}</b></div>
        <div><span>LANGUAGE</span><b>{project.language || "Not detected"}</b></div>
        <div><span>LAST PUSH</span><b>{timeAgo(project.pushedAt)}</b></div>
        <div><span>OPEN ISSUES</span><b>{project.openIssues}</b></div>
        <div><span>PLAN DOCS READ</span><b>{project.planSummary.documentsRead}</b></div>
        <div><span>SNAPSHOT</span><b>{persistence}</b></div>
      </section>

      <InfrastructurePanel infrastructure={project.infrastructure} />

      <section className="pf-panel">
        <div className="pf-panel-head">
          <h2><Activity size={17} /> Progress, separated by evidence</h2>
          <span>{project.planSummary.tasksDone}/{project.planSummary.tasksTotal} checked · {project.planSummary.tasksImplemented} implemented · {project.planSummary.tasksClaimed} unverified claims</span>
        </div>
        <div className="pf-progress-grid">
          {project.progress.map((bar) => <ProgressView key={bar.key} label={bar.label} percent={bar.percent} done={bar.done} total={bar.total} basis={bar.basis} />)}
        </div>
        <div className="pf-source-grid">
          {project.readiness.map((metric) => <MetricView key={metric.label} metric={metric} />)}
        </div>
      </section>

      <div className="pf-three">
        <section className="pf-panel">
          <div className="pf-panel-head"><h2><CheckCircle2 size={16} /> Completed with evidence</h2><span>{project.attention.completed.length}</span></div>
          {project.attention.completed.length === 0 ? <p className="pf-muted">No plan item has both a checked box and matching implementation evidence.</p> : (
            <ul className="pf-task-list">
              {project.attention.completed.map((task) => (
                <li key={`${task.document}-${task.line}`}><CheckCircle2 size={13} className="ok" /><div><b>{task.title}</b><small>{task.section} · matched: {task.evidence || "repository evidence"}</small></div></li>
              ))}
            </ul>
          )}
        </section>
        <section className="pf-panel">
          <div className="pf-panel-head"><h2><Workflow size={16} /> Current development</h2><span>{project.attention.current.length}</span></div>
          {project.attention.current.length === 0 ? <p className="pf-muted">No in-progress items were found in the plan or code evidence.</p> : (
            <ul className="pf-task-list">
              {project.attention.current.map((task) => (
                <li key={`${task.document}-${task.line}-current`}><span className="pf-dot" /><div><b>{task.title}</b><small>{task.section}{task.evidence ? ` · code evidence: ${task.evidence}` : ""}</small></div></li>
              ))}
            </ul>
          )}
        </section>
        <section className="pf-panel">
          <div className="pf-panel-head"><h2><Clock3 size={16} /> Upcoming planned work</h2><span>{project.planSummary.tasksTotal - project.planSummary.tasksDone} remaining</span></div>
          {openTasks.length === 0 ? <p className="pf-muted">No unchecked plan items.</p> : (
            <ul className="pf-task-list">
              {openTasks.map((task) => <li key={`${task.document}-${task.line}-open`}><span className="pf-dot" /><div><b>{task.title}</b><small>{task.section} · {task.document} line {task.line}</small></div></li>)}
            </ul>
          )}
        </section>
      </div>

      <section className="pf-panel" id="findings">
        <div className="pf-panel-head">
          <h2><AlertTriangle size={17} /> Errors, bugs and risks</h2>
          <span>{critical.length} critical · {high.length} high · {other.length} medium/low</span>
        </div>
        {project.findings.length === 0 ? (
          <p className="pf-muted">No failing checks, missing documents or dependency advisories were detected in this scan. Sentinel only reports what it can observe; see the monitoring limitations below.</p>
        ) : (
          <>
            {critical.length > 0 && <h3 className="pf-sub">Critical</h3>}
            {critical.length > 0 && <ul className="pf-findings">{critical.map((finding) => <FindingRow key={finding.fingerprint} finding={finding} />)}</ul>}
            {high.length > 0 && <h3 className="pf-sub">High</h3>}
            {high.length > 0 && <ul className="pf-findings">{high.map((finding) => <FindingRow key={finding.fingerprint} finding={finding} />)}</ul>}
            {other.length > 0 && <h3 className="pf-sub">Medium and low</h3>}
            {other.length > 0 && <ul className="pf-findings">{other.map((finding) => <FindingRow key={finding.fingerprint} finding={finding} />)}</ul>}
          </>
        )}
        {project.bugs.length > 0 && (
          <div className="pf-bugs">
            <h3 className="pf-sub">Open bug issues</h3>
            <ul className="pf-link-list">{project.bugs.map((issue) => <li key={issue.number}><a href={issue.url} target="_blank" rel="noreferrer">#{issue.number} {issue.title} <ArrowUpRight size={11} /></a><small>{issue.labels.join(", ") || "bug"} · {timeAgo(issue.at)}</small></li>)}</ul>
          </div>
        )}
      </section>

      <div className="pf-two">
        <section className="pf-panel">
          <div className="pf-panel-head"><h2><GitCommitHorizontal size={16} /> Recent commits</h2><a href={projectRepoUrl(project, `/commits/${project.defaultBranch}`)} target="_blank" rel="noreferrer">All commits <ArrowUpRight size={12} /></a></div>
          {project.activity.filter((event) => event.kind === "commit").length === 0 ? <p className="pf-muted">No commits were returned for this repository.</p> : (
            <ul className="pf-feed">{project.activity.filter((event) => event.kind === "commit").map((event) => <li key={event.url}><div><a href={event.url} target="_blank" rel="noreferrer">{event.title}</a><small>{event.meta} · {timeAgo(event.at)}</small></div></li>)}</ul>
          )}
          {project.latest.commit && <p className="pf-muted">Latest: {shortSha(project.latest.commit.sha)} by {project.latest.commit.author} on {formatDate(project.latest.commit.at)}.</p>}
        </section>

        <section className="pf-panel">
          <div className="pf-panel-head"><h2><GitPullRequest size={16} /> Pull requests</h2><span>{project.pulls.length} open · {project.planSummary.planPullRequests} from Sentinel</span></div>
          {project.pulls.length === 0 ? <p className="pf-muted">No open pull requests.</p> : (
            <ul className="pf-link-list">
              {project.pulls.map((pull) => (
                <li key={pull.number}>
                  <a href={pull.url} target="_blank" rel="noreferrer">#{pull.number} {pull.title} <ArrowUpRight size={11} /></a>
                  <small>{pull.planRun ? "Sentinel plan PR" : `${pull.author} PR`} · {pull.branch} → {pull.base} · {timeAgo(pull.at)}</small>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="pf-two">
        <section className="pf-panel">
          <div className="pf-panel-head"><h2><Workflow size={16} /> Build and deployment history</h2><span>{project.checks.workflows} workflow file{project.checks.workflows === 1 ? "" : "s"}</span></div>
          <h3 className="pf-sub">Workflow runs</h3>
          {project.activity.filter((event) => event.kind === "workflow").length === 0 ? <p className="pf-muted">No GitHub Actions runs are visible. {project.checks.workflows === 0 ? "No workflow files exist in the repository." : ""}</p> : (
            <ul className="pf-feed">
              {project.activity.filter((event) => event.kind === "workflow").map((event) => (
                <li key={event.url}><span className={`pf-run-dot ${/success/.test(event.title) ? "ok" : /failure|timed_out|startup_failure|cancelled/.test(event.title) ? "bad" : ""}`} /><div><a href={event.url} target="_blank" rel="noreferrer">{event.title}</a><small>{event.meta} · {timeAgo(event.at)}</small></div></li>
              ))}
            </ul>
          )}
          <h3 className="pf-sub">Deployments and releases</h3>
          <ul className="pf-link-list">
            {project.latest.deployment && <li><a href={project.latest.deployment.url ?? project.htmlUrl} target="_blank" rel="noreferrer">Deployment to {project.latest.deployment.environment} — {project.latest.deployment.state} <ArrowUpRight size={11} /></a><small>{formatDateTime(project.latest.deployment.at)}</small></li>}
            {project.latest.release && <li><a href={project.latest.release.url} target="_blank" rel="noreferrer">Release {project.latest.release.tag} <ArrowUpRight size={11} /></a><small>{formatDate(project.latest.release.at)}</small></li>}
            {!project.latest.deployment && !project.latest.release && <li className="pf-muted">No deployments or releases are visible to Sentinel.</li>}
          </ul>
        </section>

        <section className="pf-panel">
          <div className="pf-panel-head"><h2><ShieldCheck size={16} /> Dependencies and security</h2><span>{project.checks.packageManager ?? "No package manifest"}</span></div>
          {!project.dependencies.checked ? (
            <p className="pf-muted">{project.dependencies.unavailableReason ?? "Dependency data is unavailable."}</p>
          ) : (
            <>
              <div className="pf-health-line">
                <span className="pf-tag">{project.dependencies.total} direct dependencies</span>
                <span className={`pf-tag ${project.dependencies.vulnerable.length ? "bad" : "ok"}`}>{project.dependencies.vulnerable.length} advisories</span>
                <span className={`pf-tag ${project.dependencies.outdated.some((entry) => entry.major) ? "warn" : "ok"}`}>{project.dependencies.outdated.length} outdated</span>
                <span className="pf-tag">{project.checks.testFiles} test files</span>
                <span className="pf-tag">{project.checks.lockfile ? "Lockfile present" : "No lockfile"}</span>
              </div>
              {project.dependencies.vulnerable.length > 0 && <ul className="pf-link-list">{project.dependencies.vulnerable.map((entry) => <li key={entry.url}><a href={entry.url} target="_blank" rel="noreferrer">{entry.severity}: {entry.name} <ArrowUpRight size={11} /></a><small>{entry.summary}</small></li>)}</ul>}
              {project.dependencies.outdated.length > 0 && <ul className="pf-link-list">{project.dependencies.outdated.map((entry) => <li key={entry.name}><span>{entry.name} <b>{entry.current}</b> → {entry.latest}</span><small>{entry.major ? "Major version gap" : "Version gap"}</small></li>)}</ul>}
              {project.dependencies.unavailableReason && <p className="pf-muted">{project.dependencies.unavailableReason}</p>}
            </>
          )}
        </section>
      </div>

      <section className="pf-panel">
        <div className="pf-panel-head"><h2><FileText size={16} /> Project documentation</h2><span>{project.documents.length} documents found · {project.planSummary.documentsRead} read</span></div>
        {project.documents.length === 0 ? <p className="pf-muted">No README, plan, roadmap or specification files were found in the repository root or docs/.</p> : (
          <div className="pf-docs">
            {[...docsPlan, ...otherDocs].map((document) => (
              <div className="pf-doc" key={document.path}>
                <div><b>{document.path}</b><small>{KIND_LABEL[document.kind] ?? "Document"} · {document.reading === "read" ? "read by Sentinel" : document.reading === "unreadable" ? "unreadable" : "metadata only"}</small></div>
                <div className="pf-doc-meta">
                  <span>{document.doneTasks}/{document.totalTasks} tasks</span>
                  {document.htmlUrl && <a href={document.htmlUrl} target="_blank" rel="noreferrer">Open <ArrowUpRight size={11} /></a>}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="pf-panel">
        <div className="pf-panel-head"><h2><Activity size={16} /> Recorded change history</h2><span>{history.length} saved events</span></div>
        {history.length === 0 ? (
          <p className="pf-muted">No saved history yet. Sentinel records commits, workflow results, deployments and plan-document changes on every scan once Neon is configured and migrated.</p>
        ) : (
          <ul className="pf-feed">
            {history.map((event) => (
              <li key={`${event.kind}-${event.occurredAt}-${event.title}`}>
                <span className={`pf-run-dot ${event.kind === "plan_change" ? "ok" : ""}`} />
                <div><a href={event.url || project.htmlUrl} target="_blank" rel="noreferrer">{event.title}</a><small>{event.kind.replace("_", " ")}{event.meta ? ` · ${event.meta}` : ""} · {timeAgo(event.occurredAt)}</small></div>
              </li>
            ))}
          </ul>
        )}
        <h3 className="pf-sub">Latest live events</h3>
        <ul className="pf-feed">
          {project.activity.map((event) => (
            <li key={`${event.kind}-${event.url}`}>
              <span className={`pf-run-dot ${event.kind === "workflow" && /success/.test(event.title) ? "ok" : event.kind === "workflow" && /failure|timed_out|startup_failure/.test(event.title) ? "bad" : ""}`} />
              <div><a href={event.url} target="_blank" rel="noreferrer">{event.title}</a><small>{event.kind.replace("_", " ")} · {event.meta} · {timeAgo(event.at)}</small></div>
            </li>
          ))}
        </ul>
      </section>

      <section className="pf-panel">
        <div className="pf-panel-head"><h2><ShieldCheck size={16} /> Monitoring configuration</h2><a href="/api/monitoring/settings">Settings API <ArrowUpRight size={11} /></a></div>
        <div className="pf-health-line">
          <span className="pf-tag">{project.monitoring.deep ? "Deep scan" : "Standard scan"}</span>
          <span className="pf-tag">Snapshot: {persistence}</span>
          <span className="pf-tag">Cache: 90 seconds</span>
          <span className="pf-tag">Read-only GitHub access</span>
        </div>
        <div className="pf-source-grid">{project.monitoring.watchedSources.map((source) => <span key={source}><CheckCircle2 size={11} /> {source}</span>)}</div>
        <h3 className="pf-sub">Monitoring limitations</h3>
        {project.monitoring.limitations.length === 0 ? <p className="pf-muted">Every monitoring source responded for this scan.</p> : (
          <ul className="pf-link-list">
            {project.monitoring.limitations.map((limitation) => <li key={`${limitation.source}-${limitation.message}`}><span>{limitation.source}</span><small>{limitation.message}</small></li>)}
          </ul>
        )}
        <p className="pf-muted">Sentinel monitors with read-only GitHub permissions. Plan changes are written only when you run a plan and are always opened as a review pull request on a dedicated branch.</p>
      </section>

      <div className="pf-detail-actions">
        <Link href="/platforms" className="pf-primary"><Boxes size={14} /> Back to MyPlatforms</Link>
        <Link href="/plan" className="pf-ghost"><Command size={14} /> Open Planner</Link>
      </div>
      <footer className="pf-footer">SENTINEL · {project.fullName} · EVIDENCE-BASED PROJECT INTELLIGENCE</footer>
    </main>
  );
}
