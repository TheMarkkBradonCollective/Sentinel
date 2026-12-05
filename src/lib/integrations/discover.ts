import type { GitHubRepo } from "@/lib/github";
import { getRepositories, githubFileText } from "@/lib/github";
import type { SentinelSession } from "@/lib/session";
import { readCentralCredentials } from "@/lib/integrations/credentials";
import { connectGitHub, centralFileText } from "@/lib/integrations/github";
import { connectNeon } from "@/lib/integrations/neon";
import { connectCloudflare } from "@/lib/integrations/cloudflare";
import { declaredFromSources, matchResources } from "@/lib/integrations/metadata";
import { saveInfrastructureDiscovery } from "@/lib/integrations/store";
import { listManualMappings } from "@/lib/application/store";
import type {
  InfrastructureDiscovery,
  InfrastructureResource,
  ProviderConnection,
  RepositoryMetadataSource,
} from "@/lib/integrations/types";
import { credentialRequirements, unconfiguredDetail } from "@/lib/integrations/credentials";

/**
 * One discovery pass across the three foundational providers.
 *
 * Every value in the result is either an API response or an explicit
 * declaration committed to a repository. Resources that cannot be tied to a
 * repository stay in `unmatched` and are never assigned by elimination.
 */

const CACHE_TTL_MS = 60_000;
/** Repositories whose declaration files are read. Each read is a GitHub subrequest. */
const MAX_METADATA_REPOSITORIES = 30;

let cache: { key: string; at: number; value: DiscoveryOutcome } | null = null;

export type DiscoveryTrigger = "scheduled" | "manual" | "dashboard";

export type DiscoveryOutcome = {
  discovery: InfrastructureDiscovery;
  repositories: GitHubRepo[];
  persistence: { ok: boolean; message?: string; runId?: string };
};

type DiscoveryOptions = {
  session?: SentinelSession | null;
  trigger?: DiscoveryTrigger;
  fresh?: boolean;
  persist?: boolean;
};

function metadataCacheKey(trigger: string, hasCentral: boolean): string {
  return `${trigger}:${hasCentral ? "central" : "session"}`;
}

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function readDeclarationFiles(
  repo: GitHubRepo,
  readFile: (owner: string, name: string, path: string, ref: string) => Promise<string | null>,
): Promise<RepositoryMetadataSource & { files: Record<string, string> }> {
  const owner = repo.full_name.split("/")[0];
  const candidates = ["sentinel.json", "wrangler.jsonc", "wrangler.toml"];
  const contents = await Promise.all(
    candidates.map((path) => readFile(owner, repo.name, path, repo.default_branch).catch(() => null)),
  );
  const files: Record<string, string> = {};
  candidates.forEach((path, index) => {
    const text = contents[index];
    if (text != null) files[path] = text;
  });
  const declaration = declaredFromSources(files, repo.name);
  return {
    fullName: repo.full_name,
    metadataFile: declaration.metadataFile,
    configFile: declaration.configFile,
    declared: declaration.declared,
    files,
  };
}

function sessionConnection(session: SentinelSession, repositories: number): ProviderConnection {
  return {
    provider: "github",
    label: "GitHub organization",
    state: "unconfigured",
    verified: false,
    account: `@${session.login} (personal session)`,
    checkedAt: new Date().toISOString(),
    detail:
      "This scan used the signed-in GitHub session because SENTINEL_GITHUB_TOKEN is not set. Organization-wide discovery and scheduled monitoring stay off until the central credential is configured.",
    requirements: credentialRequirements("github"),
    resourceCount: repositories,
  };
}

export async function discoverInfrastructure(options: DiscoveryOptions = {}): Promise<DiscoveryOutcome> {
  const credentials = readCentralCredentials();
  const trigger = options.trigger ?? "dashboard";
  const key = metadataCacheKey(trigger, credentials.github.token != null);
  if (!options.fresh && cache && cache.key === key && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.value;
  }

  const warnings: string[] = [];
  const [github, neon, cloudflare] = await Promise.all([
    connectGitHub(credentials),
    connectNeon(credentials),
    connectCloudflare(credentials),
  ]);
  warnings.push(...github.warnings);

  let repositories = github.repositories;
  let githubConnection = github.connection;
  let readFile: (owner: string, name: string, path: string, ref: string) => Promise<string | null> = async () => null;

  if (credentials.github.token) {
    const token = credentials.github.token;
    readFile = (owner, name, path, ref) => centralFileText(token, owner, name, path, ref);
  } else if (options.session) {
    // Keep the signed-in experience working while the central credential is
    // missing, but never describe it as the organization-level connection.
    try {
      repositories = await getRepositories(options.session);
      githubConnection = sessionConnection(options.session, repositories.length);
      const session = options.session;
      readFile = async (owner, name, path, ref) => {
        const result = await githubFileText(session, owner, name, path, ref);
        return result.ok ? result.data : null;
      };
    } catch {
      warnings.push("The signed-in GitHub session could not list repositories during infrastructure discovery.");
    }
  } else {
    warnings.push(unconfiguredDetail("github"));
  }

  const metadataRepositories = repositories.slice(0, MAX_METADATA_REPOSITORIES);
  if (repositories.length > metadataRepositories.length) {
    warnings.push(`Only the first ${metadataRepositories.length} of ${repositories.length} repositories were read for infrastructure declarations.`);
  }

  const declarations = await mapWithConcurrency(metadataRepositories, 4, (repo) => readDeclarationFiles(repo, readFile));

  const resources: InfrastructureResource[] = [...neon.resources, ...cloudflare.resources];
  if (neon.resources.length > 0 && neon.connection.verified) {
    warnings.push(`Neon returned ${neon.resources.length} resources across ${new Set(neon.resources.map((resource) => resource.projectId)).size} projects.`);
  }

  const matched = matchResources({
    repositories: declarations.map(({ fullName, declared, metadataFile, configFile }) => ({ fullName, declared, metadataFile, configFile })),
    resources,
    knownRepositoryNames: repositories.map((repo) => repo.full_name),
  });

  // Operator-confirmed mappings are treated as confirmed links, but only for a
  // repository Sentinel actually read and a resource the provider actually returned.
  const manualMappings = await listManualMappings();
  const manualLinks: InfrastructureDiscovery["links"] = [];
  for (const mapping of manualMappings) {
    const repositoryKnown = declarations.some((entry) => entry.fullName.toLowerCase() === mapping.repositoryFullName.toLowerCase());
    const resource = resources.find(
      (entry) => entry.provider === mapping.provider && entry.type === mapping.resourceType
        && (entry.id === mapping.resourceId || entry.name === mapping.resourceName),
    );
    if (!repositoryKnown || !resource) continue;
    const alreadyLinked = matched.links.some(
      (entry) => entry.repositoryFullName.toLowerCase() === mapping.repositoryFullName.toLowerCase() && entry.link.resource.id === resource.id,
    );
    if (alreadyLinked) continue;
    manualLinks.push({
      repositoryFullName: mapping.repositoryFullName,
      link: {
        resource,
        confidence: "confirmed",
        method: "manual",
        evidence: mapping.evidence ?? `Confirmed manually by an operator on ${mapping.createdAt.slice(0, 10)}.`,
      },
    });
  }
  if (manualLinks.length > 0) {
    warnings.push(`${manualLinks.length} manual mapping${manualLinks.length === 1 ? " was" : "s were"} applied from the mapping screen.`);
  }
  const linkedIds = new Set([...matched.links, ...manualLinks].map((entry) => entry.link.resource.id));

  const discovery: InfrastructureDiscovery = {
    connections: [githubConnection, neon.connection, cloudflare.connection],
    resources,
    links: [...matched.links, ...manualLinks],
    unmatched: matched.unmatched.filter((resource) => !linkedIds.has(resource.id)),
    repositories: declarations.map((entry) => ({
      fullName: entry.fullName,
      metadataFile: entry.metadataFile,
      configFile: entry.configFile,
      declared: entry.declared,
    })),
    capturedAt: new Date().toISOString(),
    warnings: [...warnings, ...matched.warnings],
  };

  let persistence: DiscoveryOutcome["persistence"] = { ok: false, message: "Infrastructure snapshot was not saved in this context." };
  if (options.persist !== false) {
    const saved = await saveInfrastructureDiscovery(discovery, trigger);
    persistence = saved.ok
      ? { ok: true, runId: saved.data.runId }
      : { ok: false, message: saved.message };
  }

  const outcome: DiscoveryOutcome = { discovery, repositories, persistence };
  cache = { key, at: Date.now(), value: outcome };
  return outcome;
}

export function resetInfrastructureCache(): void {
  cache = null;
}

export const __testing = { mapWithConcurrency, MAX_METADATA_REPOSITORIES };
