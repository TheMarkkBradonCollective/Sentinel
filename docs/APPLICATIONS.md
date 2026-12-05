# Application intelligence

Every software box on the MyPlatforms shelf opens a complete application control center. The dashboard is built from live sources only; anything Sentinel cannot see is shown as unavailable with the instrumentation or permission that is missing.

## Sources

| Section | Source | Notes |
|---|---|---|
| Website | Sentinel's own HTTPS check + stored checks in Neon | Real status, response time, uptime windows and response history. No synthetic monitoring. |
| Deployment / version | Cloudflare deployment records, GitHub releases, `application.version` | Worker deployments are reported as records, not build verdicts; Pages exposes deployment status. |
| Domain / DNS / SSL | Cloudflare zones, DNS records and certificate packs | Only when `CLOUDFLARE_API_TOKEN` can read the zone. |
| Framework / PWA | Repository `package.json` and file tree | Detection, not a resolved runtime version. |
| Android | Repository `android/` project and GitHub releases | Application id from `build.gradle`; APK/AAB assets when listed. |
| Users | The application's own metrics endpoint | Never derived from traffic. See the contract below. |
| Database | Neon management API | Project, branches, compute state, storage, failed operations. Metrics Neon does not expose are marked unavailable. |
| Cloudflare | REST (zones, DNS, TLS, R2 inventory, queues) + GraphQL (traffic, security, Worker errors) | Missing GraphQL permission or dataset is reported, never as `0`. |
| GitHub | Existing MyPlatforms scan | Commits, PRs, issues, workflows, releases, dependencies, Dependabot alerts, plan documents. |
| API | Declared `application.apiHealthUrl` | Real timed GET. |

## Declaring an application

Add an `application` block to the repository's `sentinel.json`:

```json
{
  "neon": { "projects": ["loftlife"] },
  "cloudflare": { "workers": ["loftlife"], "r2": ["loftlife-uploads"] },
  "application": {
    "website": "https://loftlife.com",
    "apiHealthUrl": "https://loftlife.com/api/health",
    "environment": "production",
    "version": "2026.12.1",
    "neonProject": "loftlife",
    "cloudflareZone": "loftlife.com",
    "androidApplicationId": "com.themarkkbrandon.loftlife",
    "users": {
      "endpoint": "https://loftlife.com/api/sentinel/metrics",
      "tokenEnv": "LOFTLIFE_METRICS_TOKEN"
    }
  }
}
```

`tokenEnv` is the name of a **Worker secret** on Sentinel, not the token itself. The same block is what links the application to its Neon project and Cloudflare zone; name collisions alone never link infrastructure.

## User metrics contract

The application exposes `GET <users.endpoint>` with `Authorization: Bearer <token from tokenEnv>`, reading its own authentication or user database. Sentinel accepts:

```json
{
  "registeredUsers": 1284,
  "activeUsers": 302,
  "newRegistrations": 17,
  "dau": 96,
  "wau": 241,
  "mau": 512,
  "activeSessions": 23,
  "guests": 4,
  "growth": [{ "date": "2026-12-01", "registered": 1267, "active": 290 }],
  "generatedAt": "2026-12-05T09:00:00.000Z",
  "definitions": "Registered = auth.users rows; active = signed in within 30 days."
}
```

Rules enforced by Sentinel:

- only finite, non-negative integers are accepted; strings, negatives and NaN are rejected and reported per field;
- absent fields become `unavailable` and name the missing field — Sentinel does not fill them;
- 401/403 is `permission_denied`, 404 is `not_instrumented`, other failures are `failed`;
- the endpoint is never called without the token;
- no traffic, page-view or Cloudflare visitor number is ever used as a user count;
- growth is capped at 365 points and sorted by date.

Recommended implementation: one server route in each application that runs `SELECT count(*) …` (and the active-user queries) against its own database, guarded by the bearer token, returning the JSON above. Sentinel stores only the aggregate sample, never per-user rows.

## Health model

`computeApplicationHealth` combines eight subsystems: website, users, database, Cloudflare, GitHub, API, security and deployment. Overall status is the worst verified subsystem:

- `down` — a verified subsystem is down (website unreachable, critical repository failure);
- `degraded` — a verified subsystem is failing or warning (failed Neon operation, failed deployment, paused zone, high finding);
- `healthy` — every verified subsystem is healthy;
- `unknown` — nothing could be verified.

Uninstrumented sources are `unknown`, never `healthy` and never `down`; the Overview states how many subsystems were verified. A healthy website therefore cannot mask a failing database.

## History and timestamps

Each dashboard scan writes a website check, a user sample (only when available), a database storage sample, a Cloudflare traffic sample, an application snapshot and any subsystem incident transitions to Neon. The dashboard labels the time each value was collected and does not call anything real-time: checks run when the page opens and on the scheduled workflow.

## Manual mapping

`/infrastructure/mapping` records an operator-confirmed link between a repository and a discovered Neon/Cloudflare resource. These are stored in `resource_mappings` and merged into discovery as confirmed links with method `manual`. Automatic links still come only from `sentinel.json` and wrangler declarations; suggested name matches remain suggestions.

## Unsupported or unavailable metrics

These are deliberately shown as unavailable rather than estimated:

| Metric | Why |
|---|---|
| Active DB connections / connection limit | Neon's management API does not expose live connection counts. Instrument with `pg_stat_activity` or database metrics. |
| Compute utilisation | Needs a Neon compute metrics export or the application's own instrumentation. |
| Query performance / slow queries | Needs `pg_stat_statements` or an APM; Sentinel does not run arbitrary SQL. |
| Applied migration count | Requires a read-only query against the application database, which Sentinel does not perform. |
| R2 storage bytes / object count | The REST inventory does not return usage; needs the analytics GraphQL dataset and permission. |
| WAF rule activity | `firewallEventsAdaptive` cannot attribute events to WAF rules without a rule dimension or Logpush. |
| Worker build success/failure | Cloudflare returns deployment records, not build verdicts. Pages deployment status and Worker invocation errors are used instead. |

## Verification status

Typecheck, lint, build and the new collector/health tests pass. **No live Neon, Cloudflare, website or user-metrics endpoint has been exercised**: there is no Neon API key, Cloudflare token or application metrics endpoint configured in this environment, and no database to store history. Until those exist the dashboard shows unconfigured/uninstrumented states, which is the intended behaviour rather than a simulated success.
