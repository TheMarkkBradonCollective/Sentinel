import type { ApplicationConfig } from "@/lib/application/types";

/**
 * Reads an application's own declaration of how it is operated.
 *
 * Sentinel never assumes a website URL, an environment or a metrics endpoint.
 * Every value comes from `sentinel.json` (preferred), the repository's
 * `package.json` homepage, or a linked Cloudflare Pages project supplied by the
 * caller. Sources are recorded in `notes` so the dashboard can show them.
 */

function text(value: unknown, max = 2048): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

export function validHttpUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseJson(textValue: string | undefined): Record<string, unknown> | null {
  if (!textValue) return null;
  try {
    const parsed = JSON.parse(textValue) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function parseApplicationConfig(
  files: Record<string, string>,
  repositoryName: string,
  fallback: { pagesUrl?: string | null; version?: string | null } = {},
): ApplicationConfig {
  const notes: string[] = [];
  const sentinel = parseJson(files["sentinel.json"] ?? files["docs/sentinel.json"]);
  const application =
    sentinel?.application && typeof sentinel.application === "object" && !Array.isArray(sentinel.application)
      ? (sentinel.application as Record<string, unknown>)
      : {};

  let website =
    validHttpUrl(text(application.website)) ??
    validHttpUrl(text(application.url)) ??
    validHttpUrl(text(sentinel?.website));
  if (website) {
    notes.push("Website URL declared in sentinel.json.");
  } else if (fallback.pagesUrl) {
    website = validHttpUrl(fallback.pagesUrl);
    if (website) notes.push("Website URL taken from the linked Cloudflare Pages project; declare application.website to pin it.");
  } else {
    const pkg = parseJson(files["package.json"]);
    const homepage = validHttpUrl(text(pkg?.homepage));
    if (homepage) {
      website = homepage;
      notes.push("Website URL taken from package.json homepage; declare application.website to make it explicit.");
    }
  }

  const usersRaw = application.users;
  let users: ApplicationConfig["users"] = null;
  if (usersRaw && typeof usersRaw === "object" && !Array.isArray(usersRaw)) {
    const record = usersRaw as Record<string, unknown>;
    const endpoint = validHttpUrl(text(record.endpoint));
    const tokenEnv = text(record.tokenEnv, 100);
    if (endpoint && tokenEnv) {
      users = { endpoint, tokenEnv };
      notes.push(`User metrics endpoint declared in sentinel.json, authenticated with ${tokenEnv}.`);
    } else {
      notes.push("sentinel.json has an incomplete application.users block; it needs endpoint and tokenEnv.");
    }
  }

  const environment = text(application.environment, 32);
  if (environment) notes.push(`Environment declared in sentinel.json: ${environment}.`);

  return {
    website,
    apiHealthUrl: validHttpUrl(text(application.apiHealthUrl)),
    environment,
    version: text(application.version, 100) ?? fallback.version ?? null,
    users,
    neonProject: text(application.neonProject, 100),
    cloudflareZone: text(application.cloudflareZone, 200),
    androidApplicationId: text(application.androidApplicationId, 200),
    notes: [...notes, `Repository: ${repositoryName}.`],
  };
}
