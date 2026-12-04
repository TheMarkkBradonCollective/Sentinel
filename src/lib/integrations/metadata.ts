import type { InfrastructureResource, ResourceLink } from "@/lib/integrations/types";

/**
 * Infrastructure a repository explicitly declares in its own files.
 *
 * Nothing here is inferred: every entry is a string written by the project
 * itself in `sentinel.json` or its `wrangler` configuration.
 */
export type DeclaredResources = {
  neonProjects: string[];
  workers: string[];
  pages: string[];
  r2: string[];
  durableObjects: string[];
};

export type RepositoryDeclarationInput = {
  fullName: string;
  declared: DeclaredResources;
  metadataFile: string | null;
  configFile: string | null;
};

export type MatchInput = {
  repositories: RepositoryDeclarationInput[];
  resources: InfrastructureResource[];
  knownRepositoryNames: string[];
};

export type MatchResult = {
  links: Array<{ repositoryFullName: string; link: ResourceLink }>;
  unmatched: InfrastructureResource[];
  warnings: string[];
};

const EMPTY: DeclaredResources = {
  neonProjects: [],
  workers: [],
  pages: [],
  r2: [],
  durableObjects: [],
};

function cleanList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function emptyDeclared(): DeclaredResources {
  return { ...EMPTY, neonProjects: [], workers: [], pages: [], r2: [], durableObjects: [] };
}

/** Normalizes a resource name for comparison: case, separators and spacing are ignored. */
export function normalizeResourceName(value: string): string {
  return value.toLowerCase().replace(/[\s._-]+/g, "");
}

/**
 * Reads a repository's `sentinel.json`. Supports both the object and the
 * shorthand array form for Neon projects. Returns null when the file is not
 * valid JSON or declares nothing.
 */
export function parseSentinelMetadata(text: string): DeclaredResources | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const neonRaw = record.neon;
  const cloudflareRaw = record.cloudflare;

  let neonProjects: string[] = [];
  if (Array.isArray(neonRaw)) {
    neonProjects = cleanList(neonRaw);
  } else if (neonRaw && typeof neonRaw === "object") {
    neonProjects = cleanList((neonRaw as Record<string, unknown>).projects);
  }

  const cloudflare =
    cloudflareRaw && typeof cloudflareRaw === "object" && !Array.isArray(cloudflareRaw)
      ? (cloudflareRaw as Record<string, unknown>)
      : {};

  const declared: DeclaredResources = {
    neonProjects,
    workers: cleanList(cloudflare.workers),
    pages: cleanList(cloudflare.pages),
    r2: cleanList(cloudflare.r2),
    durableObjects: cleanList(cloudflare.durableObjects),
  };
  if (
    declared.neonProjects.length === 0 &&
    declared.workers.length === 0 &&
    declared.pages.length === 0 &&
    declared.r2.length === 0 &&
    declared.durableObjects.length === 0
  ) {
    return null;
  }
  return declared;
}

/**
 * Removes `//` and block comments from JSONC without touching string contents,
 * so values such as `https://example.com` survive intact.
 */
export function stripJsonComments(text: string): string {
  let output = "";
  let index = 0;
  let inString = false;
  let escaped = false;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
      index += 2;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

function stripTrailingCommas(text: string): string {
  return text.replace(/,(\s*[}\]])/g, "$1");
}

function parseQuotedArray(value: string): string[] {
  const matches = value.match(/"([^"]*)"/g) ?? [];
  return cleanList(matches.map((entry) => entry.slice(1, -1)));
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseWranglerJsonc(text: string): DeclaredResources | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripTrailingCommas(stripJsonComments(text)));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const config = parsed as Record<string, unknown>;
  const name = asString(config.name);
  const isPages = asString(config.pages_build_output_dir) != null;
  const declared = emptyDeclared();
  if (name) {
    if (isPages) declared.pages = [name];
    else declared.workers = [name];
  }
  if (Array.isArray(config.r2_buckets)) {
    declared.r2 = cleanList(
      config.r2_buckets.map((entry) =>
        entry && typeof entry === "object" ? asString((entry as Record<string, unknown>).bucket_name) : null,
      ),
    );
  }
  if (config.durable_objects && typeof config.durable_objects === "object") {
    const bindings = (config.durable_objects as Record<string, unknown>).bindings;
    if (Array.isArray(bindings)) {
      declared.durableObjects = cleanList(
        bindings.map((entry) =>
          entry && typeof entry === "object" ? asString((entry as Record<string, unknown>).class_name) : null,
        ),
      );
    }
  }
  if (Array.isArray(config.migrations)) {
    for (const migration of config.migrations) {
      if (!migration || typeof migration !== "object") continue;
      const record = migration as Record<string, unknown>;
      declared.durableObjects = cleanList([
        ...declared.durableObjects,
        ...cleanList(record.new_sqlite_classes),
        ...cleanList(record.new_classes),
      ]);
    }
  }
  return declared;
}

function parseWranglerToml(text: string): DeclaredResources {
  const declared = emptyDeclared();
  const name = /^\s*name\s*=\s*"([^"]*)"/m.exec(text);
  const pagesOutput = /^\s*pages_build_output_dir\s*=\s*"([^"]*)"/m.exec(text);
  const trimmedName = name?.[1]?.trim();
  if (trimmedName) {
    if (pagesOutput) declared.pages = [trimmedName];
    else declared.workers = [trimmedName];
  }
  declared.r2 = cleanList(
    Array.from(text.matchAll(/^\s*bucket_name\s*=\s*"([^"]*)"/gm)).map((match) => match[1]?.trim()),
  );
  declared.durableObjects = cleanList([
    ...Array.from(text.matchAll(/^\s*class_name\s*=\s*"([^"]*)"/gm)).map((match) => match[1]?.trim()),
    ...Array.from(text.matchAll(/^\s*new_sqlite_classes\s*=\s*\[([^\]]*)\]/gm)).flatMap((match) =>
      parseQuotedArray(match[1] ?? ""),
    ),
    ...Array.from(text.matchAll(/^\s*new_classes\s*=\s*\[([^\]]*)\]/gm)).flatMap((match) =>
      parseQuotedArray(match[1] ?? ""),
    ),
  ]);
  return declared;
}

/**
 * Parses `wrangler.jsonc` or `wrangler.toml`. A Pages project name is only
 * taken from `name` when `pages_build_output_dir` is present; otherwise `name`
 * is the Worker. Malformed input yields empty lists and never throws.
 */
export function parseWranglerConfig(text: string): DeclaredResources {
  try {
    const jsonc = parseWranglerJsonc(text);
    if (jsonc) return jsonc;
    return parseWranglerToml(text);
  } catch {
    return emptyDeclared();
  }
}

export function parsePackageName(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return asString((parsed as Record<string, unknown>).name);
  } catch {
    return null;
  }
}

function resourceKey(provider: string, type: string, name: string): string {
  return `${provider}|${type}|${normalizeResourceName(name)}`;
}

function resourceKeyOf(resource: InfrastructureResource): string {
  switch (resource.type) {
    case "worker":
      return resourceKey("cloudflare", "worker", resource.name);
    case "pages":
      return resourceKey("cloudflare", "pages", resource.name);
    case "r2":
      return resourceKey("cloudflare", "r2", resource.name);
    case "durable_object":
      return resourceKey("cloudflare", "durable_object", resource.name);
    default:
      return resourceKey(resource.provider, "project", resource.name);
  }
}

const DECLARED_KINDS: Array<{ list: keyof DeclaredResources; provider: string; type: string; label: string }> = [
  { list: "neonProjects", provider: "neon", type: "project", label: "Neon project" },
  { list: "workers", provider: "cloudflare", type: "worker", label: "Cloudflare Worker" },
  { list: "pages", provider: "cloudflare", type: "pages", label: "Cloudflare Pages project" },
  { list: "r2", provider: "cloudflare", type: "r2", label: "R2 bucket" },
  { list: "durableObjects", provider: "cloudflare", type: "durable_object", label: "Durable Object namespace" },
];

function describeFile(file: string | null, fallback: string): string {
  return file ?? fallback;
}

/**
 * Links resources to repositories using only explicit declarations.
 *
 * 1. `sentinel.json` declarations → confirmed (`metadata_file`).
 * 2. The repository's own wrangler config → confirmed (`config_file`).
 * 3. Identical repository/resource name → suggested (`naming`), never
 *    confirmed and always accompanied by a review warning.
 *
 * Resources no repository claims are returned unmatched; they are never
 * assigned by elimination.
 */
export function matchResources(input: MatchInput): MatchResult {
  const warnings: string[] = [];
  const warn = (message: string) => {
    if (!warnings.includes(message)) warnings.push(message);
  };
  const links: MatchResult["links"] = [];
  const byKey = new Map<string, InfrastructureResource[]>();
  for (const resource of input.resources) {
    const key = resourceKeyOf(resource);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(resource);
    else byKey.set(key, [resource]);
  }
  const linkedKeys = new Set<string>();
  const confirmedOwners = new Map<string, Set<string>>();

  for (const repository of input.repositories) {
    const declared = repository.declared;
    for (const kind of DECLARED_KINDS) {
      const names = declared[kind.list] ?? [];
      for (const name of names) {
        const key = resourceKey(kind.provider, kind.type, name);
        const matches = byKey.get(key) ?? [];
        if (matches.length === 0) {
          warn(`${repository.fullName} declares ${kind.label} "${name}" (${describeFile(repository.metadataFile ?? repository.configFile, "configuration")}) but the API returned no such resource.`);
          continue;
        }
        for (const resource of matches) {
          const owners = confirmedOwners.get(key) ?? new Set<string>();
          const previous = owners.values().next().value;
          if (previous && previous !== repository.fullName) {
            // Two repositories explicitly declare the same resource: both links
            // are real, but the shared ownership is worth surfacing.
            warn(`${kind.label} "${name}" is declared by both ${previous} and ${repository.fullName}.`);
          }
          owners.add(repository.fullName);
          confirmedOwners.set(key, owners);
          linkedKeys.add(key);
          const fromMetadata = repository.metadataFile != null;
          links.push({
            repositoryFullName: repository.fullName,
            link: {
              resource,
              confidence: "confirmed",
              method: fromMetadata ? "metadata_file" : "config_file",
              evidence: fromMetadata
                ? `${repository.metadataFile} declares ${kind.label.toLowerCase()} "${name}"`
                : `${describeFile(repository.configFile, "repository configuration")} declares ${kind.label.toLowerCase()} "${name}"`,
            },
          });
        }
      }
    }
  }

  const repositoriesByNormalized = new Map<string, string[]>();
  for (const repository of input.repositories) {
    const name = repository.fullName.split("/").pop() ?? repository.fullName;
    const normalized = normalizeResourceName(name);
    const bucket = repositoriesByNormalized.get(normalized);
    if (bucket) bucket.push(repository.fullName);
    else repositoriesByNormalized.set(normalized, [repository.fullName]);
  }

  for (const resource of input.resources) {
    const key = resourceKeyOf(resource);
    const owners = repositoriesByNormalized.get(normalizeResourceName(resource.name)) ?? [];
    const confirmed = confirmedOwners.get(key);
    for (const owner of owners) {
      if (confirmed && confirmed.size > 0) {
        if (!confirmed.has(owner)) {
          const first = confirmed.values().next().value;
          warn(`${resource.name} is already declared by ${first}; the name match with ${owner} was not linked.`);
        }
        continue;
      }
      links.push({
        repositoryFullName: owner,
        link: {
          resource,
          confidence: "suggested",
          method: "naming",
          evidence: `Name matches repository ${owner}; no sentinel.json or wrangler declaration was found, so this link needs review.`,
        },
      });
      warn(`${resource.name} is only matched to ${owner} by name. Add a sentinel.json declaration to confirm it.`);
    }
  }

  const linkedResourceIds = new Set(links.map((entry) => entry.link.resource.id));
  const unmatched = input.resources.filter((resource) => !linkedResourceIds.has(resource.id));

  for (const resource of unmatched) {
    const normalized = normalizeResourceName(resource.name);
    if (!normalized) continue;
    for (const known of input.knownRepositoryNames) {
      const normalizedKnown = normalizeResourceName(known.split("/").pop() ?? known);
      if (!normalizedKnown || normalizedKnown.length < 3) continue;
      if (normalized === normalizedKnown) continue;
      if (normalized.includes(normalizedKnown) || normalizedKnown.includes(normalized)) {
        warn(`${resource.name} resembles repository ${known} but no declaration links it. Review it manually.`);
        break;
      }
    }
  }

  return { links, unmatched, warnings };
}

/**
 * Loads a repository's declaration files. `sentinel.json` wins; otherwise the
 * wrangler configuration is used. `package.json` only ever contributes naming
 * (handled by the naming rule), never a confirmed resource.
 */
export function declaredFromSources(
  files: Record<string, string>,
  repositoryName: string,
): { declared: DeclaredResources; metadataFile: string | null; configFile: string | null } {
  const sentinelPath = ["sentinel.json", "docs/sentinel.json"].find((path) => files[path] != null);
  if (sentinelPath) {
    const parsed = parseSentinelMetadata(files[sentinelPath]);
    if (parsed) {
      const configPath = ["wrangler.jsonc", "wrangler.toml"].find((path) => files[path] != null) ?? null;
      // A sentinel.json declaration is authoritative, but the repository's own
      // wrangler file can confirm resources it did not repeat.
      const config = configPath ? parseWranglerConfig(files[configPath]) : emptyDeclared();
      return {
        declared: {
          neonProjects: cleanList([...parsed.neonProjects, ...config.neonProjects]),
          workers: cleanList([...parsed.workers, ...config.workers]),
          pages: cleanList([...parsed.pages, ...config.pages]),
          r2: cleanList([...parsed.r2, ...config.r2]),
          durableObjects: cleanList([...parsed.durableObjects, ...config.durableObjects]),
        },
        metadataFile: sentinelPath,
        configFile: configPath,
      };
    }
  }
  for (const configPath of ["wrangler.jsonc", "wrangler.toml"]) {
    const text = files[configPath];
    if (text == null) continue;
    return { declared: parseWranglerConfig(text), metadataFile: null, configFile: configPath };
  }
  // package.json is intentionally not a declaration source. Its `name` is at
  // most a naming signal, and naming matches are always suggestions.
  void parsePackageName(files["package.json"] ?? "");
  void repositoryName;
  return { declared: emptyDeclared(), metadataFile: null, configFile: null };
}
