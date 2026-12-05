import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, CircleDashed } from "lucide-react";
import type {
  ApplicationHealth,
  Capability,
  Metric,
  SubsystemStatus,
} from "@/lib/application/types";

const STATUS_LABEL: Record<SubsystemStatus, string> = {
  healthy: "Healthy",
  degraded: "Degraded",
  down: "Down",
  unknown: "Unknown",
};

export function StatusPill({ status }: { status: SubsystemStatus }) {
  return (
    <span className={`app-pill app-pill-${status}`}>
      {status === "healthy" ? <CheckCircle2 size={11} /> : status === "unknown" ? <CircleDashed size={11} /> : <AlertTriangle size={11} />}
      {STATUS_LABEL[status]}
    </span>
  );
}

export function CapabilityLine({ capability }: { capability: Capability }) {
  const tone =
    capability.state === "available" ? "ok" : capability.state === "not_instrumented" || capability.state === "unavailable" ? "muted" : "warn";
  return (
    <div className={`app-capability app-capability-${tone}`}>
      <span>{capability.detail}</span>
      {capability.requirement && <small>Needs: {capability.requirement}</small>}
    </div>
  );
}

export function MetricTile({
  label,
  metric,
  format = "number",
  suffix,
}: {
  label: string;
  metric: Metric<number>;
  format?: "number" | "bytes" | "percent" | "ms";
  suffix?: string;
}) {
  const value = metric.value;
  return (
    <article className="app-metric">
      <span>{label}</span>
      <b className={value == null ? "app-muted" : ""}>{value == null ? "Unavailable" : formatMetric(value, format)}</b>
      <small title={metric.requirement ?? metric.detail}>{value == null ? metric.detail : suffix ?? metric.detail}</small>
    </article>
  );
}

export function formatMetric(value: number, format: "number" | "bytes" | "percent" | "ms"): string {
  if (format === "bytes") return formatBytes(value);
  if (format === "percent") return `${(value * 100).toFixed(1)}%`;
  if (format === "ms") return `${Math.round(value)} ms`;
  return value.toLocaleString("en-US");
}

export function formatBytes(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "Unavailable";
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let amount = value / 1024;
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index += 1;
  }
  return `${amount.toFixed(amount >= 100 ? 0 : 1)} ${units[index]}`;
}

/** Server-rendered sparkline, no client JS. */
export function Sparkline({
  points,
  label,
  color = "#55e6a5",
  height = 44,
}: {
  points: ReadonlyArray<number | null>;
  label: string;
  color?: string;
  height?: number;
}) {
  const values = points.map((value) => (value == null || !Number.isFinite(value) ? 0 : value));
  const max = Math.max(1, ...values);
  const width = 240;
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const path = values
    .map((value, index) => `${index === 0 ? "M" : "L"}${(index * step).toFixed(1)},${(height - (value / max) * (height - 6) - 3).toFixed(1)}`)
    .join(" ");
  return (
    <figure className="app-spark">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} preserveAspectRatio="none">
        <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

export function UptimeBars({ checks, limit = 60 }: { checks: ReadonlyArray<{ at: string; ok: boolean; httpStatus: number | null; responseMs: number | null }>; limit?: number }) {
  const shown = checks.slice(-limit);
  if (shown.length === 0) return <p className="app-muted">No checks stored yet.</p>;
  return (
    <div className="app-uptime" role="img" aria-label={`${shown.filter((check) => check.ok).length} of ${shown.length} recent checks succeeded`}>
      {shown.map((check) => (
        <i
          key={check.at}
          className={check.ok ? "ok" : "bad"}
          title={`${new Date(check.at).toLocaleString()} · ${check.httpStatus ?? "no response"} · ${check.responseMs ?? 0} ms`}
        />
      ))}
    </div>
  );
}

export function HealthSubsystemGrid({ health }: { health: ApplicationHealth }) {
  return (
    <div className="app-subsystems">
      {health.subsystems.map((subsystem) => (
        <article key={subsystem.key} className={`app-subsystem app-subsystem-${subsystem.status}`}>
          <header>
            <b>{subsystem.label}</b>
            <StatusPill status={subsystem.status} />
          </header>
          <p>{subsystem.detail}</p>
          <small>
            {subsystem.verification === "verified" ? "Verified this scan" : subsystem.verification === "partial" ? "Partially verified" : "Not verified"}
          </small>
        </article>
      ))}
    </div>
  );
}

export function Section({
  id,
  title,
  eyebrow,
  actions,
  children,
}: {
  id: string;
  title: string;
  eyebrow?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="app-section" id={id} aria-labelledby={`${id}-title`}>
      <header className="app-section-head">
        <div>
          {eyebrow && <span className="app-eyebrow">{eyebrow}</span>}
          <h2 id={`${id}-title`}>{title}</h2>
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

export function SectionNav() {
  const items = [
    ["overview", "Overview"],
    ["website", "Website"],
    ["users", "Users"],
    ["database", "Database"],
    ["cloudflare", "Cloudflare"],
    ["github", "GitHub"],
    ["api", "API"],
    ["security", "Security"],
    ["errors", "Errors"],
    ["progress", "Progress"],
    ["activity", "Activity"],
    ["settings", "Settings"],
  ] as const;
  return (
    <nav className="app-section-nav" aria-label="Application sections">
      {items.map(([id, label]) => (
        <a key={id} href={`#${id}`}>{label}</a>
      ))}
    </nav>
  );
}

export function CoverageTable({ coverage }: { coverage: ReadonlyArray<{ source: string; state: string; collected: string[]; missing: string[] }> }) {
  return (
    <ul className="app-coverage">
      {coverage.map((entry) => (
        <li key={entry.source}>
          <span className={`app-coverage-dot app-coverage-${entry.state}`} aria-hidden="true" />
          <div>
            <b>{entry.source}</b>
            {entry.collected.length > 0 && <small className="app-collected">Collected: {entry.collected.join(" · ")}</small>}
            {entry.missing.map((missing) => <small key={missing} className="app-missing">{missing}</small>)}
          </div>
          <em>{entry.state.replace(/_/g, " ")}</em>
        </li>
      ))}
    </ul>
  );
}
