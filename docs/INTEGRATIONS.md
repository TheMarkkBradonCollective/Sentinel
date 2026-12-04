# First-party infrastructure integrations

Sentinel is an internal command center for TheMarkkBradonCollective's own stack. It is not a multi-tenant integration dashboard: there is one GitHub organization, one Neon account and one Cloudflare account, configured centrally. Users do not connect services per project.

Everything shown in MyPlatforms is either returned by one of those APIs, read from the repository's own files, or explicitly marked as missing.

## Where the code lives

| Module | Responsibility |
|---|---|
| `src/lib/integrations/credentials.ts` | Reads the central credentials from the Worker environment and states exactly which env name, permission and setup page is required for each provider. |
| `src/lib/integrations/github.ts` | Organization-level GitHub connection: token verification, repository listing, raw file reads. |
| `src/lib/integrations/neon.ts` | Neon API client: projects, branches, databases, endpoints, recent operations. |
| `src/lib/integrations/cloudflare.ts` | Cloudflare API client: Workers, Pages, R2, Durable Object namespaces, latest deployments. |
| `src/lib/integrations/metadata.ts` | Declaration parsing (`sentinel.json`, `wrangler.jsonc`, `wrangler.toml`) and resource-to-project matching. |
| `src/lib/integrations/discover.ts` | One discovery pass: three provider checks, declaration reads, matching, persistence. |
| `src/lib/integrations/project.ts` | The per-project infrastructure view and the infrastructure findings it can raise. |
| `src/lib/integrations/store.ts` | Snapshot, link and append-only observation history in Neon. |

## Credentials

These are Worker secrets (and local `.dev.vars` values). They are never sent to the browser, never stored in the database and never included in API responses.

| Variable | Purpose | Required permission |
|---|---|---|
| `SENTINEL_GITHUB_TOKEN` | Organization-wide GitHub access, including scheduled runs with no user session | Fine-grained PAT or GitHub App installation token for the organization: Metadata, Contents, Pull requests, Issues, Actions, Deployments, Dependabot alerts — read |
| `SENTINEL_GITHUB_ORG` | Organization to discover (defaults to `TheMarkkBradonCollective`) | Organization slug |
| `NEON_API_KEY` | Neon project discovery and operation history | Organization API key, read |
| `CLOUDFLARE_API_TOKEN` | Workers, Pages, R2, Durable Objects and their deployments | Workers Scripts:Read, Cloudflare Pages:Read, Workers R2 Storage:Read, Account Settings:Read |
| `CLOUDFLARE_ACCOUNT_ID` | The account that owns those resources | Account ID |
| `MONITORING_CRON_SECRET` | Authenticates `POST /api/monitoring/run` | Long random value, also stored as a GitHub Actions secret |

`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `SENTINEL_SESSION_SECRET` remain required for the per-user sign-in that gates the UI. They are not the integration credential.

When a credential is absent, `/api/infrastructure` and the Infrastructure page return `state: "unconfigured"` with the exact env names and permissions above. Sentinel never substitutes a stored session or an assumed value for a missing central credential, and scheduled monitoring refuses to run without `SENTINEL_GITHUB_TOKEN`.

## Project discovery

1. The central GitHub token lists the organization's repositories (up to 300, three pages).
2. For the first 30 repositories, Sentinel reads `sentinel.json`, `wrangler.jsonc` and `wrangler.toml` from the default branch.
3. Neon is queried for projects, branches, databases and endpoints; Cloudflare for Worker scripts, Pages projects, R2 buckets, Durable Object namespaces and each resource's latest deployment.
4. Resources are matched to repositories using only explicit declarations.

## How a resource is linked

| Confidence | Method | Source |
|---|---|---|
| `confirmed` | `metadata_file` | A repository's `sentinel.json` names the resource |
| `confirmed` | `config_file` | The repository's own `wrangler.jsonc`/`wrangler.toml` declares the Worker, Pages project, R2 bucket or Durable Object class |
| `suggested` | `naming` | The resource name equals the repository name |

`suggested` links are shown for review and **never** affect project health. A resource no repository declares is listed under **Unmatched resources**; Sentinel does not assign it by elimination.

### `sentinel.json`

Commit this at the repository root (or `docs/sentinel.json`) to claim infrastructure explicitly:

```json
{
  "neon": { "projects": ["sentinel"] },
  "cloudflare": {
    "workers": ["sentinel"],
    "pages": [],
    "r2": ["sentinel-files"],
    "durableObjects": ["Rooms"]
  }
}
```

The shorthand `"neon": ["sentinel"]` is also accepted. Unknown keys are ignored. `wrangler.jsonc` alone is enough for a Worker, its R2 buckets and its Durable Object classes; `wrangler.toml` is parsed too.

Names that do not exist in the provider produce a warning ("declares … but the API returned no such resource") instead of a silent link.

## Combined health

`ProjectIntelligence.infrastructure` carries three source summaries plus a verification level:

- **complete** — all three providers verified this pass and the project has a confirmed Neon *and* a confirmed Cloudflare link;
- **partial** — GitHub is verified but the other sources are missing, unverified or only suggested;
- **unavailable** — GitHub itself could not be read.

Infrastructure findings are raised only from confirmed links:

| Observation | Severity | Category |
|---|---|---|
| Latest Cloudflare deployment for a linked Worker/Pages project reports failure | High | `infrastructure` |
| Neon reports a failed operation for a linked project | High | `infrastructure` |

Neither claims a cause: the finding links to the deployment or asks the operator to inspect Neon's failed operation. When verification is `partial`, the project page shows that health reflects GitHub only.

## Monitoring and history

`POST /api/monitoring/run` is the scheduled entry point. It requires `Authorization: Bearer $MONITORING_CRON_SECRET` and the central GitHub credential; it never falls back to a user session. `.github/workflows/monitor.yml` calls it every 15 minutes and skips cleanly while the secret is unset.

Each run stores, in Neon:

- `infrastructure_connections` — the last verified state per provider;
- `infrastructure_resources` — first seen / last seen for every resource;
- `project_infrastructure_links` — confirmed and suggested links with their evidence;
- `infrastructure_observations` — append-only state/detail history per resource (rows are added only when state or detail changed);
- `monitoring_runs` — one row per run with provider states and counts.

Apply `db/migrations/0003_infrastructure.sql` with `NEON_DATABASE_URL_UNPOOLED=… npm run db:neon:apply`.

## Verification status of this implementation

`npm test` covers declaration parsing (JSONC with comments and URLs, TOML), matching confidence rules, unmatched resources, provider failure mapping and unconfigured-provider behaviour. Typecheck, lint and the production build pass.

**Not verified in the build environment:** no GitHub organization token, Neon API key or Cloudflare API token was available, so no live API call to Neon or Cloudflare has been exercised, no real resource has been linked, and the migration has not been executed against a database. The Infrastructure page will therefore show `unconfigured` for all three providers until those secrets exist. This is the intended honest state, not a finished connection.
