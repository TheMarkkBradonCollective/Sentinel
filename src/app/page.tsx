"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity, AlertTriangle, ArrowUpRight, Bell, Boxes, ChevronRight, Command, Database,
  Github, Layers, LockKeyhole, Menu, RefreshCw, Search, Settings, Shield, ShieldCheck, X,
} from "lucide-react";
import SoftwareShelf from "@/components/SoftwareShelf";
import { HealthBadge, SeverityBadge, timeAgo } from "@/components/platforms-ui";
import { attentionFindings, clampIndex, plannedPercent, recentActivity, spreadUpcoming } from "@/lib/platforms/shelf";
import type { ProviderId } from "@/lib/integrations/types";
import type { PlatformPayload, ProjectHealth, ProjectIntelligence } from "@/lib/platforms/types";

type ShelfPayload = PlatformPayload & {
  error?: string;
  infrastructure?: { connections?: Array<{ provider: ProviderId; state: string; verified: boolean }>; unmatched?: unknown[] };
};

const HEALTH_ORDER: Record<ProjectHealth, number> = {
  failing: 0,
  needs_attention: 1,
  waiting_on_action: 2,
  in_development: 3,
  unknown: 4,
  healthy: 5,
};

const NAV = [
  { label: "MyPlatforms", icon: Layers, href: "/" },
  { label: "All projects", icon: Boxes, href: "/platforms" },
  { label: "Infrastructure", icon: Database, href: "/infrastructure" },
  { label: "Planner", icon: Command, href: "/plan" },
  { label: "Activity", icon: Activity, href: "#activity" },
  { label: "Findings", icon: ShieldCheck, href: "#attention" },
];

function initials(value: string): string {
  return value.split(/[\s-]/).map((part) => part[0]).filter(Boolean).join("").slice(0, 2).toUpperCase() || "S";
}

export default function Home() {
  const router = useRouter();
  const [payload, setPayload] = useState<ShelfPayload | null>(null);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [shelfFramed, setShelfFramed] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const mounted = useRef(true);

  async function load(fresh = false) {
    setRefreshing(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 90_000);
    try {
      const response = await fetch(`/api/platforms${fresh ? "?fresh=1" : ""}`, { cache: "no-store", signal: controller.signal });
      if (response.status === 401) {
        if (mounted.current) {
          setConnected(false);
          setPayload(null);
        }
        return;
      }
      const result = (await response.json()) as ShelfPayload;
      if (!response.ok) throw new Error(result.error || "Could not read your projects.");
      if (!mounted.current) return;
      setPayload(result);
      setConnected(true);
      setError("");
    } catch (caught) {
      if (!mounted.current) return;
      if (caught instanceof DOMException && caught.name === "AbortError") {
        setError("Reading your projects took too long. Try scanning again, or open All projects for the full view.");
      } else {
        setError(caught instanceof Error ? caught.message : "Something went wrong.");
      }
    } finally {
      window.clearTimeout(timer);
      if (mounted.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }

  useEffect(() => {
    mounted.current = true;
    const code = new URLSearchParams(window.location.search).get("error");
    if (code === "github_not_configured") {
      setError("GitHub sign-in is not configured on this deployment. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET as Worker secrets, then redeploy.");
    } else if (code) {
      setError(`GitHub connection failed (${code}).`);
    }
    void load();
    return () => { mounted.current = false; };
    // The scan is intentionally kicked off once when the shelf opens.
  }, []);

  const projects = useMemo(
    () =>
      [...(payload?.projects ?? [])].sort(
        (a, b) => HEALTH_ORDER[a.health] - HEALTH_ORDER[b.health] || (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""),
      ),
    [payload],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return projects;
    return projects.filter((project) =>
      `${project.name} ${project.fullName} ${project.description ?? ""} ${project.language ?? ""}`.toLowerCase().includes(needle),
    );
  }, [projects, query]);

  useEffect(() => { setSelected(0); }, [query]);
  // Open on the middle of the shelf so boxes stand on both sides of the selected one.
  useEffect(() => {
    if (shelfFramed || filtered.length === 0) return;
    setSelected(Math.floor((filtered.length - 1) / 2));
    setShelfFramed(true);
  }, [filtered.length, shelfFramed]);
  useEffect(() => {
    setSelected((current) => Math.min(current, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  const summary = payload?.summary;
  const selectedProject = filtered[clampIndex(selected, filtered.length)] as ProjectIntelligence | undefined;
  const attention = useMemo(() => attentionFindings(projects, 5), [projects]);
  const upcoming = useMemo(() => spreadUpcoming(projects, 5), [projects]);
  const activity = useMemo(() => recentActivity(projects, 6), [projects]);
  const planned = selectedProject ? plannedPercent(selectedProject) : 0;

  function openProject(project: ProjectIntelligence) {
    router.push(`/projects/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.name)}`);
  }

  return (
    <main className="shell">
      <aside className={`sidebar ${mobileNav ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark"><Shield size={21} strokeWidth={2.4} /></div>
          <div><strong>sentinel<span>.</span></strong><small>DEVELOPMENT COMMAND</small></div>
          <button className="icon-btn mobile-close" onClick={() => setMobileNav(false)} aria-label="Close navigation"><X size={18} /></button>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <div className="workspace">
          <div className="org-avatar">M</div>
          <div><b>TheMarkkBradonCollective</b><small>{connected ? "GitHub connected" : "Not connected"}</small></div>
          <ChevronRight size={15} />
        </div>
        <div className="nav-label">COMMAND CENTER</div>
        <nav>
          {NAV.map(({ label, icon: Icon, href }) => (
            <a
              key={label}
              href={href}
              onClick={() => setMobileNav(false)}
              className={`nav-item ${label === "MyPlatforms" ? "active" : ""}`}
            >
              <Icon size={17} /><span>{label}</span>
              {label === "Findings" && attention.length > 0 && <i className="nav-dot" />}
            </a>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="security-note"><LockKeyhole size={16} /><div><b>Controlled changes</b><small>Plan commits require your Run action.</small></div></div>
          <div className="profile">
            <div className="avatar">{connected ? initials(projects[0]?.owner ?? "Sentinel") : "S"}</div>
            <div><b>{connected ? "GitHub connected" : "Sentinel workspace"}</b><small>{connected ? "Read-only repository access" : "Connect GitHub to begin"}</small></div>
          </div>
        </div>
      </aside>
      {mobileNav && <button className="scrim" onClick={() => setMobileNav(false)} aria-label="Close menu" />}

      <section className="main-area">
        <header className="topbar">
          <button className="icon-btn menu-trigger" onClick={() => setMobileNav(true)} aria-label="Open navigation"><Menu size={20} /></button>
          <div className="crumb">Workspace <span>/</span> <b>MyPlatforms</b></div>
          <label className="search-box shelf-search">
            <Search size={15} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your shelf…" aria-label="Search projects" disabled={!connected} />
          </label>
          <div className="top-actions">
            <div className="status-pill"><i /> SYSTEM {connected ? "CONNECTED" : "STANDBY"}</div>
            <a className="icon-btn shelf-bell" href="#attention" aria-label={attention.length ? `${attention.length} projects need attention` : "Notifications"}>
              <Bell size={18} />{attention.length > 0 && <i />}
            </a>
            <a className="icon-btn" href="/platforms" aria-label="Monitoring settings" title="Monitoring settings"><Settings size={17} /></a>
            {connected ? (
              <form action="/api/auth/logout" method="post"><button className="connect-btn muted" type="submit">Disconnect</button></form>
            ) : (
              <a className="connect-btn" href="/api/auth/login"><Github size={16} /> Connect GitHub</a>
            )}
          </div>
        </header>

        <div className="content shelf-content">
          <div className="shelf-hero">
            <div>
              <div className="eyebrow"><span className="pulse" /> {connected ? "WELCOME BACK · YOUR SOFTWARE COLLECTION" : "YOUR SOFTWARE COLLECTION"}</div>
              <h1>MyPlatforms</h1>
              <p>
                {connected && summary
                  ? `${summary.totalProjects} projects on the shelf · ${summary.planDocumentsRead} plan documents read · scanned ${payload?.capturedAt ? timeAgo(payload.capturedAt) : "just now"}`
                  : "Every project is a box on the shelf. Slide through your collection, pick one up, and open its real dashboard."}
              </p>
            </div>
            <div className="shelf-hero-actions">
              <label className="search-box shelf-search-mobile">
                <Search size={15} />
                <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your shelf…" aria-label="Search projects" disabled={!connected} />
              </label>
              {connected && (
                <button className="refresh-btn" onClick={() => void load(true)} disabled={refreshing}>
                  <RefreshCw size={15} className={refreshing ? "spin" : ""} /> {refreshing ? "Scanning…" : "Scan projects"}
                </button>
              )}
            </div>
          </div>

          {error && <div className="error-banner" style={{ marginTop: 16 }}><AlertTriangle size={17} />{error}</div>}

          {!connected && !loading ? (
            <section className="connect-hero">
              <div className="hero-glow" />
              <div className="hero-icon"><Github size={28} /></div>
              <div className="eyebrow">FIRST CONNECTION</div>
              <h2>Put your projects<br /><span>on the shelf.</span></h2>
              <p>Connect GitHub and Sentinel places every repository on your shelf as a real software box, with its plans, builds, findings and upcoming work behind the cover.</p>
              <a href="/api/auth/login" className="primary-btn"><Github size={17} /> Connect GitHub account <ArrowUpRight size={16} /></a>
              <div className="trust-line"><LockKeyhole size={13} /> Encrypted session · Read-only monitoring · No code changes</div>
            </section>
          ) : loading ? (
            <div className="shelf-loading" aria-busy="true" aria-live="polite">
              <div className="shelf-skeletons" aria-hidden="true"><span className="shelf-skeleton" /><span className="shelf-skeleton" /><span className="shelf-skeleton" /></div>
              <p><RefreshCw size={14} className="spin" /> Reading plans, builds and deployments…</p>
            </div>
          ) : projects.length === 0 ? (
            <section className="shelf-empty">
              <Boxes size={26} />
              <h2>No projects on the shelf yet</h2>
              <p>This GitHub account has no repositories visible to Sentinel. Create or grant access to a repository and scan again.</p>
              <a className="pf-primary" href="/platforms">Open MyPlatforms</a>
            </section>
          ) : filtered.length === 0 ? (
            <section className="shelf-empty">
              <Search size={24} />
              <h2>No boxes match “{query}”</h2>
              <p>Try a project name, owner, language or a word from its description.</p>
              <button className="pf-ghost" onClick={() => setQuery("")}>Clear search</button>
            </section>
          ) : (
            <>
              <div className="shelf-caption">
                <span>THE SHELF</span>
                <span>{query ? `${filtered.length} OF ${projects.length} PROJECTS` : "DRAG · SWIPE · SCROLL · ← →"}</span>
              </div>

              <SoftwareShelf projects={filtered} index={selected} onSelect={setSelected} onOpen={openProject} />

              {selectedProject && (
                <section className="shelf-selected" aria-label={`Selected project: ${selectedProject.name}`}>
                  <div>
                    <div className="shelf-sel-badges">
                      <HealthBadge health={selectedProject.health} />
                      <span className="pf-visibility">{selectedProject.private ? "PRIVATE" : "PUBLIC"}</span>
                      {selectedProject.archived && <span className="pf-visibility private">ARCHIVED</span>}
                    </div>
                    <h2>{selectedProject.name}</h2>
                    <p>{selectedProject.description || `${selectedProject.owner} · no description in GitHub.`}</p>
                    <div className="shelf-sel-meta">
                      <span><b>{selectedProject.planSummary.tasksDone}/{selectedProject.planSummary.tasksTotal}</b> plan tasks checked</span>
                      <span><b>{selectedProject.findings.length}</b> findings</span>
                      <span><b>{selectedProject.planSummary.openPullRequests}</b> open PRs</span>
                      <span>Last push <b>{timeAgo(selectedProject.pushedAt)}</b></span>
                    </div>
                  </div>
                  <div className="shelf-sel-progress">
                    <span>PLAN COMPLETION</span>
                    <b>{planned}%</b>
                    <div className="pf-track" role="progressbar" aria-valuenow={planned} aria-valuemin={0} aria-valuemax={100} aria-label={`${selectedProject.name} planned progress`}>
                      <i style={{ width: `${Math.min(100, Math.max(0, planned))}%` }} />
                    </div>
                    <small>{selectedProject.healthReasons[0] ?? "Health derived from live checks."}</small>
                  </div>
                  <div className="shelf-sel-actions">
                    <button className="primary-btn" type="button" onClick={() => openProject(selectedProject)}>Open dashboard <ArrowUpRight size={15} /></button>
                    <a className="pf-ghost" href={selectedProject.htmlUrl} target="_blank" rel="noreferrer"><Github size={14} /> Repository</a>
                  </div>
                </section>
              )}

              {summary && (
                <section className="pf-stats" style={{ marginTop: 16 }}>
                  <article><span>PROJECTS</span><b>{summary.totalProjects}</b><small>{summary.recentlyChanged} changed this week</small></article>
                  <article><span>HEALTHY</span><b className="ok">{summary.healthy}</b><small>{summary.inDevelopment} in development</small></article>
                  <article><span>NEEDS ATTENTION</span><b className="warn">{summary.needsAttention + summary.waitingOnAction}</b><small>{summary.waitingOnAction} waiting on you</small></article>
                  <article><span>FAILING</span><b className="bad">{summary.failing}</b><small>{summary.unknown} unknown</small></article>
                  <article><span>PLAN TASKS</span><b>{summary.completedTasks}/{summary.totalTasks}</b><small>{summary.implementedTasks} with evidence</small></article>
                  <article><span>OPEN FINDINGS</span><b className={summary.criticalFindings ? "bad" : summary.highFindings ? "warn" : "ok"}>{summary.openFindings}</b><small>{summary.criticalFindings} critical · {summary.highFindings} high</small></article>
                </section>
              )}

              <div className="shelf-lower">
                <section className="pf-panel" id="attention">
                  <div className="pf-panel-head"><h2><AlertTriangle size={17} /> Needs attention</h2><span>{summary ? summary.criticalFindings + summary.highFindings : 0} critical or high</span></div>
                  {attention.length === 0 ? (
                    <p className="pf-muted">No critical or high findings across your projects right now.</p>
                  ) : (
                    <ul className="pf-compact">
                      {attention.map(({ project, finding }) => (
                        <li key={`${project.fullName}-${finding.fingerprint}`}>
                          <SeverityBadge severity={finding.severity} />
                          <div><b>{finding.title}</b><small>{project.name} · {finding.category}</small></div>
                          <button type="button" onClick={() => openProject(project)}>Review</button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="pf-panel">
                  <div className="pf-panel-head"><h2><Activity size={17} /> Upcoming work</h2><span>From each plan</span></div>
                  {upcoming.length === 0 ? (
                    <p className="pf-muted">No unchecked plan items were found in your repositories.</p>
                  ) : (
                    <ul className="pf-compact">
                      {upcoming.map(({ project, task }) => (
                        <li key={`${project.fullName}-${task.document}-${task.line}`}>
                          <span className="pf-dot" />
                          <div><b>{task.title}</b><small>{project.name} · {task.section}</small></div>
                          <button type="button" onClick={() => openProject(project)}>Open</button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="pf-panel" id="activity">
                  <div className="pf-panel-head"><h2><ShieldCheck size={17} /> Recent activity</h2><span>Commits, builds, releases</span></div>
                  {activity.length === 0 ? (
                    <p className="pf-muted">No recent activity is visible for these repositories.</p>
                  ) : (
                    <ul className="pf-compact">
                      {activity.map(({ project, event }) => (
                        <li key={`${project.fullName}-${event.url}-${event.at}`}>
                          <span className="pf-dot" />
                          <div><b>{event.title}</b><small>{project.name} · {event.kind} · {timeAgo(event.at)}</small></div>
                          <a href={event.url} target="_blank" rel="noreferrer">Open</a>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>

              <section className="pf-panel" id="repositories">
                <div className="pf-panel-head"><h2><Boxes size={17} /> All repositories</h2><span>{filtered.length} of {projects.length}{query ? ` · “${query}”` : ""}</span></div>
                <div className="shelf-repos">
                  {filtered.map((project) => (
                    <a className="shelf-repo" key={project.fullName} href={`/projects/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.name)}`}>
                      <span className="shelf-repo-name">
                        <span className="shelf-repo-icon"><Boxes size={14} /></span>
                        <span><b>{project.name}</b><small>{project.owner} · {project.private ? "Private" : "Public"}</small></span>
                      </span>
                      <span className="shelf-repo-lang"><i style={{ background: `hsl(${project.name.length * 37 % 360} 60% 60%)` }} />{project.language ?? "No language"}</span>
                      <HealthBadge health={project.health} />
                      <span className="shelf-repo-pct">{project.planSummary.tasksTotal ? `${plannedPercent(project)}%` : "—"}</span>
                      <ChevronRight size={15} />
                    </a>
                  ))}
                </div>
              </section>

              <div className="shelf-monitor">
                <Database size={13} />
                <b>{payload?.persistence?.ok ? "Snapshot saved to Neon" : payload?.persistence?.reason === "not_configured" ? "Neon not configured" : "Snapshot not saved"}</b>
                <span>·</span><span>{summary?.planDocumentsRead ?? 0} plan documents read</span>
                <span>·</span><span>{summary?.limitations ?? 0} monitoring limitations</span>
                <a href="/infrastructure">
                  {payload?.infrastructure?.connections?.filter((connection) => connection.verified).length ?? 0}/3 infrastructure sources verified
                </a>
                <a href="/platforms">Monitoring settings</a>
              </div>
            </>
          )}

          <footer className="footer"><span><Shield size={13} /> SENTINEL <b>·</b> SEE EVERYTHING. BUILD ANYTHING.</span><span>GitHub data · Read-only access</span></footer>
        </div>
      </section>
    </main>
  );
}
