import type { FindingSeverity, ProjectHealth, ReadinessMetric, TaskState } from "@/lib/platforms/types";

const HEALTH_LABEL: Record<ProjectHealth, string> = {
  healthy: "Healthy",
  needs_attention: "Needs attention",
  failing: "Failing",
  in_development: "In development",
  waiting_on_action: "Waiting on you",
  unknown: "Unknown",
};

export function healthLabel(health: ProjectHealth): string {
  return HEALTH_LABEL[health] ?? "Unknown";
}

export function HealthBadge({ health }: { health: ProjectHealth }) {
  return <span className={`pf-badge pf-health-${health}`}><i />{healthLabel(health)}</span>;
}

export function SeverityBadge({ severity }: { severity: FindingSeverity }) {
  return <span className={`pf-sev pf-sev-${severity}`}>{severity}</span>;
}

const STATE_LABEL: Record<TaskState, string> = {
  completed: "Completed + evidence",
  claimed: "Claimed, unverified",
  in_progress: "In progress",
  not_started: "Not started",
};

export function StateBadge({ state }: { state: TaskState }) {
  return <span className={`pf-state pf-state-${state}`}>{STATE_LABEL[state]}</span>;
}

export function ProgressView({ label, percent, done, total, basis }: { label: string; percent: number; done: number; total: number; basis: string }) {
  return (
    <div className="pf-progress">
      <div className="pf-progress-top">
        <span>{label}</span>
        <b>{total ? `${done}/${total}` : "—"} <em>{percent}%</em></b>
      </div>
      <div className="pf-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={`${label} progress`}>
        <i style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
      </div>
      <small>{basis}</small>
    </div>
  );
}

export function MetricView({ metric }: { metric: ReadinessMetric }) {
  return (
    <div className={`pf-metric pf-metric-${metric.status}`}>
      <div className="pf-metric-top">
        <span>{metric.label}</span>
        <b>{metric.percent == null ? "Unknown" : `${metric.percent}%`}</b>
      </div>
      <div className="pf-track small" aria-hidden="true">
        <i style={{ width: `${metric.percent ?? 0}%` }} />
      </div>
      <small>{metric.detail}</small>
    </div>
  );
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "Unknown";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Unknown";
  return parsed.toISOString().slice(0, 10);
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "Unknown";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Unknown";
  return `${parsed.toISOString().slice(0, 10)} ${parsed.toISOString().slice(11, 16)} UTC`;
}

export function timeAgo(value: string | null | undefined): string {
  if (!value) return "Unknown";
  const parsed = new Date(value).getTime();
  if (Number.isNaN(parsed)) return "Unknown";
  const minutes = Math.floor((Date.now() - parsed) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDate(value);
}

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "";
}
