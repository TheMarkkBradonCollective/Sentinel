export const REQUIRED_TABLES = [
  "schema_migrations",
  "github_accounts",
  "repositories",
  "account_repositories",
  "health_snapshots",
  "plan_runs",
  "audit_events",
  "project_snapshots",
  "project_documents",
  "project_findings",
  "project_activity",
  "monitoring_settings",
  "infrastructure_connections",
  "infrastructure_resources",
  "project_infrastructure_links",
  "infrastructure_observations",
  "monitoring_runs",
  "website_checks",
  "user_metric_samples",
  "database_usage_samples",
  "cloudflare_traffic_samples",
  "application_snapshots",
  "resource_mappings",
  "incident_events",
] as const;

export function missingRequiredTables(present: readonly string[]): string[] {
  const names = new Set(present);
  return REQUIRED_TABLES.filter((table) => !names.has(table));
}
