# Sentinel application-metrics rollout readiness

Audit date: 2026-12-05 UTC

This document records the live integration audit and the isolated database migration test. It intentionally distinguishes account access available to the operator from credentials installed in the deployed Sentinel Worker.

## Verified account access

- GitHub: authenticated access to `TheMarkkBradonCollective`; Sentinel repository write permission is available.
- Neon: organization access is available; the Sentinel project is visible and its database can be queried through the connected Neon integration.
- Cloudflare: account access is available; the account API returned Worker, Pages, R2, Durable Object and zone inventory.

These checks do **not** mean the Sentinel Worker has its own provider credentials.

## Deployed Sentinel Worker bindings

The deployed `sentinel` Worker currently has these secret bindings:

- `DATABASE_URL`
- `GITHUB_CLIENT_ID`
- `GITHUB_CLIENT_SECRET`
- `SENTINEL_SESSION_SECRET`

The following required bindings were not present in the Worker secret inventory:

- `SENTINEL_GITHUB_TOKEN`
- `NEON_API_KEY`
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `MONITORING_CRON_SECRET`

No secret values were read, copied, or written during this audit. Application-specific metrics tokens are also not configured.

The scheduled GitHub monitoring workflow is gated on `MONITORING_CRON_SECRET`; without it, scheduled runs skip the monitoring request.

## Application metrics rollout

Before this PR, GitHub code search on the organization default branches returned no indexed matches for either `sentinel.json` or `/api/sentinel/metrics`. This PR adds the first self-declaration and a reference implementation for Sentinel itself:

- `sentinel.json` declares Sentinel's verified Worker name, Neon project and production website.
- `/api/sentinel/metrics` reports aggregate connected GitHub-account counts from Sentinel's own `github_accounts` table.
- The endpoint requires the `SENTINEL_METRICS_TOKEN` bearer secret and returns unavailable/error states rather than fabricated counts.
- DAU/WAU/MAU use the account `last_seen_at` timestamp; the response explains that this is the last account synchronization time, not a page-view or concurrent-session count.
- Guest counts and active sessions are omitted because Sentinel does not store those concepts.

The remaining applications still need their own schema-aware endpoint and unique token. Do not populate user counts from Cloudflare visitors, traffic, or estimates.

## Neon migration verification

The production/default Neon branch was observed in the `archived` state. Its `schema_migrations` table contained no recorded migration versions at audit time. No production schema changes were made.

A separate Neon branch named `sentinel-migration-test-0004` was created from the Sentinel project for an isolated test. The four repository migrations were applied there in one transaction:

- `0001_init`
- `0002_platforms`
- `0003_infrastructure`
- `0004_application_intelligence`

Verification on the test branch confirmed all four versions in `schema_migrations`, and all 24 expected public tables were present, including:

- `website_checks`
- `user_metric_samples`
- `database_usage_samples`
- `cloudflare_traffic_samples`
- `application_snapshots`
- `resource_mappings`
- `incident_events`

This validates the migration SQL against an isolated branch. It does not constitute a production migration or prove that the archived production branch has been upgraded.

## Remaining actions

1. Restore/activate the intended production Neon branch through the Neon console if that archived branch is the production target.
2. Confirm the production database backup/restore point and apply migrations using the repository's `npm run db:neon:apply` process.
3. Install Sentinel's central GitHub, Neon and Cloudflare credentials as Worker secrets.
4. Add `MONITORING_CRON_SECRET` to both the Sentinel Worker and Sentinel GitHub Actions repository secrets.
5. Add a `sentinel.json` declaration to each app only after its actual production website, database project and Cloudflare resources have been verified.
6. Implement each app's metrics route against its real authentication schema, then configure a unique per-app token in Sentinel.
7. Run a signed-in production verification pass and confirm actual samples are stored.

## Safety and accuracy

No production database migrations, Worker secret changes, or app deployments were performed during this audit. The metrics route was added to the PR but is not live until merged/deployed and `SENTINEL_METRICS_TOKEN` is configured. Missing metrics remain unavailable rather than being represented as zero or inferred values.
