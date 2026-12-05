import Link from "next/link";
import { notFound } from "next/navigation";
import {
  Activity, AlertTriangle, ArrowLeft, ArrowUpRight, Boxes, CheckCircle2, Clock3, Cloud, Command,
  Database, FileText, GitBranch, GitCommitHorizontal, GitPullRequest, Github, Globe, LockKeyhole,
  RefreshCw, Server, ShieldCheck, Smartphone, Users, Workflow,
} from "lucide-react";
import { HealthBadge, MetricView, ProgressView, SeverityBadge, formatDate, formatDateTime, shortSha, timeAgo } from "@/components/platforms-ui";
import InfrastructurePanel from "@/components/InfrastructurePanel";
import {
  CapabilityLine, CoverageTable, HealthSubsystemGrid, MetricTile, Section, SectionNav, Sparkline,
  StatusPill, UptimeBars, formatBytes,
} from "@/components/application-ui";
import { collectProject } from "@/lib/platforms/collect";
import { discoverInfrastructure } from "@/lib/integrations/discover";
import { collectApplication } from "@/lib/application/collect";
import { readProjectHistory, saveProjectIntelligence } from "@/lib/platforms/store";
import { getRepositories } from "@/lib/github";
import { readSession } from "@/lib/session";
import type { ApplicationIntelligence } from "@/lib/application/types";
import type { Finding, ProjectIntelligence } from "@/lib/platforms/types";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  plan: "Plan", roadmap: "Roadmap", spec: "Product spec", readme: "README",
  changelog: "Changelog", checklist: "Checklist", other: "Document",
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

export default async function ProjectPage({ params, searchParams }: {
  params: Promise<{ owner: string; repo: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { owner, repo } = await params;
  const query = await searchParams;
  const fresh = query.fresh === "1";
  const session = await readSession();
  if (!session) return (
    <main className="pf-page">
      <section className="pf-empty"><Github size={24} /><h1>Connect GitHub to open this application</h1><a className="pf-primary" href="/api/auth/login">Connect GitHub</a></section>
    </main>
  );

  let project: ProjectIntelligence;
  let repository: Awaited<ReturnType<typeof getRepositories>>[number];
  let discovery: Awaited<ReturnType<typeof discoverInfrastructure>>["discovery"];
  let repoId = 0;
  let persistence = "Not saved";
  let history: Awaited<ReturnType<typeof readProjectHistory>> = [];
  try {
    const outcome = await discoverInfrastructure({ session, trigger: "dashboard", fresh });
    discovery = outcome.discovery;
    const repositories = outcome.repositories.length > 0 ? outcome.repositories : await getRepositories(session);
    const match = repositories.find((item) => item.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase());
    if (!match) notFound();
    repository = match;
    repoId = match.id;
    project = await collectProject(session, match, { deep: true, fresh, discovery });
    const saved = await saveProjectIntelligence(session, project, repoId);
    persistence = saved.ok ? "Saved to Neon" : saved.reason === "not_configured" ? "Neon not configured" : "Snapshot not saved";
    if (saved.ok) history = await readProjectHistory(repoId, 20);
  } catch {
    notFound();
  }

  let application: ApplicationIntelligence | null = null;
  let applicationError = "";
  try {
    application = await collectApplication({ session, repo: repository, project, discovery });
  } catch (error) {
    applicationError = error instanceof Error ? error.message : "Application intelligence could not be collected.";
  }

  const health = application?.health;
  const website = application?.website;
  const users = application?.users;
  const database = application?.database;
  const cloudflare = application?.cloudflare;
  const api = application?.api;

  const critical = project.findings.filter((finding) => finding.severity === "critical");
  const high = project.findings.filter((finding) => finding.severity === "high");
  const other = project.findings.filter((finding) => finding.severity === "medium" || finding.severity === "low");
  const securityFindings = project.findings.filter((finding) => finding.category === "security" || finding.category === "dependencies");
  const openTasks = project.attention.upcoming;
  const docsPlan = project.documents.filter((document) => ["plan", "roadmap", "spec", "checklist"].includes(document.kind));
  const otherDocs = project.documents.filter((document) => !docsPlan.includes(document));
  const productionDeployment = cloudflare?.deployments.production ?? null;
  const traffic = cloudflare?.traffic.value ?? null;
  const answers: Array<[string, string]> = [
    ["Online?", website ? `${website.state}${website.httpStatus ? ` · HTTP ${website.httpStatus}` : ""}${website.responseMs ? ` · ${website.responseMs} ms` : ""}` : "Not checked"],
    ["Registered users", users?.registeredUsers.value != null ? users.registeredUsers.value.toLocaleString("en-US") : users?.requirement ?? "Unavailable"],
    ["Actively using it", users?.dau.value != null ? `${users.dau.value.toLocaleString("en-US")} daily active` : users?.activeUsers.value != null ? `${users.activeUsers.value} active` : "Unavailable"],
    ["Database", database?.project ? `${database.project.name} · ${database.detail}` : database?.detail ?? "Unavailable"],
    ["Cloudflare", cloudflare?.zone ? `${cloudflare.zone.name} · ${cloudflare.zone.status}` : cloudflare?.detail ?? "Unavailable"],
    ["Deployments", productionDeployment ? `${productionDeployment.status}${productionDeployment.at ? ` · ${timeAgo(productionDeployment.at)}` : ""}` : "No deployment record"],
    ["Errors", `${critical.length} critical · ${high.length} high findings`],
    ["What changed", project.latest.commit ? `${project.latest.commit.message} (${timeAgo(project.latest.commit.at)})` : "No commits returned"],
    ["Needs attention", health?.worst ? `${health.subsystems.find((entry) => entry.key === health?.worst)?.label}: ${health.subsystems.find((entry) => entry.key === health?.worst)?.detail}` : "No verified subsystem is degraded"],
  ];

  return (
    <main className="pf-page pf-detail app-page">
      <header className="pf-topbar">
        <Link href="/platforms" className="pf-back"><ArrowLeft size={15} /> MyPlatforms</Link>
        <div className="pf-topbar-actions">
          <Link href="/infrastructure" className="pf-ghost"><Cloud size={14} /> Infrastructure</Link>
          <Link href="/plan" className="pf-ghost"><Command size={14} /> Planner</Link>
          <a href={fresh ? `/projects/${project.owner}/${project.name}` : `/projects/${project.owner}/${project.name}?fresh=1`} className="pf-ghost"><RefreshCw size={14} /> Re-scan</a>
          <a href={project.htmlUrl} target="_blank" rel="noreferrer" className="pf-ghost"><Github size={14} /> GitHub</a>
        </div>
      </header>

      <section className="pf-project-head">
        <div>
          <div className="pf-eyebrow">APPLICATION CONTROL CENTER · {project.owner}</div>
          <h1>{project.name}</h1>
          <p>{project.description || "No description in GitHub."}</p>
          <div className="pf-health-line">
            {health && <StatusPill status={health.overall} />}
            <HealthBadge health={project.health} />
            <span className="pf-reason">{health?.summary ?? project.healthReasons[0]}</span>
          </div>
        </div>
        <div className="pf-head-side">
          <span className={`pf-visibility ${project.private ? "private" : ""}`}>{project.private ? <LockKeyhole size={11} /> : null}{project.private ? "Private" : "Public"}</span>
          <small>Last checked {formatDateTime(application?.capturedAt ?? project.monitoring.capturedAt)}</small>
          <small>Snapshot: {persistence}</small>
        </div>
      </section>

      <SectionNav />

      <Section id="overview" eyebrow="COMPLETE APPLICATION HEALTH" title="Overview" actions={<span>{health ? `${health.subsystems.filter((entry) => entry.verification === "verified").length}/${health.subsystems.length} subsystems verified` : "Not collected"}</span>}>
        {applicationError && <div className="pf-banner pf-banner-error"><AlertTriangle size={16} /> Application intelligence could not be collected: {applicationError}. GitHub data below is still live.</div>}
        <div className="app-overview-grid">
          <div className="app-status-hero">
            <header>
              <h3>{health?.overall ? health.overall.charAt(0).toUpperCase() + health.overall.slice(1) : "Unknown"}</h3>
              {health && <StatusPill status={health.overall} />}
            </header>
            <p>{health?.summary ?? "No application health was collected for this scan."}</p>
            <small>Updated {formatDateTime(health?.updatedAt)} · website checked {website?.checkedAt ? timeAgo(website.checkedAt) : "never"}</small>
          </div>
          <div className="app-answers">
            {answers.map(([label, value]) => (
              <div className="app-answer" key={label}><span>{label}</span><b>{value}</b></div>
            ))}
          </div>
        </div>
        {health && <HealthSubsystemGrid health={health} />}
        <div className="app-note app-note-warn">
          <ShieldCheck size={13} />
          <span>A verified website cannot mask a failing database, API or deployment: the overall status is the worst verified subsystem. Sources that could not be read are shown as unknown, never as healthy.</span>
        </div>
      </Section>

      <Section id="website" eyebrow="AVAILABILITY, DOMAIN AND DEPLOYMENT" title="Website" actions={<span>{website?.url ?? "No URL declared"}</span>}>
        {!website ? <p className="app-empty">Website intelligence was not collected.</p> : (
          <>
            <div className="app-metrics">
              <article className="app-metric"><span>STATUS</span><b>{website.state}</b><small>{website.checkedAt ? `Checked ${formatDateTime(website.checkedAt)}` : "Never checked"}</small></article>
              <article className="app-metric"><span>HTTP RESPONSE</span><b>{website.httpStatus ?? "—"}</b><small>{website.httpStatus ? "Observed directly" : "No response"}</small></article>
              <article className="app-metric"><span>RESPONSE TIME</span><b>{website.responseMs != null ? `${website.responseMs} ms` : "—"}</b><small>Single request, not an average</small></article>
              <MetricTile label="UPTIME 7D" metric={{ state: website.uptime[1]?.percent == null ? "unavailable" : "available", detail: website.uptime[1]?.checks ? `${website.uptime[1].up}/${website.uptime[1].checks} checks` : "No stored checks", value: website.uptime[1]?.percent ?? null }} format="percent" />
              <article className="app-metric"><span>VERSION</span><b>{website.version.value ?? "Unavailable"}</b><small>{website.version.value ? "Declared production version" : website.version.requirement}</small></article>
              <article className="app-metric"><span>ENVIRONMENT</span><b>{website.environment ?? "Not declared"}</b><small>{website.environment ? "From sentinel.json" : "Declare application.environment"}</small></article>
              <article className="app-metric"><span>FRAMEWORK</span><b>{website.framework.value?.name ?? "Unknown"}</b><small>{website.framework.value?.version ?? website.framework.detail}</small></article>
              <article className="app-metric"><span>PWA</span><b>{website.pwa.value ? (website.pwa.value.manifest && website.pwa.value.serviceWorker ? "Manifest + SW" : website.pwa.value.manifest ? "Manifest only" : website.pwa.value.serviceWorker ? "Service worker only" : "Not detected") : "Unknown"}</b><small>{website.pwa.detail}</small></article>
            </div>

            <div className="app-two" style={{ marginTop: 12 }}>
              <div className="app-card">
                <div className="app-card-head"><h3><Globe size={14} /> Availability history</h3><span>{website.history.length} stored checks</span></div>
                {website.history.length === 0 ? (
                  <p className="app-muted">No check history is stored yet. Each scan writes one row; scheduled monitoring adds more once DATABASE_URL and MONITORING_CRON_SECRET are set.</p>
                ) : (
                  <>
                    <UptimeBars checks={website.history} />
                    <Sparkline points={website.history.slice(-40).map((check) => check.responseMs)} label="Response time, last 40 checks (ms)" color="#63c9ee" />
                  </>
                )}
                {website.check.requirement && <CapabilityLine capability={website.check} />}
              </div>
              <div className="app-card">
                <div className="app-card-head"><h3><Server size={14} /> Delivery</h3><span>{productionDeployment?.id ? shortSha(productionDeployment.id) : "No deployment"}</span></div>
                <div className="app-kv">
                  <div><span>Latest deployment</span><b>{productionDeployment ? `${productionDeployment.status}${productionDeployment.at ? ` · ${formatDateTime(productionDeployment.at)}` : ""}` : "Unavailable"}</b></div>
                  <div><span>Deployment URL</span><b>{productionDeployment?.url ? <a href={productionDeployment.url} target="_blank" rel="noreferrer">{productionDeployment.url} <ArrowUpRight size={10} /></a> : "Not recorded"}</b></div>
                  <div><span>Live URL</span><b>{website.url ? <a href={website.url} target="_blank" rel="noreferrer">{website.url} <ArrowUpRight size={10} /></a> : "Declare application.website"}</b></div>
                  <div><span>Domain</span><b>{website.domain.host ?? "Unknown"}</b></div>
                  <div><span>SSL mode</span><b>{website.domain.ssl.value?.mode ?? website.domain.ssl.detail}</b></div>
                  <div><span>Certificate expiry</span><b>{website.domain.ssl.value?.expiresAt ? `${formatDate(website.domain.ssl.value.expiresAt)} (${website.domain.ssl.value.daysRemaining ?? "?"} days)` : website.domain.ssl.detail}</b></div>
                </div>
                {website.domain.ssl.requirement && <CapabilityLine capability={website.domain.ssl} />}
              </div>
            </div>

            <div className="app-card">
              <div className="app-card-head"><h3><Smartphone size={14} /> Android</h3><span>{website.android.value?.applicationId ?? "Not configured"}</span></div>
              {website.android.value ? (
                <div className="app-kv">
                  <div><span>Application ID</span><b>{website.android.value.applicationId ?? "Not declared"}</b></div>
                  <div><span>Latest release</span><b>{website.android.value.latestTag ? <a href={website.android.value.url ?? project.htmlUrl} target="_blank" rel="noreferrer">{website.android.value.latestTag} <ArrowUpRight size={10} /></a> : "No release found"}</b></div>
                  <div><span>Published</span><b>{website.android.value.publishedAt ? formatDateTime(website.android.value.publishedAt) : "Unavailable"}</b></div>
                </div>
              ) : <p className="app-empty">No Android project was found in this repository.</p>}
            </div>
          </>
        )}
      </Section>

      <Section id="users" eyebrow="FROM THE APPLICATION'S OWN ACCOUNTS" title="Users" actions={<span>{users?.source === "application_metrics_endpoint" ? users.endpoint : "No metrics endpoint"}</span>}>
        {!users ? <p className="app-empty">User metrics were not collected.</p> : (
          <>
            <div className="app-note">
              <Users size={13} />
              <span>These counts come from the application&apos;s declared metrics endpoint, which reads its own authentication database. Sentinel never estimates users from website traffic, and visitors are not presented as users.</span>
            </div>
            <div className="app-metrics" style={{ marginTop: 10 }}>
              <MetricTile label="REGISTERED" metric={users.registeredUsers} />
              <MetricTile label="ACTIVE" metric={users.activeUsers} />
              <MetricTile label="NEW" metric={users.newRegistrations} />
              <MetricTile label="DAILY ACTIVE" metric={users.dau} />
              <MetricTile label="WEEKLY ACTIVE" metric={users.wau} />
              <MetricTile label="MONTHLY ACTIVE" metric={users.mau} />
              <MetricTile label="SESSIONS" metric={users.activeSessions} />
              <MetricTile label="GUESTS" metric={users.guests} />
            </div>
            {users.state !== "available" && (
              <div className="app-note app-note-warn"><AlertTriangle size={13} /><span>{users.detail}{users.requirement ? ` ${users.requirement}` : ""}</span></div>
            )}
            {users.definitions && <p className="app-muted">Definitions from the application: {users.definitions}</p>}
            <div className="app-card">
              <div className="app-card-head"><h3><Activity size={14} /> Growth</h3><span>{users.growth.length} points</span></div>
              {users.growth.length === 0 ? (
                <p className="app-empty">No growth series was returned. Include <code>growth: [{`{ date, registered, active }`}]</code> in the metrics response to plot account creation trends.</p>
              ) : (
                <>
                  <Sparkline points={users.growth.map((point) => point.registered)} label="Registered accounts over time" />
                  <Sparkline points={users.growth.map((point) => point.active)} label="Active accounts over time" color="#63c9ee" />
                </>
              )}
            </div>
          </>
        )}
      </Section>

      <Section id="database" eyebrow="NEON PROJECT AND BRANCHES" title="Database" actions={<span>{database?.project?.name ?? "No Neon project linked"}</span>}>
        {!database ? <p className="app-empty">Database telemetry was not collected.</p> : (
          <>
            <div className="app-kv app-card" style={{ marginTop: 0 }}>
              <div><span>Neon project</span><b>{database.project?.name ?? "Not linked"}</b></div>
              <div><span>Database</span><b>{database.database ?? "Declare a database resource"}</b></div>
              <div><span>Region</span><b>{database.project?.region ?? "Unknown"}</b></div>
              <div><span>Postgres</span><b>{database.project?.pgVersion ? `v${database.project.pgVersion}` : "Unknown"}</b></div>
              <div><span>Branches</span><b>{database.branches.length > 0 ? database.branches.map((branch) => `${branch.name}${branch.isDefault ? " (default)" : ""}`).join(", ") : "None returned"}</b></div>
              <div><span>Compute</span><b>{database.compute.value ? `${database.compute.value.state}${database.compute.value.maxCu ? ` · up to ${database.compute.value.maxCu} CU` : ""}` : database.compute.detail}</b></div>
            </div>
            <div className="app-metrics" style={{ marginTop: 10 }}>
              <article className="app-metric"><span>STORAGE</span><b>{formatBytes(database.storageBytes.value)}</b><small>{database.storageBytes.detail}</small></article>
              <article className="app-metric"><span>FAILED OPS</span><b>{database.errors.value?.length ?? "—"}</b><small>{database.errors.detail}</small></article>
              <article className="app-metric"><span>REPO MIGRATIONS</span><b>{database.migrations.value?.repositoryMigrations.length ?? "—"}</b><small>{database.migrations.detail}</small></article>
              <MetricTile label="BRANCHES" metric={{ state: "available", detail: "Returned by Neon", value: database.branches.length }} />
            </div>
            {database.state !== "available" && <div className="app-note app-note-warn"><AlertTriangle size={13} /><span>{database.detail}{database.requirement ? ` ${database.requirement}` : ""}</span></div>}
            <div className="app-three">
              <div className="app-card">
                <div className="app-card-head"><h3>Database errors</h3><span>{database.errors.value?.length ?? 0}</span></div>
                {database.errors.value && database.errors.value.length > 0 ? (
                  <ul className="app-list">{database.errors.value.slice(0, 8).map((error, index) => <li key={`${error.action}-${index}`}><b>{error.action}</b><small>{error.error ?? "Failed operation"} · {error.at ? timeAgo(error.at) : "time unavailable"}</small></li>)}</ul>
                ) : <p className="app-muted">No failed Neon operation was returned.</p>}
              </div>
              <div className="app-card">
                <div className="app-card-head"><h3>Schema changes</h3><span>{database.schemaChanges.value?.length ?? 0}</span></div>
                {database.schemaChanges.value && database.schemaChanges.value.length > 0 ? (
                  <ul className="app-list">{database.schemaChanges.value.slice(0, 8).map((change, index) => <li key={`${change.action}-${index}`}><b>{change.action}</b><small>{change.status} · {change.at ? timeAgo(change.at) : "time unavailable"}</small></li>)}</ul>
                ) : <p className="app-muted">{database.schemaChanges.detail}</p>}
              </div>
              <div className="app-card">
                <div className="app-card-head"><h3>Migrations in the repository</h3><span>{database.migrations.value?.repositoryMigrations.length ?? 0}</span></div>
                {database.migrations.value && database.migrations.value.repositoryMigrations.length > 0 ? (
                  <ul className="app-list">{database.migrations.value.repositoryMigrations.slice(0, 8).map((migration) => <li key={migration}><code>{migration}</code></li>)}</ul>
                ) : <p className="app-muted">{database.migrations.detail}</p>}
                <p className="app-muted">{database.migrations.value ? "Applied-in-database count requires a read-only query Sentinel does not run." : ""}</p>
              </div>
            </div>
            <div className="app-two">
              <div className="app-card">
                <div className="app-card-head"><h3>Not exposed by the Neon API</h3></div>
                <ul className="app-list">
                  <li><b>Active connections &amp; limits</b><small>{database.connections.detail}</small></li>
                  <li><b>Compute utilisation</b><small>{database.computeUtilization.detail}</small></li>
                  <li><b>Query performance</b><small>{database.queryPerformance.detail}</small></li>
                  <li><b>Slow queries</b><small>{database.slowQueries.detail}</small></li>
                  <li><b>Backups</b><small>{database.backups.detail}</small></li>
                </ul>
              </div>
              <div className="app-card">
                <div className="app-card-head"><h3>Usage history</h3><span>{database.history.length} samples</span></div>
                {database.history.length === 0 ? <p className="app-muted">No stored storage samples yet; each dashboard scan writes one when Neon returns storage size.</p> : (
                  <Sparkline points={database.history.map((point) => point.storageBytes)} label="Storage bytes over time" />
                )}
              </div>
            </div>
          </>
        )}
      </Section>

      <Section id="cloudflare" eyebrow="TRAFFIC, DNS, TLS AND INFRASTRUCTURE" title="Cloudflare" actions={<span>{cloudflare?.zone?.name ?? "No zone matched"}</span>}>
        {!cloudflare ? <p className="app-empty">Cloudflare telemetry was not collected.</p> : (
          <>
            <div className="app-metrics">
              <article className="app-metric"><span>ZONE STATUS</span><b>{cloudflare.zone?.status ?? "Unknown"}</b><small>{cloudflare.zone?.paused ? "Zone paused" : cloudflare.zone ? "Active configuration" : cloudflare.detail}</small></article>
              <article className="app-metric"><span>REQUESTS 7D</span><b>{traffic?.requests != null ? traffic.requests.toLocaleString("en-US") : "Unavailable"}</b><small>{cloudflare.traffic.detail}</small></article>
              <article className="app-metric"><span>UNIQUE VISITORS</span><b>{traffic?.visitors != null ? traffic.visitors.toLocaleString("en-US") : "Unavailable"}</b><small>Sum of daily uniques, not users</small></article>
              <article className="app-metric"><span>BANDWIDTH</span><b>{formatBytes(traffic?.bandwidthBytes ?? null)}</b><small>7-day total</small></article>
              <article className="app-metric"><span>CACHE HIT RATIO</span><b>{traffic?.cacheHitRatio != null ? `${(traffic.cacheHitRatio * 100).toFixed(1)}%` : "Unavailable"}</b><small>Cached / total requests</small></article>
              <article className="app-metric"><span>SECURITY EVENTS</span><b>{cloudflare.security.events.value?.toLocaleString("en-US") ?? "Unavailable"}</b><small>{cloudflare.security.events.detail}</small></article>
              <article className="app-metric"><span>BLOCKED</span><b>{cloudflare.security.blocked.value?.toLocaleString("en-US") ?? "Unavailable"}</b><small>Block and challenge actions</small></article>
              <article className="app-metric"><span>RATE LIMITED</span><b>{cloudflare.security.rateLimited.value?.toLocaleString("en-US") ?? "Unavailable"}</b><small>{cloudflare.security.rateLimited.detail}</small></article>
            </div>
            {cloudflare.state !== "available" && <div className="app-note app-note-warn"><AlertTriangle size={13} /><span>{cloudflare.detail}{cloudflare.requirement ? ` ${cloudflare.requirement}` : ""}</span></div>}
            <div className="app-two">
              <div className="app-card">
                <div className="app-card-head"><h3><Activity size={14} /> Traffic trend</h3><span>{traffic?.series.length ?? 0} days</span></div>
                {traffic && traffic.series.length > 0 ? (
                  <>
                    <Sparkline points={traffic.series.map((point) => point.requests)} label="Daily requests, last 7 days" color="#63c9ee" />
                    <Sparkline points={traffic.series.map((point) => point.errors)} label="Daily Worker errors, last 7 days" color="#e9b86a" />
                  </>
                ) : <p className="app-empty">{cloudflare.traffic.detail}</p>}
              </div>
              <div className="app-card">
                <div className="app-card-head"><h3><ShieldCheck size={14} /> Security</h3><span>Cloudflare events</span></div>
                <div className="app-kv">
                  <div><span>Events</span><b>{cloudflare.security.events.value ?? "Unavailable"}</b></div>
                  <div><span>Blocked</span><b>{cloudflare.security.blocked.value ?? "Unavailable"}</b></div>
                  <div><span>Rate limited</span><b>{cloudflare.security.rateLimited.value ?? "Unavailable"}</b></div>
                  <div><span>WAF activity</span><b>{cloudflare.security.waf.value ?? cloudflare.security.waf.detail}</b></div>
                </div>
                {cloudflare.security.waf.requirement && <CapabilityLine capability={cloudflare.security.waf} />}
              </div>
            </div>

            <div className="app-three">
              <div className="app-card">
                <div className="app-card-head"><h3>Deployments</h3><span>{cloudflare.deployments.history.length} records</span></div>
                <ul className="app-list">
                  <li><b>Production</b><small>{productionDeployment ? `${productionDeployment.status} · ${productionDeployment.at ? timeAgo(productionDeployment.at) : "time unavailable"}` : "No production deployment record"}</small></li>
                  {cloudflare.deployments.previews.slice(0, 4).map((deployment) => <li key={deployment.id}><b>Preview {shortSha(deployment.id)}</b><small>{deployment.status} · {deployment.at ? timeAgo(deployment.at) : "time unavailable"}</small></li>)}
                </ul>
              </div>
              <div className="app-card">
                <div className="app-card-head"><h3>Resources</h3><span>{cloudflare.resources.length}</span></div>
                {cloudflare.resources.length === 0 ? <p className="app-muted">No confirmed Worker, Pages, R2 or Durable Object resource is linked to this application.</p> : (
                  <ul className="app-resources">{cloudflare.resources.slice(0, 12).map((resource) => <li key={`${resource.type}-${resource.name}`}><b>{resource.name}</b><small>{resource.state}</small><code>{resource.type}</code></li>)}</ul>
                )}
              </div>
              <div className="app-card">
                <div className="app-card-head"><h3>Storage and messaging</h3><span>Inventory</span></div>
                <div className="app-kv">
                  <div><span>R2 buckets</span><b>{cloudflare.r2.value?.buckets ?? "Unavailable"}</b></div>
                  <div><span>R2 storage</span><b>{formatBytes(cloudflare.r2.value?.storageBytes ?? null)}</b></div>
                  <div><span>Durable Objects</span><b>{cloudflare.durableObjects.value?.namespaces ?? "Unavailable"}</b></div>
                  <div><span>Queues</span><b>{cloudflare.queues.value ? cloudflare.queues.value.names.join(", ") || "0" : "Unavailable"}</b></div>
                </div>
              </div>
            </div>

            <div className="app-card">
              <div className="app-card-head"><h3>DNS records</h3><span>{cloudflare.dns.value?.length ?? 0} returned</span></div>
              {cloudflare.dns.value && cloudflare.dns.value.length > 0 ? (
                <table className="app-dns">
                  <thead><tr><th>Type</th><th>Name</th><th>Content</th><th>Proxied</th></tr></thead>
                  <tbody>{cloudflare.dns.value.slice(0, 25).map((record) => <tr key={`${record.type}-${record.name}-${record.content}`}><td>{record.type}</td><td>{record.name}</td><td>{record.content}</td><td>{record.proxied ? "Yes" : "No"}</td></tr>)}</tbody>
                </table>
              ) : <p className="app-empty">{cloudflare.dns.detail}</p>}
              {cloudflare.warnings.length > 0 && <ul className="app-list">{cloudflare.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
            </div>
          </>
        )}
      </Section>

      <Section id="github" eyebrow="REPOSITORY, BUILDS AND RELEASES" title="GitHub" actions={<a href={project.htmlUrl} target="_blank" rel="noreferrer">{project.fullName} <ArrowUpRight size={11} /></a>}>
        <div className="app-metrics">
          <article className="app-metric"><span>DEFAULT BRANCH</span><b>{project.defaultBranch}</b><small><GitBranch size={10} /> {project.language ?? "No language"}</small></article>
          <article className="app-metric"><span>CURRENT COMMIT</span><b>{project.latest.commit ? shortSha(project.latest.commit.sha) : "—"}</b><small>{project.latest.commit ? timeAgo(project.latest.commit.at) : "No commit returned"}</small></article>
          <article className="app-metric"><span>PULL REQUESTS</span><b>{project.pulls.length} open</b><small>{project.planSummary.mergedPullRequests} merged in the recent closed set · {project.planSummary.planPullRequests} from Sentinel</small></article>
          <article className="app-metric"><span>OPEN ISSUES</span><b>{project.openIssues}</b><small>{project.bugs.length} labelled bug</small></article>
          <article className="app-metric"><span>BUILD STATUS</span><b>{project.latest.workflow?.conclusion ?? project.latest.workflow?.status ?? "—"}</b><small>{project.latest.workflow?.name ?? "No workflow run"}</small></article>
          <article className="app-metric"><span>RELEASES</span><b>{project.latest.release?.tag ?? "None"}</b><small>{project.latest.release ? timeAgo(project.latest.release.at) : "No release returned"}</small></article>
          <article className="app-metric"><span>DEPENDENCIES</span><b>{project.dependencies.checked ? project.dependencies.total : "—"}</b><small>{project.dependencies.vulnerable.length} advisories · {project.dependencies.outdated.length} outdated</small></article>
          <article className="app-metric"><span>TEST FILES</span><b>{project.checks.testFiles}</b><small>{project.checks.workflows} workflow files · {project.checks.lockfile ? "lockfile" : "no lockfile"}</small></article>
        </div>
        <div className="app-three">
          <div className="app-card">
            <div className="app-card-head"><h3><GitCommitHorizontal size={14} /> Recent commits</h3><a href={`${project.htmlUrl}/commits/${project.defaultBranch}`} target="_blank" rel="noreferrer">All <ArrowUpRight size={10} /></a></div>
            {project.activity.filter((event) => event.kind === "commit").length === 0 ? <p className="app-muted">No commits returned.</p> : (
              <ul className="app-list">{project.activity.filter((event) => event.kind === "commit").slice(0, 8).map((event) => <li key={event.url}><a href={event.url} target="_blank" rel="noreferrer">{event.title}</a><small>{event.meta} · {timeAgo(event.at)}</small></li>)}</ul>
            )}
          </div>
          <div className="app-card">
            <div className="app-card-head"><h3><GitPullRequest size={14} /> Pull requests</h3><span>{project.pulls.length}</span></div>
            {project.pulls.length === 0 ? <p className="app-muted">No open pull requests.</p> : (
              <ul className="app-list">{project.pulls.slice(0, 8).map((pull) => <li key={pull.number}><a href={pull.url} target="_blank" rel="noreferrer">#{pull.number} {pull.title}</a><small>{pull.planRun ? "Sentinel plan" : pull.author} · {pull.branch} → {pull.base}</small></li>)}</ul>
            )}
          </div>
          <div className="app-card">
            <div className="app-card-head"><h3><Workflow size={14} /> Workflow runs</h3><span>{project.checks.workflows} files</span></div>
            {project.activity.filter((event) => event.kind === "workflow").length === 0 ? <p className="app-muted">No workflow runs visible.</p> : (
              <ul className="app-list">{project.activity.filter((event) => event.kind === "workflow").slice(0, 8).map((event) => <li key={event.url}><a href={event.url} target="_blank" rel="noreferrer">{event.title}</a><small>{event.meta} · {timeAgo(event.at)}</small></li>)}</ul>
            )}
          </div>
        </div>
      </Section>

      <Section id="api" eyebrow="API HEALTH AND SOURCE COVERAGE" title="API and integrations" actions={<Link href="/infrastructure/mapping">Mapping screen</Link>}>
        <div className="app-metrics">
          <article className="app-metric"><span>HEALTH ENDPOINT</span><b>{api?.httpStatus ?? "—"}</b><small>{api?.healthEndpoint ?? "Not declared"}</small></article>
          <article className="app-metric"><span>API RESPONSE</span><b>{api?.responseMs != null ? `${api.responseMs} ms` : "—"}</b><small>{api?.checkedAt ? timeAgo(api.checkedAt) : "Not checked"}</small></article>
          <article className="app-metric"><span>STATE</span><b>{api?.state ?? "unknown"}</b><small>{api?.detail}</small></article>
          <article className="app-metric"><span>GITHUB API</span><b>{project.monitoring.limitations.filter((entry) => /Actions|Dependabot|issues/i.test(entry.source)).length === 0 ? "All sources read" : "Partial"}</b><small>{project.monitoring.limitations.length} limitations this scan</small></article>
        </div>
        {api?.requirement && <CapabilityLine capability={{ state: api.state, detail: api.detail, requirement: api.requirement }} />}
        <div className="app-card">
          <div className="app-card-head"><h3><Boxes size={14} /> Source coverage</h3><span>What was collected, and what is missing</span></div>
          {application ? <CoverageTable coverage={application.coverage} /> : <p className="app-muted">Coverage is unavailable because application intelligence was not collected.</p>}
        </div>
        <div className="app-card">
          <div className="app-card-head"><h3><Cloud size={14} /> Infrastructure links</h3><Link href="/infrastructure">Open infrastructure</Link></div>
          <InfrastructurePanel infrastructure={project.infrastructure} compact />
        </div>
      </Section>

      <Section id="security" eyebrow="SECURITY AND DEPENDENCIES" title="Security" actions={<span>{securityFindings.length} security-related findings</span>}>
        {securityFindings.length === 0 ? <p className="app-empty">No security or dependency findings were raised in this scan.</p> : (
          <ul className="pf-findings">{securityFindings.map((finding) => <FindingRow key={finding.fingerprint} finding={finding} />)}</ul>
        )}
        <div className="app-card">
          <div className="app-card-head"><h3><ShieldCheck size={14} /> Dependency health</h3><span>{project.dependencies.unavailableReason ?? "Dependabot"}</span></div>
          {!project.dependencies.checked ? <p className="app-empty">{project.dependencies.unavailableReason ?? "Dependency data is unavailable."}</p> : (
            <>
              <div className="pf-health-line">
                <span className="pf-tag">{project.dependencies.total} direct dependencies</span>
                <span className={`pf-tag ${project.dependencies.vulnerable.length ? "bad" : "ok"}`}>{project.dependencies.vulnerable.length} advisories</span>
                <span className={`pf-tag ${project.dependencies.outdated.some((entry) => entry.major) ? "warn" : "ok"}`}>{project.dependencies.outdated.length} outdated</span>
                <span className="pf-tag">{project.checks.lockfile ? "Lockfile present" : "No lockfile"}</span>
              </div>
              {project.dependencies.vulnerable.length > 0 && <ul className="app-list">{project.dependencies.vulnerable.map((entry) => <li key={entry.url}><a href={entry.url} target="_blank" rel="noreferrer">{entry.severity}: {entry.name}</a><small>{entry.summary}</small></li>)}</ul>}
            </>
          )}
        </div>
      </Section>

      <Section id="errors" eyebrow="OBSERVED FAILURES AND RISKS" title="Errors and alerts" actions={<span>{critical.length} critical · {high.length} high · {other.length} medium/low</span>}>
        {project.findings.length === 0 ? (
          <p className="app-empty">No failing checks, missing documents or dependency advisories were detected in this scan. Sentinel only reports what it can observe.</p>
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
          <div className="app-card">
            <div className="app-card-head"><h3>Open bug issues</h3><span>{project.bugs.length}</span></div>
            <ul className="app-list">{project.bugs.map((issue) => <li key={issue.number}><a href={issue.url} target="_blank" rel="noreferrer">#{issue.number} {issue.title}</a><small>{issue.labels.join(", ") || "bug"} · {timeAgo(issue.at)}</small></li>)}</ul>
          </div>
        )}
        <p className="app-muted">Incidents are recorded when a subsystem enters or leaves degraded/down; they require DATABASE_URL. Previous incidents are not shown when no history is stored.</p>
      </Section>

      <Section id="progress" eyebrow="PLAN, ROADMAP AND EVIDENCE" title="Development progress" actions={<span>{project.planSummary.tasksDone}/{project.planSummary.tasksTotal} checked · {project.planSummary.tasksImplemented} implemented</span>}>
        <div className="pf-panel">
          <div className="pf-progress-grid">{project.progress.map((bar) => <ProgressView key={bar.key} label={bar.label} percent={bar.percent} done={bar.done} total={bar.total} basis={bar.basis} />)}</div>
          <div className="pf-source-grid">{project.readiness.map((metric) => <MetricView key={metric.label} metric={metric} />)}</div>
        </div>
        <div className="app-three">
          <div className="app-card">
            <div className="app-card-head"><h3><CheckCircle2 size={14} /> Completed with evidence</h3><span>{project.attention.completed.length}</span></div>
            {project.attention.completed.length === 0 ? <p className="app-muted">No plan item has both a checked box and matching implementation evidence.</p> : (
              <ul className="app-list">{project.attention.completed.map((task) => <li key={`${task.document}-${task.line}`}><b>{task.title}</b><small>{task.section} · {task.evidence || "repository evidence"}</small></li>)}</ul>
            )}
          </div>
          <div className="app-card">
            <div className="app-card-head"><h3><Workflow size={14} /> In progress</h3><span>{project.attention.current.length}</span></div>
            {project.attention.current.length === 0 ? <p className="app-muted">No in-progress work was found in the plan or code evidence.</p> : (
              <ul className="app-list">{project.attention.current.map((task) => <li key={`${task.document}-${task.line}-current`}><b>{task.title}</b><small>{task.section}{task.evidence ? ` · ${task.evidence}` : ""}</small></li>)}</ul>
            )}
          </div>
          <div className="app-card">
            <div className="app-card-head"><h3><Clock3 size={14} /> Upcoming</h3><span>{openTasks.length}</span></div>
            {openTasks.length === 0 ? <p className="app-muted">No unchecked plan items.</p> : (
              <ul className="app-list">{openTasks.slice(0, 10).map((task) => <li key={`${task.document}-${task.line}-open`}><b>{task.title}</b><small>{task.section} · {task.document} line {task.line}</small></li>)}</ul>
            )}
          </div>
        </div>
        <div className="app-card">
          <div className="app-card-head"><h3><FileText size={14} /> Project documentation</h3><span>{project.documents.length} files · {project.planSummary.documentsRead} read</span></div>
          {project.documents.length === 0 ? <p className="app-muted">No README, plan, roadmap or specification files were found.</p> : (
            <div className="pf-docs">
              {[...docsPlan, ...otherDocs].map((document) => (
                <div className="pf-doc" key={document.path}>
                  <div><b>{document.path}</b><small>{KIND_LABEL[document.kind] ?? "Document"} · {document.reading === "read" ? "read by Sentinel" : document.reading === "unreadable" ? "unreadable" : "metadata only"}</small></div>
                  <div className="pf-doc-meta"><span>{document.doneTasks}/{document.totalTasks} tasks</span>{document.htmlUrl && <a href={document.htmlUrl} target="_blank" rel="noreferrer">Open <ArrowUpRight size={11} /></a>}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Section>

      <Section id="activity" eyebrow="HISTORY FROM NEON AND GITHUB" title="Activity history" actions={<span>{history.length} recorded events</span>}>
        <div className="app-two">
          <div className="app-card">
            <div className="app-card-head"><h3><Activity size={14} /> Recorded history</h3><span>Neon</span></div>
            {history.length === 0 ? <p className="app-muted">No saved history yet. Sentinel records commits, workflow results, deployments and plan changes on every scan once Neon is configured and migrated.</p> : (
              <ul className="app-list">{history.map((event) => <li key={`${event.kind}-${event.occurredAt}-${event.title}`}><a href={event.url || project.htmlUrl} target="_blank" rel="noreferrer">{event.title}</a><small>{event.kind.replace("_", " ")}{event.meta ? ` · ${event.meta}` : ""} · {timeAgo(event.occurredAt)}</small></li>)}</ul>
            )}
          </div>
          <div className="app-card">
            <div className="app-card-head"><h3><GitCommitHorizontal size={14} /> Latest live events</h3><span>GitHub</span></div>
            <ul className="app-list">{project.activity.map((event) => <li key={`${event.kind}-${event.url}`}><a href={event.url} target="_blank" rel="noreferrer">{event.title}</a><small>{event.kind.replace("_", " ")} · {event.meta} · {timeAgo(event.at)}</small></li>)}</ul>
          </div>
        </div>
      </Section>

      <Section id="settings" eyebrow="MONITORING AND CONNECTIONS" title="Settings and monitoring" actions={<Link href="/infrastructure">Infrastructure</Link>}>
        <div className="app-card">
          <div className="app-kv">
            <div><span>Scan mode</span><b>{project.monitoring.deep ? "Deep scan" : "Standard scan"}</b></div>
            <div><span>Snapshot</span><b>{persistence}</b></div>
            <div><span>Collected at</span><b>{formatDateTime(application?.capturedAt)}</b></div>
            <div><span>Website checked</span><b>{website?.checkedAt ? formatDateTime(website.checkedAt) : "Never"}</b></div>
            <div><span>Monitoring cadence</span><b>Scheduled workflow every 15 minutes; dashboard scans on open</b></div>
            <div><span>Configuration source</span><b>{application?.config.notes.join(" ") ?? "Not read"}</b></div>
          </div>
        </div>
        <div className="app-card">
          <div className="app-card-head"><h3><ShieldCheck size={14} /> Monitoring limitations</h3><span>{project.monitoring.limitations.length}</span></div>
          {project.monitoring.limitations.length === 0 ? <p className="app-muted">Every GitHub monitoring source responded for this scan.</p> : (
            <ul className="app-list">{project.monitoring.limitations.map((limitation) => <li key={`${limitation.source}-${limitation.message}`}><b>{limitation.source}</b><small>{limitation.message}</small></li>)}</ul>
          )}
        </div>
        <div className="app-note">
          <Server size={13} />
          <span>Sentinel stores aggregate counts and check results only. Credentials are read from Worker secrets, are never written to the database or returned by an API, and no per-user row is stored.</span>
        </div>
      </Section>

      <div className="pf-detail-actions">
        <Link href="/platforms" className="pf-primary"><Boxes size={14} /> Back to MyPlatforms</Link>
        <Link href="/plan" className="pf-ghost"><Command size={14} /> Open Planner</Link>
        <Link href="/infrastructure/mapping" className="pf-ghost"><Database size={14} /> Map resources</Link>
      </div>
      <footer className="pf-footer">SENTINEL · {project.fullName} · COMPLETE APPLICATION INTELLIGENCE</footer>
    </main>
  );
}
