import type { Finding } from "@/lib/platforms/types";
import type {
  CloudflareResource,
  InfrastructureDiscovery,
  NeonResource,
  ProjectInfrastructure,
  ProviderLinkSummary,
  ResourceLink,
} from "@/lib/integrations/types";

/** The infrastructure view for a project, derived only from a discovery pass. */
export function infrastructureFor(fullName: string, discovery: InfrastructureDiscovery | null | undefined): ProjectInfrastructure {
  const checkedAt = discovery?.capturedAt ?? new Date().toISOString();
  if (!discovery) {
    return {
      github: {
        state: "unconfigured",
        detail: "Infrastructure discovery did not run for this scan.",
        checkedAt,
      },
      neon: { state: "provider_unavailable", links: [], detail: "Infrastructure discovery did not run." },
      cloudflare: { state: "provider_unavailable", links: [], detail: "Infrastructure discovery did not run." },
      verification: "partial",
      checkedAt,
    };
  }

  const githubConnection = discovery.connections.find((connection) => connection.provider === "github");
  const neonConnection = discovery.connections.find((connection) => connection.provider === "neon");
  const cloudflareConnection = discovery.connections.find((connection) => connection.provider === "cloudflare");
  const links = discovery.links.filter((entry) => entry.repositoryFullName.toLowerCase() === fullName.toLowerCase());

  const neon = summaryFor(links, "neon", neonConnection?.verified ?? false, neonConnection?.detail ?? "Neon was not checked.");
  const cloudflare = summaryFor(links, "cloudflare", cloudflareConnection?.verified ?? false, cloudflareConnection?.detail ?? "Cloudflare was not checked.");

  const githubVerified = githubConnection?.verified === true;
  const confirmedNeon = neon.links.some((link) => link.confidence === "confirmed");
  const confirmedCloudflare = cloudflare.links.some((link) => link.confidence === "confirmed");
  const verification: ProjectInfrastructure["verification"] = !githubVerified
    ? "unavailable"
    : neonConnection?.verified && cloudflareConnection?.verified && confirmedNeon && confirmedCloudflare
      ? "complete"
      : "partial";

  return {
    github: {
      state: githubConnection?.state ?? "error",
      detail: githubConnection?.detail ?? "No GitHub connection result was recorded for this scan.",
      checkedAt: githubConnection?.checkedAt ?? checkedAt,
    },
    neon,
    cloudflare,
    verification,
    checkedAt,
  };
}

function summaryFor(
  links: ReadonlyArray<{ link: ResourceLink }>,
  provider: "neon" | "cloudflare",
  providerVerified: boolean,
  providerDetail: string,
): ProviderLinkSummary {
  const providerLinks = links.filter((entry) => entry.link.resource.provider === provider).map((entry) => entry.link);
  if (!providerVerified) {
    return {
      state: "provider_unavailable",
      links: providerLinks,
      detail: providerDetail,
    };
  }
  if (providerLinks.length === 0) {
    return {
      state: "not_linked",
      links: [],
      detail:
        provider === "neon"
          ? "No Neon project is declared by this repository. Add one to sentinel.json if this project uses Neon."
          : "No Cloudflare Worker, Pages project, R2 bucket or Durable Object is declared by this repository.",
    };
  }
  const confirmed = providerLinks.filter((link) => link.confidence === "confirmed").length;
  return {
    state: "linked",
    links: providerLinks,
    detail:
      confirmed === providerLinks.length
        ? `${confirmed} resource${confirmed === 1 ? "" : "s"} confirmed by repository declarations.`
        : `${confirmed} confirmed · ${providerLinks.length - confirmed} name-only suggestion${providerLinks.length - confirmed === 1 ? "" : "s"} awaiting review.`,
  };
}

function isFailedDeployment(resource: CloudflareResource): boolean {
  const status = resource.latestDeployment?.status;
  return typeof status === "string" && /fail|error/i.test(status);
}

function isFailedNeonOperation(resource: NeonResource): boolean {
  return /operation failed/i.test(resource.state);
}

/**
 * Findings derived from infrastructure observations. Only confirmed links can
 * raise one, so a name collision never changes a project's health.
 */
export function buildInfrastructureFindings(infrastructure: ProjectInfrastructure | undefined, detectedAt: string): Finding[] {
  if (!infrastructure) return [];
  const findings: Finding[] = [];
  for (const link of infrastructure.cloudflare.links) {
    if (link.confidence !== "confirmed" || link.resource.provider !== "cloudflare") continue;
    const resource = link.resource;
    if (!isFailedDeployment(resource)) continue;
    const deployment = resource.latestDeployment;
    findings.push({
      fingerprint: `infrastructure:cloudflare-deployment:${resource.id}:${deployment?.id ?? "unknown"}`,
      category: "infrastructure",
      severity: "high",
      status: "open",
      title: `Cloudflare deployment failed for ${resource.name}`,
      detail: `The latest deployment of ${resource.type === "pages" ? "Pages project" : "Worker"} "${resource.name}" reported "${deployment?.status ?? "failure"}".`,
      recommendation: "Open the deployment in Cloudflare, read the build log and fix the failing step before the next release.",
      evidenceUrl: deployment?.url ?? resource.url,
      commitSha: null,
      file: null,
      detectedAt,
    });
  }
  for (const link of infrastructure.neon.links) {
    if (link.confidence !== "confirmed" || link.resource.provider !== "neon") continue;
    const resource = link.resource;
    if (!isFailedNeonOperation(resource)) continue;
    findings.push({
      fingerprint: `infrastructure:neon-operation:${resource.id}`,
      category: "infrastructure",
      severity: "high",
      status: "open",
      title: `Neon reported a failed operation on ${resource.projectName}`,
      detail: `Neon's operations API reports a failed operation for project "${resource.projectName}". Sentinel does not infer which query or migration caused it.`,
      recommendation: "Open the Neon console, inspect the most recent failed operation and re-run the migration or query once the cause is fixed.",
      evidenceUrl: null,
      commitSha: null,
      file: null,
      detectedAt,
    });
  }
  return findings;
}

/** Short verification sentence used beside the project health badge. */
export function verificationNote(infrastructure: ProjectInfrastructure): string {
  if (infrastructure.verification === "complete") return "GitHub, Neon and Cloudflare are verified for this project.";
  if (infrastructure.verification === "unavailable") return "GitHub could not be read, so no infrastructure status is verified.";
  return "GitHub is verified; Neon and Cloudflare are not fully verified for this project, so health reflects GitHub only.";
}
