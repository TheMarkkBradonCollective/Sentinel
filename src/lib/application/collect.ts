import { githubFileText, githubTry, type GitHubRepo, type GitHubTree } from "@/lib/github";
import { centralFileText } from "@/lib/integrations/github";
import { readCentralCredentials } from "@/lib/integrations/credentials";
import type { InfrastructureDiscovery, ResourceLink } from "@/lib/integrations/types";
import type { ProjectIntelligence } from "@/lib/platforms/types";
import type { SentinelSession } from "@/lib/session";
import { parseApplicationConfig } from "@/lib/application/config";
import { checkApiHealth, collectUsers } from "@/lib/application/users";
import { collectWebsite, detectAndroid, detectFramework, detectPwa } from "@/lib/application/website";
import { collectDatabase } from "@/lib/application/neon-detail";
import { collectCloudflare } from "@/lib/application/cloudflare-detail";
import { computeApplicationHealth } from "@/lib/application/health";
import type {
  ApplicationIntelligence,
  CapabilityState,
  CloudflareIntelligence,
  WebsiteDomain,
} from "@/lib/application/types";
import {
  readUserHistory,
  readWebsiteChecks,
  recordIncidents,
  saveApplicationSnapshot,
  saveCloudflareSample,
  saveDatabaseSample,
  saveUserMetrics,
  saveWebsiteCheck,
} from "@/lib/application/store";

/**
 * Builds the complete operational picture for one application.
 *
 * The only confirmed infrastructure links are used: suggestion-only name matches
 * never drive a live check, so infrastructure from another application cannot be
 * measured by accident.
 */
export async function collectApplication(input: {
  session: SentinelSession;
  repo: GitHubRepo;
  project: ProjectIntelligence;
  discovery: InfrastructureDiscovery;
}): Promise<ApplicationIntelligence> {
  const { session, repo, project, discovery } = input;
  const credentials = readCentralCredentials();
  const owner = repo.full_name.split("/")[0];

  const readFile = async (path: string): Promise<string | null> => {
    if (credentials.github.token) {
      return centralFileText(credentials.github.token, owner, repo.name, path, repo.default_branch);
    }
    const result = await githubFileText(session, owner, repo.name, path, repo.default_branch);
    return result.ok ? result.data : null;
  };

  const [sentinelFile, packageFile, gradleFile, tree] = await Promise.all([
    readFile("sentinel.json"),
    readFile("package.json"),
    readFile("android/app/build.gradle"),
    githubTry<GitHubTree>(session, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo.name)}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`),
  ]);
  const files: Record<string, string> = {};
  if (sentinelFile) files["sentinel.json"] = sentinelFile;
  if (packageFile) files["package.json"] = packageFile;
  const treePaths = tree.ok ? tree.data.tree.filter((entry) => entry.type === "blob").map((entry) => entry.path) : [];

  const confirmedLinks = discovery.links
    .filter((entry) => entry.repositoryFullName.toLowerCase() === project.fullName.toLowerCase() && entry.link.confidence === "confirmed")
    .map((entry) => entry.link);

  const cloudflareResources = confirmedLinks
    .filter((link): link is ResourceLink & { resource: Extract<ResourceLink["resource"], { provider: "cloudflare" }> } => link.resource.provider === "cloudflare")
    .map((link) => ({
      type: link.resource.type,
      name: link.resource.name,
      state: link.resource.state,
      url: link.resource.url,
      latestDeployment: link.resource.latestDeployment,
    }));

  const pagesUrl = cloudflareResources.find((resource) => resource.type === "pages" && resource.url)?.url ?? null;
  const config = parseApplicationConfig(files, project.name, {
    pagesUrl,
    version: project.latest.release?.tag ?? null,
  });

  let hostname: string | null = config.cloudflareZone;
  if (!hostname && config.website) {
    try {
      hostname = new URL(config.website).hostname;
    } catch {
      hostname = null;
    }
  }

  const cloudflare = await collectCloudflare({ credentials, hostname, resources: cloudflareResources });

  const domain: WebsiteDomain = {
    host: hostname,
    dns: cloudflare.dns,
    ssl: cloudflare.ssl.value
      ? {
          state: cloudflare.ssl.state,
          detail: cloudflare.ssl.detail,
          requirement: cloudflare.ssl.requirement,
          value: {
            mode: cloudflare.ssl.value.mode,
            issuer: null,
            expiresAt: cloudflare.ssl.value.certExpiresAt,
            daysRemaining: cloudflare.ssl.value.daysRemaining,
          },
        }
      : {
          state: cloudflare.ssl.state,
          detail: cloudflare.ssl.detail,
          requirement: cloudflare.ssl.requirement,
          value: null,
        },
  };

  const neonProject = config.neonProject
    ?? confirmedLinks.find((link) => link.resource.provider === "neon" && link.resource.type === "project")?.resource.name
    ?? null;
  const neonDatabase = confirmedLinks.find((link) => link.resource.provider === "neon" && link.resource.type === "database")?.resource.name ?? null;
  const repositoryMigrations = treePaths
    .filter((path) => /(^|\/)(migrations?|db|database)\/.*\.sql$/i.test(path))
    .map((path) => path.split("/").pop() ?? path)
    .slice(0, 100);

  const [websiteHistory, userHistory] = await Promise.all([
    readWebsiteChecks(project.fullName, 120),
    readUserHistory(project.fullName, 90),
  ]);

  const token = config.users ? process.env[config.users.tokenEnv]?.trim() ?? null : null;
  const android = detectAndroid({
    treePaths,
    buildGradle: gradleFile,
    releases: project.latest.release
      ? [{
          tag_name: project.latest.release.tag,
          name: project.latest.release.name,
          published_at: project.latest.release.at,
          html_url: project.latest.release.url,
          assets: [],
        }]
      : [],
  });

  const [users, api, database, website] = await Promise.all([
    collectUsers({ config: config.users, token }),
    checkApiHealth(config.apiHealthUrl),
    collectDatabase({
      credentials,
      projectId: null,
      projectName: neonProject,
      database: neonDatabase,
      repositoryMigrations,
    }),
    collectWebsite({
      url: config.website,
      apiHealthUrl: config.apiHealthUrl,
      history: websiteHistory,
      deployment: cloudflare.deployments.production
        ? {
            environment: "production",
            id: cloudflare.deployments.production.id,
            url: cloudflare.deployments.production.url,
            at: cloudflare.deployments.production.at,
          }
        : null,
      version: config.version,
      domain,
      framework: detectFramework(files),
      environment: config.environment,
      pwa: treePaths.length ? detectPwa(treePaths, files) : null,
      android,
    }),
  ]);

  const health = computeApplicationHealth({
    projectHealth: project.health,
    findings: project.findings,
    website,
    users,
    database,
    cloudflare,
    api,
    latestGithubDeployment: project.latest.deployment
      ? { state: project.latest.deployment.state, at: project.latest.deployment.at }
      : null,
  });

  const intelligence: ApplicationIntelligence = {
    config,
    website,
    users,
    database,
    cloudflare,
    api,
    health,
    coverage: buildCoverage({ website, users, database, cloudflare, api, userHistoryCount: userHistory.length }),
    capturedAt: new Date().toISOString(),
  };

  await persist(project.fullName, intelligence);
  return intelligence;
}

function buildCoverage(input: {
  website: ApplicationIntelligence["website"];
  users: ApplicationIntelligence["users"];
  database: ApplicationIntelligence["database"];
  cloudflare: CloudflareIntelligence;
  api: ApplicationIntelligence["api"];
  userHistoryCount: number;
}): ApplicationIntelligence["coverage"] {
  const state = (value: { state: CapabilityState }): CapabilityState => value.state;
  return [
    {
      source: "Website availability",
      state: input.website.check.state,
      collected: input.website.check.state === "available"
        ? [`HTTP ${input.website.httpStatus}`, `${input.website.responseMs ?? 0} ms`, `${input.website.uptime[1]?.percent ?? "n/a"}% uptime over 7d`]
        : [],
      missing: input.website.check.requirement ? [input.website.check.requirement] : [],
    },
    {
      source: "Uptime history",
      state: input.website.history.length > 0 ? "available" : "not_instrumented",
      collected: input.website.history.length > 0 ? [`${input.website.history.length} stored checks`] : [],
      missing: input.website.history.length > 0 ? [] : ["Uptime needs repeated checks; scheduled monitoring writes them once DATABASE_URL and MONITORING_CRON_SECRET are set."],
    },
    {
      source: "User counts",
      state: input.users.state,
      collected: input.users.state === "available"
        ? [
            input.users.registeredUsers.value != null ? `${input.users.registeredUsers.value} registered` : null,
            input.users.dau.value != null ? `${input.users.dau.value} daily active` : null,
            input.userHistoryCount > 0 ? `${input.userHistoryCount} stored samples` : null,
          ].filter((entry): entry is string => entry != null)
        : [],
      missing: input.users.requirement ? [input.users.requirement] : [],
    },
    {
      source: "Neon database",
      state: input.database.state,
      collected: input.database.project ? [`${input.database.project.name}${input.database.database ? ` / ${input.database.database}` : ""}`] : [],
      missing: input.database.requirement ? [input.database.requirement] : [],
    },
    {
      source: "Cloudflare telemetry",
      state: input.cloudflare.state,
      collected: [
        input.cloudflare.zone ? `zone ${input.cloudflare.zone.name}` : null,
        input.cloudflare.dns.value ? `${input.cloudflare.dns.value.length} DNS records` : null,
        input.cloudflare.traffic.value?.requests != null ? `${input.cloudflare.traffic.value.requests} requests over 7d` : null,
      ].filter((entry): entry is string => entry != null),
      missing: input.cloudflare.warnings.slice(0, 6),
    },
    {
      source: "Application API health",
      state: input.api.state,
      collected: input.api.httpStatus ? [`HTTP ${input.api.httpStatus}`, `${input.api.responseMs ?? 0} ms`] : [],
      missing: input.api.requirement ? [input.api.requirement] : [],
    },
    {
      source: "Cloudflare traffic and security",
      state: state(input.cloudflare.traffic),
      collected: [
        input.cloudflare.traffic.value?.visitors != null ? `${input.cloudflare.traffic.value.visitors} daily uniques summed` : null,
        input.cloudflare.security.events.value != null ? `${input.cloudflare.security.events.value} security events` : null,
      ].filter((entry): entry is string => entry != null),
      missing: [
        input.cloudflare.traffic.requirement,
        input.cloudflare.security.waf.requirement,
      ].filter((entry): entry is string => Boolean(entry)),
    },
  ];
}

async function persist(application: string, intelligence: ApplicationIntelligence): Promise<void> {
  const { website, users, database, cloudflare, health } = intelligence;
  await Promise.allSettled([
    website.url && website.checkedAt
      ? saveWebsiteCheck(application, website.url, {
          ok: website.state === "up",
          httpStatus: website.httpStatus,
          responseMs: website.responseMs,
          error: website.state === "down" ? website.check.detail : null,
          checkedAt: website.checkedAt,
        })
      : Promise.resolve(),
    saveUserMetrics(application, users),
    saveDatabaseSample(application, database),
    saveCloudflareSample(application, cloudflare),
    saveApplicationSnapshot(application, health, {
      capturedAt: intelligence.capturedAt,
      website: { url: website.url, state: website.state, httpStatus: website.httpStatus, responseMs: website.responseMs },
      users: { registered: users.registeredUsers.value, dau: users.dau.value, source: users.source },
      database: { state: database.state, project: database.project?.name ?? null, storageBytes: database.storageBytes.value },
      cloudflare: { zone: cloudflare.zone?.name ?? null, requests: cloudflare.traffic.value?.requests ?? null },
      health: { overall: health.overall, worst: health.worst },
    }),
    recordIncidents(application, health.subsystems, health.updatedAt),
  ]);
}

export const __testing = { buildCoverage };
