"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowUpRight, Boxes, CheckCircle2, RefreshCw } from "lucide-react";

type Summary = {
  totalProjects: number;
  healthy: number;
  needsAttention: number;
  failing: number;
  inDevelopment: number;
  waitingOnAction: number;
  unknown: number;
  totalTasks: number;
  completedTasks: number;
  criticalFindings: number;
  highFindings: number;
  planDocumentsRead: number;
};
type Project = {
  fullName: string;
  owner: string;
  name: string;
  health: string;
  planSummary: { tasksTotal: number; tasksDone: number };
  findings: Array<{ severity: string; title: string }>;
};
type Payload = { projects?: Project[]; summary?: Summary; error?: string; capturedAt?: string };

const HEALTH_LABEL: Record<string, string> = {
  healthy: "Healthy",
  needs_attention: "Needs attention",
  failing: "Failing",
  in_development: "In development",
  waiting_on_action: "Waiting on you",
  unknown: "Unknown",
};

export default function PlatformPulse() {
  const [data, setData] = useState<Payload>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load(fresh = false) {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/platforms${fresh ? "?fresh=1" : ""}`, { cache: "no-store" });
      const result = (await response.json()) as Payload;
      if (!response.ok) throw new Error(result.error || "Could not scan projects.");
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not scan projects.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  const summary = data.summary;
  const projects = data.projects ?? [];
  const attention = projects
    .filter((project) => project.health === "failing" || project.health === "needs_attention" || project.health === "waiting_on_action")
    .slice(0, 5);

  return (
    <section className="panel mini-panel pulse-panel">
      <div className="pulse-head">
        <div>
          <div className="eyebrow">MYPLATFORMS</div>
          <h3><Boxes size={17} /> Every project, live</h3>
        </div>
        <div className="pulse-actions">
          <Link href="/platforms">Open MyPlatforms <ArrowUpRight size={12} /></Link>
          <button type="button" onClick={() => void load(true)} disabled={loading} aria-label="Re-scan all projects">
            <RefreshCw size={13} className={loading ? "spin" : ""} />
          </button>
        </div>
      </div>
      {error ? <div className="pulse-error"><AlertTriangle size={14} /> {error}</div> : loading && !summary ? (
        <div className="pulse-loading"><RefreshCw className="spin" size={15} /> Reading plans, commits and workflows…</div>
      ) : summary ? (
        <>
          <div className="pulse-stats">
            <div><b>{summary.totalProjects}</b><span>Projects</span></div>
            <div><b className="green-text">{summary.healthy}</b><span>Healthy</span></div>
            <div><b className="amber-text">{summary.needsAttention + summary.waitingOnAction}</b><span>Needs attention</span></div>
            <div><b className={summary.failing ? "red-text" : "green-text"}>{summary.failing}</b><span>Failing</span></div>
            <div><b>{summary.completedTasks}/{summary.totalTasks}</b><span>Plan tasks</span></div>
            <div><b className={summary.criticalFindings ? "red-text" : summary.highFindings ? "amber-text" : "green-text"}>{summary.criticalFindings + summary.highFindings}</b><span>Critical/high</span></div>
          </div>
          <div className="pulse-list">
            {attention.length === 0 ? (
              <div className="pulse-item ok"><CheckCircle2 size={14} /><div><b>No project needs attention right now</b><small>{summary.planDocumentsRead} plan documents read across {summary.totalProjects} repositories.</small></div></div>
            ) : attention.map((project) => {
              const top = project.findings.find((finding) => finding.severity === "critical" || finding.severity === "high") ?? project.findings[0];
              return (
                <Link className="pulse-item" key={project.fullName} href={`/projects/${project.owner}/${project.name}`}>
                  <span className={`pulse-dot ${project.health}`} />
                  <div><b>{project.name}</b><small>{HEALTH_LABEL[project.health] ?? project.health}{top ? ` · ${top.title}` : ""}</small></div>
                  <ArrowUpRight size={13} />
                </Link>
              );
            })}
          </div>
          <div className="panel-footer"><span>{summary.planDocumentsRead} plan documents read</span><span>{data.capturedAt ? `Scanned ${new Date(data.capturedAt).toLocaleTimeString()}` : ""}</span></div>
        </>
      ) : null}
    </section>
  );
}
