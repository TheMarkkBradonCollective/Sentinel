import Link from "next/link";
import { Activity, AlertTriangle, ArrowLeft, ArrowUpRight, Boxes, CheckCircle2, Cloud, Clock3, Command, GitBranch, Github, RefreshCw, ShieldCheck } from "lucide-react";
import { HealthBadge, SeverityBadge, timeAgo } from "@/components/platforms-ui";
import MonitoringSettings from "@/components/MonitoringSettings";
import { collectAll, summarizePlatforms } from "@/lib/platforms/collect";
import { saveProjects } from "@/lib/platforms/store";
import { getRepositories } from "@/lib/github";
import { readSession } from "@/lib/session";
import { discoverInfrastructure } from "@/lib/integrations/discover";
import type { ProjectIntelligence } from "@/lib/platforms/types";

export const dynamic = "force-dynamic";

const HEALTH_ORDER: Record<ProjectIntelligence["health"], number> = {
  failing: 0,
  needs_attention: 1,
  waiting_on_action: 2,
  in_development: 3,
  unknown: 4,
  healthy: 5,
};

export default async function MyPlatformsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const fresh = params.fresh === "1";
  const session = await readSession();

  if (!session) {
    return (
      <main className="pf-page">
        <header className="pf-topbar"><Link href="/" className="pf-back"><ArrowLeft size={15} /> Command center</Link></header>
        <section className="pf-empty">
          <Github size={26} />
          <h1>Connect GitHub to open MyPlatforms</h1>
          <p>Sentinel reads each repository&apos;s plans, commits, workflows and deployments with your read-only GitHub session.</p>
          <a className="pf-primary" href="/api/auth/login">Connect GitHub</a>
        </section>
      </main>
    );
  }

  let projects: ProjectIntelligence[] = [];
  let error = "";
  let persistence: { ok: boolean; reason?: string; message?: string } = { ok: false };
  let infrastructure: Awaited<ReturnType<typeof discoverInfrastructure>>["discovery"] | null = null;
  try {
    const outcome = await discoverInfrastructure({ session, trigger: "dashboard", fresh });
    infrastructure = outcome.discovery;
    const repositories = outcome.repositories.length > 0 ? outcome.repositories : await getRepositories(session);
    projects = await collectAll(session, repositories, { fresh, discovery: infrastructure });
    const saved = await saveProjects(
      session,
      projects
        .map((project) => {
          const match = repositories.find((repo) => repo.full_name === project.fullName);
          return match ? { project, githubId: match.id } : null;
        })
        .filter((item): item is { project: ProjectIntelligence; githubId: number } => item != null),
    );
    persistence = saved.ok ? { ok: true } : { ok: false, reason: saved.reason, message: saved.message };
  } catch (err) {
    error = err instanceof Error ? err.message : "Could not read repositories from GitHub.";
  }

  const summary = summarizePlatforms(projects);
  const sorted = [...projects].sort((a, b) => HEALTH_ORDER[a.health] - HEALTH_ORDER[b.health] || (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
  const attention = projects
    .flatMap((project) => project.findings.filter((finding) => finding.severity === "critical" || finding.severity === "high").map((finding) => ({ project, finding })))
    .slice(0, 6);
  const upcoming = projects
    .flatMap((project) => project.attention.upcoming.slice(0, 2).map((task) => ({ project, task })))
    .slice(0, 6);

  return (
    <main className="pf-page">
      <header className="pf-topbar">
        <Link href="/" className="pf-back"><ArrowLeft size={15} /> Command center</Link>
        <div className="pf-topbar-actions">
          <Link href="/plan" className="pf-ghost"><Command size={14} /> Planner</Link>
          <Link href="/infrastructure" className="pf-ghost"><Cloud size={14} /> Infrastructure</Link>
          <a href={fresh ? "/platforms" : "/platforms?fresh=1"} className="pf-ghost"><RefreshCw size={14} /> {fresh ? "Cached scan" : "Scan all projects"}</a>
          <a href="https://github.com" target="_blank" rel="noreferrer" className="pf-ghost"><Github size={14} /> GitHub</a>
        </div>
      </header>

      <section className="pf-heading">
        <div>
          <div className="pf-eyebrow"><span className="pulse" /> MULTI-PROJECT MONITORING</div>
          <h1>MyPlatforms</h1>
          <p>Every connected repository, its real plan progress, current health and the work that is coming next.</p>
        </div>
        <div className="pf-scan-note">
          <Clock3 size={14} /> Last scan {new Date().toISOString().slice(11, 16)} UTC
          <span>{projects.length} repositories</span>
        </div>
      </section>

      {error && <div className="pf-banner pf-banner-error"><AlertTriangle size={16} /> {error} <a href="/api/auth/login">Reconnect GitHub</a></div>}
      {!error && projects.length === 0 && (
        <section className="pf-empty"><Boxes size={24} /><h2>No repositories returned</h2><p>This GitHub account has no repositories visible to Sentinel yet.</p></section>
      )}

      {projects.length > 0 && (
        <>
          <section className="pf-stats">
            <article><span>PROJECTS</span><b>{summary.totalProjects}</b><small>{summary.recentlyChanged} changed this week</small></article>
            <article><span>HEALTHY</span><b className="ok">{summary.healthy}</b><small>{summary.inDevelopment} actively developing</small></article>
            <article><span>NEEDS ATTENTION</span><b className="warn">{summary.needsAttention + summary.waitingOnAction}</b><small>{summary.waitingOnAction} waiting on you</small></article>
            <article><span>FAILING</span><b className="bad">{summary.failing}</b><small>{summary.unknown} unknown</small></article>
            <article><span>PLAN TASKS</span><b>{summary.completedTasks}/{summary.totalTasks}</b><small>{summary.implementedTasks} with implementation evidence</small></article>
            <article><span>OPEN FINDINGS</span><b className={summary.criticalFindings ? "bad" : summary.highFindings ? "warn" : "ok"}>{summary.openFindings}</b><small>{summary.criticalFindings} critical · {summary.highFindings} high</small></article>
          </section>

          {(attention.length > 0 || upcoming.length > 0) && (
            <section className="pf-two">
              <div className="pf-panel">
                <div className="pf-panel-head"><h2><AlertTriangle size={17} /> Needs action now</h2><span>{summary.criticalFindings + summary.highFindings} critical or high</span></div>
                {attention.length === 0 ? <p className="pf-muted">No critical or high findings across connected projects.</p> : (
                  <ul className="pf-compact">
                    {attention.map(({ project, finding }) => (
                      <li key={`${project.fullName}-${finding.fingerprint}`}>
                        <SeverityBadge severity={finding.severity} />
                        <div><b>{finding.title}</b><small>{project.fullName} · {finding.category}</small></div>
                        <Link href={`/projects/${project.owner}/${project.name}`}>Review</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="pf-panel">
                <div className="pf-panel-head"><h2><Activity size={17} /> Upcoming work</h2><span>From each plan document</span></div>
                {upcoming.length === 0 ? <p className="pf-muted">No unchecked plan items were found in the connected repositories.</p> : (
                  <ul className="pf-compact">
                    {upcoming.map(({ project, task }) => (
                      <li key={`${project.fullName}-${task.document}-${task.line}`}>
                        <span className="pf-dot" />
                        <div><b>{task.title}</b><small>{project.fullName} · {task.section}</small></div>
                        <Link href={`/projects/${project.owner}/${project.name}`}>Open</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}

          <div className="pf-section-head">
            <h2>Project dashboards</h2>
            <span>{summary.planDocumentsRead} plan documents read · {summary.limitations} monitoring limitations</span>
          </div>

          <section className="pf-grid">
            {sorted.map((project) => {
              const planned = project.progress.find((bar) => bar.key === "planned");
              const implemented = project.progress.find((bar) => bar.key === "implemented");
              const tested = project.progress.find((bar) => bar.key === "tested");
              const deployed = project.progress.find((bar) => bar.key === "deployed");
              const critical = project.findings.filter((finding) => finding.severity === "critical").length;
              const high = project.findings.filter((finding) => finding.severity === "high").length;
              return (
                <article className="pf-card" key={project.fullName}>
                  <div className="pf-card-head">
                    <div className="pf-card-title">
                      <div className="pf-repo-icon"><GitBranch size={16} /></div>
                      <div><h3>{project.name}</h3><small>{project.owner} · {project.private ? "Private" : "Public"}{project.archived ? " · archived" : ""}</small></div>
                    </div>
                    <HealthBadge health={project.health} />
                  </div>
                  <p className="pf-desc">{project.description || "No description in GitHub."}</p>
                  <div className="pf-card-progress">
                    {[planned, implemented, tested, deployed].filter(Boolean).map((bar) => (
                      <div className="pf-mini-bar" key={bar!.key}>
                        <span>{bar!.label}</span>
                        <div className="pf-track small"><i style={{ width: `${bar!.percent}%` }} /></div>
                        <b>{bar!.percent}%</b>
                      </div>
                    ))}
                  </div>
                  <div className="pf-card-stats">
                    <span><CheckCircle2 size={12} /> {project.planSummary.tasksDone}/{project.planSummary.tasksTotal} checked</span>
                    <span className={critical ? "bad" : high ? "warn" : ""}><AlertTriangle size={12} /> {project.findings.length} findings</span>
                    <span>{project.findings.length ? `${critical} critical · ${high} high` : "No issues detected"}</span>
                  </div>
                  <div className="pf-card-foot">
                    <span>Last push {timeAgo(project.pushedAt)}</span>
                    <div>
                      <a href={project.htmlUrl} target="_blank" rel="noreferrer" aria-label={`${project.name} on GitHub`}><Github size={14} /></a>
                      <Link href={`/projects/${project.owner}/${project.name}`}>Dashboard <ArrowUpRight size={13} /></Link>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>

          <section className="pf-panel pf-monitoring">
            <div className="pf-panel-head"><h2><ShieldCheck size={17} /> Monitoring sources</h2><span>{persistence.ok ? "Snapshot saved to Neon" : persistence.reason === "not_configured" ? "Neon not configured" : "Snapshot not saved"}</span></div>
            <div className="pf-health-line" style={{ marginBottom: 10 }}>
              <Link href="/infrastructure" className="pf-ghost"><Cloud size={13} /> Infrastructure connections</Link>
              <span className="pf-tag ok">
                {infrastructure?.connections.filter((connection) => connection.verified).length ?? 0}/3 providers verified
              </span>
              {(infrastructure?.unmatched.length ?? 0) > 0 && (
                <span className="pf-tag warn">{infrastructure?.unmatched.length} unmatched resources for review</span>
              )}
            </div>
            <div className="pf-source-grid">
              {["Repository metadata and default branch", "Commit history", "Open pull requests and issues", "GitHub Actions workflow runs", "Deployments and releases", "Dependabot alerts", "PLAN.md / plan.md / ROADMAP.md / PRODUCT_SPEC.md", "README and changelog files"].map((source) => (
                <span key={source}><CheckCircle2 size={12} /> {source}</span>
              ))}
            </div>
            <p className="pf-muted">
              Findings are calculated from live GitHub data. A finding means Sentinel observed a failing check or missing evidence — it is not a claim that the project is healthy or unhealthy overall.
              {summary.limitations > 0 ? ` ${summary.limitations} source limitation${summary.limitations === 1 ? " is" : "s are"} reported on the project dashboards.` : ""}
            </p>
          </section>

          <MonitoringSettings />
        </>
      )}
      <footer className="pf-footer">SENTINEL · MYPLATFORMS · SEE EVERYTHING. BUILD ANYTHING.</footer>
    </main>
  );
}
