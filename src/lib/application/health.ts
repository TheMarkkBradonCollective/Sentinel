import type {
  ApiIntelligence,
  ApplicationHealth,
  CloudflareIntelligence,
  DatabaseIntelligence,
  SubsystemHealth,
  SubsystemStatus,
  UserIntelligence,
  WebsiteIntelligence,
} from "@/lib/application/types";
import type { Finding, ProjectHealth } from "@/lib/platforms/types";

type SubsystemInput = {
  key: SubsystemHealth["key"];
  label: string;
  status: SubsystemStatus;
  detail: string;
  verification: SubsystemHealth["verification"];
};

function subsystem(input: SubsystemInput): SubsystemHealth {
  return input;
}

function worstStatus(statuses: readonly SubsystemStatus[]): SubsystemStatus {
  if (statuses.includes("down")) return "down";
  if (statuses.includes("degraded")) return "degraded";
  if (statuses.some((status) => status === "healthy")) return "healthy";
  return "unknown";
}

function websiteSubsystem(website: WebsiteIntelligence): SubsystemHealth {
  if (website.state === "up") {
    return subsystem({
      key: "website",
      label: "Website",
      status: "healthy",
      detail: `${website.url} returned ${website.httpStatus ?? "no status"} in ${website.responseMs ?? 0} ms.`,
      verification: "verified",
    });
  }
  if (website.state === "degraded") {
    return subsystem({
      key: "website",
      label: "Website",
      status: "degraded",
      detail: `${website.url} answered ${website.httpStatus ?? "with an error"}${website.responseMs != null ? ` in ${website.responseMs} ms` : ""}.`,
      verification: "verified",
    });
  }
  if (website.state === "down") {
    return subsystem({
      key: "website",
      label: "Website",
      status: "down",
      detail: website.check.detail,
      verification: "verified",
    });
  }
  return subsystem({
    key: "website",
    label: "Website",
    status: "unknown",
    detail: website.check.detail,
    verification: "unverified",
  });
}

function usersSubsystem(users: UserIntelligence): SubsystemHealth {
  if (users.state === "available" && users.registeredUsers.value != null) {
    return subsystem({
      key: "users",
      label: "Users",
      status: "healthy",
      detail: `${users.registeredUsers.value.toLocaleString("en-US")} registered accounts reported by the application.`,
      verification: "verified",
    });
  }
  if (users.state === "permission_denied" || users.state === "failed") {
    return subsystem({ key: "users", label: "Users", status: "unknown", detail: users.detail, verification: "partial" });
  }
  return subsystem({ key: "users", label: "Users", status: "unknown", detail: users.detail, verification: "unverified" });
}

function databaseSubsystem(database: DatabaseIntelligence): SubsystemHealth {
  const failures = database.errors.value ?? [];
  if (failures.length > 0) {
    return subsystem({
      key: "database",
      label: "Database",
      status: "degraded",
      detail: `Neon reported ${failures.length} failed operation${failures.length === 1 ? "" : "s"}, most recently "${failures[0].action}".`,
      verification: "verified",
    });
  }
  if (database.state === "available") {
    return subsystem({
      key: "database",
      label: "Database",
      status: "healthy",
      detail: database.detail,
      verification: "verified",
    });
  }
  return subsystem({
    key: "database",
    label: "Database",
    status: "unknown",
    detail: database.detail,
    verification: database.state === "not_instrumented" ? "unverified" : "partial",
  });
}

function cloudflareSubsystem(cloudflare: CloudflareIntelligence): SubsystemHealth {
  if (cloudflare.state === "available") {
    if (cloudflare.zone && (cloudflare.zone.paused || cloudflare.zone.status !== "active")) {
      return subsystem({
        key: "cloudflare",
        label: "Cloudflare",
        status: "degraded",
        detail: `Zone ${cloudflare.zone.name} reports status "${cloudflare.zone.status}"${cloudflare.zone.paused ? " and is paused" : ""}.`,
        verification: "verified",
      });
    }
    return subsystem({
      key: "cloudflare",
      label: "Cloudflare",
      status: "healthy",
      detail: cloudflare.detail,
      verification: "verified",
    });
  }
  return subsystem({
    key: "cloudflare",
    label: "Cloudflare",
    status: "unknown",
    detail: cloudflare.detail,
    verification: cloudflare.state === "not_instrumented" ? "unverified" : "partial",
  });
}

function githubSubsystem(projectHealth: ProjectHealth, findings: readonly Finding[]): SubsystemHealth {
  const open = findings.filter((finding) => finding.status === "open");
  const critical = open.filter((finding) => finding.severity === "critical").length;
  const high = open.filter((finding) => finding.severity === "high").length;
  if (projectHealth === "failing") {
    return subsystem({
      key: "github",
      label: "GitHub",
      status: "down",
      detail: `${critical} critical finding${critical === 1 ? "" : "s"} in the repository scan.`,
      verification: "verified",
    });
  }
  if (projectHealth === "unknown") {
    return subsystem({ key: "github", label: "GitHub", status: "unknown", detail: "The repository could not be read.", verification: "unverified" });
  }
  if (projectHealth === "needs_attention" || projectHealth === "waiting_on_action") {
    return subsystem({
      key: "github",
      label: "GitHub",
      status: "degraded",
      detail: `${high} high and ${open.length} open findings; health is ${projectHealth.replace(/_/g, " ")}.`,
      verification: "verified",
    });
  }
  return subsystem({
    key: "github",
    label: "GitHub",
    status: "healthy",
    detail: `Repository health is ${projectHealth.replace(/_/g, " ")} with no critical findings.`,
    verification: "verified",
  });
}

function apiSubsystem(api: ApiIntelligence): SubsystemHealth {
  if (api.state === "available") {
    return subsystem({
      key: "api",
      label: "API",
      status: "healthy",
      detail: `${api.healthEndpoint} answered ${api.httpStatus} in ${api.responseMs ?? 0} ms.`,
      verification: "verified",
    });
  }
  if (api.state === "failed") {
    return subsystem({ key: "api", label: "API", status: "degraded", detail: api.detail, verification: "verified" });
  }
  return subsystem({ key: "api", label: "API", status: "unknown", detail: api.detail, verification: "unverified" });
}

function securitySubsystem(projectHealth: ProjectHealth, findings: readonly Finding[]): SubsystemHealth {
  if (projectHealth === "unknown") {
    return subsystem({ key: "security", label: "Security", status: "unknown", detail: "The repository could not be scanned, so security findings are unknown.", verification: "unverified" });
  }
  const open = findings.filter((finding) => finding.status === "open");
  const critical = open.filter((finding) => finding.severity === "critical");
  const high = open.filter((finding) => finding.severity === "high" || finding.category === "security");
  if (critical.length > 0) {
    return subsystem({
      key: "security",
      label: "Security",
      status: "degraded",
      detail: `${critical.length} critical finding${critical.length === 1 ? "" : "s"}: ${critical[0].title}.`,
      verification: "verified",
    });
  }
  if (high.length > 0) {
    return subsystem({
      key: "security",
      label: "Security",
      status: "degraded",
      detail: `${high.length} high or security finding${high.length === 1 ? "" : "s"} open.`,
      verification: "verified",
    });
  }
  return subsystem({
    key: "security",
    label: "Security",
    status: "healthy",
    detail: "No open security or high-severity findings in the repository scan.",
    verification: "verified",
  });
}

function deploymentSubsystem(input: {
  cloudflare: CloudflareIntelligence;
  latestGithubDeployment: { state: string; at: string | null } | null;
}): SubsystemHealth {
  const production = input.cloudflare.deployments.production;
  if (production?.status && /fail|error/i.test(production.status)) {
    return subsystem({
      key: "deployment",
      label: "Deployment",
      status: "degraded",
      detail: `The newest Cloudflare deployment reported "${production.status}".`,
      verification: "verified",
    });
  }
  const githubState = input.latestGithubDeployment?.state;
  if (githubState && /fail|error/i.test(githubState)) {
    return subsystem({
      key: "deployment",
      label: "Deployment",
      status: "degraded",
      detail: `The latest GitHub deployment reported "${githubState}".`,
      verification: "verified",
    });
  }
  if (production) {
    return subsystem({
      key: "deployment",
      label: "Deployment",
      status: "healthy",
      detail: `Newest Cloudflare deployment is ${production.status}${production.at ? ` from ${production.at}` : ""}.`,
      verification: "verified",
    });
  }
  return subsystem({
    key: "deployment",
    label: "Deployment",
    status: "unknown",
    detail: "No deployment record is available for this application yet.",
    verification: "unverified",
  });
}

/**
 * Combines every subsystem into one status. A healthy website can never mask a
 * failing database or API: the worst verified subsystem decides the outcome.
 */
export function computeApplicationHealth(input: {
  projectHealth: ProjectHealth;
  findings: readonly Finding[];
  website: WebsiteIntelligence;
  users: UserIntelligence;
  database: DatabaseIntelligence;
  cloudflare: CloudflareIntelligence;
  api: ApiIntelligence;
  latestGithubDeployment: { state: string; at: string | null } | null;
  now?: string;
}): ApplicationHealth {
  const subsystems: SubsystemHealth[] = [
    websiteSubsystem(input.website),
    usersSubsystem(input.users),
    databaseSubsystem(input.database),
    cloudflareSubsystem(input.cloudflare),
    githubSubsystem(input.projectHealth, input.findings),
    apiSubsystem(input.api),
    securitySubsystem(input.projectHealth, input.findings),
    deploymentSubsystem({ cloudflare: input.cloudflare, latestGithubDeployment: input.latestGithubDeployment }),
  ];

  const overall = worstStatus(subsystems.map((entry) => entry.status));
  const verified = subsystems.filter((entry) => entry.verification === "verified").length;
  const degraded = subsystems.filter((entry) => entry.status === "degraded").length;
  const down = subsystems.filter((entry) => entry.status === "down").length;
  const worst = subsystems.find((entry) => entry.status === "down") ?? subsystems.find((entry) => entry.status === "degraded") ?? null;

  const summary =
    overall === "healthy"
      ? `${verified} of ${subsystems.length} subsystems verified healthy${verified < subsystems.length ? "; the rest are not instrumented" : ""}.`
      : overall === "down"
        ? `${down} subsystem${down === 1 ? " is" : "s are"} down${worst ? ` (${worst.label})` : ""}; ${verified} of ${subsystems.length} verified.`
        : overall === "degraded"
          ? `${degraded} subsystem${degraded === 1 ? " is" : "s are"} degraded${worst ? ` (${worst.label})` : ""}; ${verified} of ${subsystems.length} verified.`
          : "No subsystem could be verified during this pass.";

  return {
    overall,
    summary,
    subsystems,
    worst: worst?.key ?? null,
    updatedAt: input.now ?? new Date().toISOString(),
  };
}

export const __testing = { worstStatus };
