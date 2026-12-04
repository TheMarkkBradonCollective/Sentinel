import { databaseConfigured, logPersistenceFailure, queryRows, transaction } from "@/lib/db/client";
import { githubId } from "@/lib/db/snapshots";
import type { PersistenceFailure, PersistenceResult, SqlStatement } from "@/lib/db/types";
import type { ProjectIntelligence } from "@/lib/platforms/types";
import type { SentinelSession } from "@/lib/session";
import { resolveGithubIdentity } from "@/lib/db/persist";

const NOT_CONFIGURED: PersistenceFailure = {
  ok: false,
  reason: "not_configured",
  message: "DATABASE_URL is not set to a Neon connection string.",
};

export type MonitoringSettings = {
  intervalMinutes: number;
  notificationsEnabled: boolean;
  notifyCritical: boolean;
  notifyHigh: boolean;
  notifyPlanChanges: boolean;
  notifyDeployments: boolean;
};

export const DEFAULT_SETTINGS: MonitoringSettings = {
  intervalMinutes: 15,
  notificationsEnabled: true,
  notifyCritical: true,
  notifyHigh: true,
  notifyPlanChanges: true,
  notifyDeployments: true,
};

function activityFingerprint(kind: string, url: string): string {
  return `${kind}:${url}`.slice(0, 500);
}

function trim(value: string, max: number): string {
  return value.replace(/\u0000/g, "").slice(0, max);
}

function snapshotPayload(project: ProjectIntelligence): string {
  return JSON.stringify({
    fullName: project.fullName,
    health: project.health,
    healthReasons: project.healthReasons.slice(0, 5),
    progress: project.progress.map((bar) => ({ key: bar.key, done: bar.done, total: bar.total, percent: bar.percent })),
    readiness: project.readiness.map((metric) => ({ label: metric.label, percent: metric.percent, status: metric.status })),
    planSummary: project.planSummary,
    checks: project.checks,
    dependencies: {
      checked: project.dependencies.checked,
      total: project.dependencies.total,
      outdated: project.dependencies.outdated.length,
      vulnerable: project.dependencies.vulnerable.length,
    },
    latest: project.latest,
    limitations: project.monitoring.limitations,
    capturedAt: project.monitoring.capturedAt,
  }).slice(0, 60_000);
}

/**
 * Persists one project's observed state. Findings that are no longer present are
 * marked resolved instead of deleted so the history is preserved.
 */
export async function saveProjectIntelligence(
  session: SentinelSession,
  project: ProjectIntelligence,
  repositoryGithubId: number,
): Promise<PersistenceResult<{ saved: true }>> {
  if (!(await databaseConfigured())) return NOT_CONFIGURED;
  const id = githubId(repositoryGithubId);
  if (!id) return { ok: false, reason: "unavailable", message: "Repository id was rejected." };
  const findings = project.findings.slice(0, 40);
  let previousDocuments: Array<{ path: string; sha: string | null }> = [];
  try {
    previousDocuments = (await queryRows<{ path: string; sha: string | null }>(
      "SELECT path, sha FROM project_documents WHERE repository_github_id = $1",
      [id],
    )) ?? [];
  } catch {
    // The table may not exist yet; the transaction below reports that failure.
  }
  const planChanges = project.documents.filter((document) => {
    if (document.reading !== "read" || !document.sha) return false;
    if (!["plan", "roadmap", "spec", "checklist"].includes(document.kind)) return false;
    const previous = previousDocuments.find((entry) => entry.path === document.path);
    return Boolean(previous && previous.sha && previous.sha !== document.sha);
  });

  const statements: SqlStatement[] = [
    {
      text: `INSERT INTO project_snapshots (
  repository_github_id, health, plan_tasks_total, plan_tasks_done, tasks_implemented,
  findings_open, critical_findings, high_findings, limitations, payload, captured_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, now())
ON CONFLICT (repository_github_id) DO UPDATE SET
  health = EXCLUDED.health,
  plan_tasks_total = EXCLUDED.plan_tasks_total,
  plan_tasks_done = EXCLUDED.plan_tasks_done,
  tasks_implemented = EXCLUDED.tasks_implemented,
  findings_open = EXCLUDED.findings_open,
  critical_findings = EXCLUDED.critical_findings,
  high_findings = EXCLUDED.high_findings,
  limitations = EXCLUDED.limitations,
  payload = EXCLUDED.payload,
  captured_at = now()`,
      values: [
        id,
        project.health,
        project.planSummary.tasksTotal,
        project.planSummary.tasksDone,
        project.planSummary.tasksImplemented,
        findings.length,
        findings.filter((finding) => finding.severity === "critical").length,
        findings.filter((finding) => finding.severity === "high").length,
        project.monitoring.limitations.length,
        snapshotPayload(project),
      ],
    },
  ];

  for (const document of project.documents.slice(0, 20)) {
    statements.push({
      text: `INSERT INTO project_documents (repository_github_id, path, kind, sha, size, total_tasks, done_tasks, reading, captured_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
ON CONFLICT (repository_github_id, path) DO UPDATE SET
  kind = EXCLUDED.kind, sha = EXCLUDED.sha, size = EXCLUDED.size,
  total_tasks = EXCLUDED.total_tasks, done_tasks = EXCLUDED.done_tasks,
  reading = EXCLUDED.reading, captured_at = now()`,
      values: [id, trim(document.path, 500), document.kind, document.sha, document.size, document.totalTasks, document.doneTasks, document.reading],
    });
  }

  for (const item of findings) {
    statements.push({
      text: `INSERT INTO project_findings (
  repository_github_id, fingerprint, category, severity, status, title, detail,
  recommendation, evidence_url, commit_sha, file_path, first_detected_at, last_seen_at, resolved_at
) VALUES ($1, $2, $3, $4, 'open', $5, $6, $7, $8, $9, $10, now(), now(), NULL)
ON CONFLICT (repository_github_id, fingerprint) DO UPDATE SET
  status = 'open', severity = EXCLUDED.severity, title = EXCLUDED.title,
  detail = EXCLUDED.detail, recommendation = EXCLUDED.recommendation,
  evidence_url = EXCLUDED.evidence_url, commit_sha = EXCLUDED.commit_sha,
  file_path = EXCLUDED.file_path, last_seen_at = now(), resolved_at = NULL`,
      values: [
        id,
        trim(item.fingerprint, 300),
        item.category,
        item.severity,
        trim(item.title, 300),
        trim(item.detail, 2000),
        trim(item.recommendation, 1000),
        item.evidenceUrl ? trim(item.evidenceUrl, 2048) : null,
        item.commitSha ? trim(item.commitSha, 64) : null,
        item.file ? trim(item.file, 500) : null,
      ],
    });
  }

  statements.push({
    text: `UPDATE project_findings SET status = 'resolved', resolved_at = now()
WHERE repository_github_id = $1 AND status = 'open'
  AND NOT (fingerprint = ANY($2::text[]))`,
    values: [id, findings.map((item) => item.fingerprint)],
  });

  for (const document of planChanges) {
    statements.push({
      text: `INSERT INTO project_activity (repository_github_id, fingerprint, kind, title, url, meta, occurred_at)
VALUES ($1, $2, 'plan_change', $3, $4, $5, now())
ON CONFLICT (repository_github_id, fingerprint) DO NOTHING`,
      values: [
        id,
        `plan_change:${trim(document.path, 300)}:${document.sha}`.slice(0, 500),
        trim(`Plan document changed: ${document.path}`, 300),
        trim(document.htmlUrl ?? "", 2048),
        `sha ${document.sha?.slice(0, 7)} · ${document.doneTasks}/${document.totalTasks} tasks checked`,
      ],
    });
  }

  for (const event of project.activity.slice(0, 30)) {
    statements.push({
      text: `INSERT INTO project_activity (repository_github_id, fingerprint, kind, title, url, meta, occurred_at)
VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (repository_github_id, fingerprint) DO NOTHING`,
      values: [
        id,
        activityFingerprint(event.kind, event.url),
        event.kind,
        trim(event.title, 300),
        trim(event.url, 2048),
        trim(event.meta, 300),
        event.at,
      ],
    });
  }

  try {
    await transaction(statements);
  } catch (error) {
    logPersistenceFailure("platforms.project", error);
    return { ok: false, reason: "unavailable", message: "Database query failed." };
  }
  return { ok: true, data: { saved: true } };
}

export async function saveProjects(
  session: SentinelSession,
  projects: ReadonlyArray<{ project: ProjectIntelligence; githubId: number }>,
): Promise<PersistenceResult<{ saved: number }>> {
  if (!(await databaseConfigured())) return NOT_CONFIGURED;
  let saved = 0;
  let lastFailure: PersistenceFailure | null = null;
  for (const item of projects) {
    const result = await saveProjectIntelligence(session, item.project, item.githubId);
    if (result.ok) saved += 1;
    else lastFailure = result;
  }
  if (saved === 0 && lastFailure) return lastFailure;
  return { ok: true, data: { saved } };
}

export type RecordedHistoryEvent = {
  kind: string;
  title: string;
  url: string;
  meta: string | null;
  occurredAt: string;
};

/** Persisted change history for a project, used to keep prior development records. */
export async function readProjectHistory(repositoryGithubId: number, limit = 20): Promise<RecordedHistoryEvent[]> {
  if (!(await databaseConfigured())) return [];
  const id = githubId(repositoryGithubId);
  if (!id) return [];
  try {
    const rows = await queryRows<{ kind: string; title: string; url: string; meta: string | null; occurred_at: string | Date }>(
      `SELECT kind, title, url, meta, occurred_at
       FROM project_activity
       WHERE repository_github_id = $1
       ORDER BY occurred_at DESC
       LIMIT $2`,
      [id, Math.min(50, Math.max(1, limit))],
    );
    return (rows ?? []).map((row) => ({
      kind: String(row.kind),
      title: String(row.title),
      url: String(row.url),
      meta: row.meta == null ? null : String(row.meta),
      occurredAt: row.occurred_at instanceof Date ? row.occurred_at.toISOString() : String(row.occurred_at),
    }));
  } catch (error) {
    logPersistenceFailure("platforms.history.read", error);
    return [];
  }
}

export async function readMonitoringSettings(session: SentinelSession): Promise<MonitoringSettings & { stored: boolean }> {
  const defaults = { ...DEFAULT_SETTINGS, stored: false };
  if (!(await databaseConfigured())) return defaults;
  try {
    const account = await resolveGithubIdentity(session);
    const rows = await queryRows<{
      interval_minutes: number;
      notifications_enabled: boolean;
      notify_critical: boolean;
      notify_high: boolean;
      notify_plan_changes: boolean;
      notify_deployments: boolean;
    }>(
      `INSERT INTO monitoring_settings (account_github_id) VALUES ($1)
       ON CONFLICT (account_github_id) DO UPDATE SET account_github_id = EXCLUDED.account_github_id
       RETURNING interval_minutes, notifications_enabled, notify_critical, notify_high, notify_plan_changes, notify_deployments`,
      [account.githubId],
    );
    const row = rows?.[0];
    if (!row) return defaults;
    return {
      intervalMinutes: Number(row.interval_minutes) || DEFAULT_SETTINGS.intervalMinutes,
      notificationsEnabled: Boolean(row.notifications_enabled),
      notifyCritical: Boolean(row.notify_critical),
      notifyHigh: Boolean(row.notify_high),
      notifyPlanChanges: Boolean(row.notify_plan_changes),
      notifyDeployments: Boolean(row.notify_deployments),
      stored: true,
    };
  } catch (error) {
    logPersistenceFailure("platforms.settings.read", error);
    return defaults;
  }
}

export async function writeMonitoringSettings(session: SentinelSession, settings: MonitoringSettings): Promise<PersistenceResult<MonitoringSettings>> {
  if (!(await databaseConfigured())) return NOT_CONFIGURED;
  const interval = Math.min(1440, Math.max(5, Math.trunc(settings.intervalMinutes)));
  try {
    const account = await resolveGithubIdentity(session);
    await transaction([
      {
        text: `INSERT INTO monitoring_settings (
  account_github_id, interval_minutes, notifications_enabled, notify_critical,
  notify_high, notify_plan_changes, notify_deployments, updated_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
ON CONFLICT (account_github_id) DO UPDATE SET
  interval_minutes = EXCLUDED.interval_minutes,
  notifications_enabled = EXCLUDED.notifications_enabled,
  notify_critical = EXCLUDED.notify_critical,
  notify_high = EXCLUDED.notify_high,
  notify_plan_changes = EXCLUDED.notify_plan_changes,
  notify_deployments = EXCLUDED.notify_deployments,
  updated_at = now()`,
        values: [
          account.githubId,
          interval,
          settings.notificationsEnabled,
          settings.notifyCritical,
          settings.notifyHigh,
          settings.notifyPlanChanges,
          settings.notifyDeployments,
        ],
      },
      {
        text: `INSERT INTO audit_events (account_github_id, action, target, metadata)
VALUES ($1, 'monitoring.settings_updated', $2, $3::jsonb)`,
        values: [
          account.githubId,
          account.login,
          JSON.stringify({ intervalMinutes: interval, notificationsEnabled: settings.notificationsEnabled }),
        ],
      },
    ]);
    return { ok: true, data: { ...settings, intervalMinutes: interval } };
  } catch (error) {
    logPersistenceFailure("platforms.settings.write", error);
    return { ok: false, reason: "unavailable", message: "Database query failed." };
  }
}

