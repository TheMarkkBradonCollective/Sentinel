# MyPlatforms — multi-project monitoring and project intelligence

MyPlatforms is the central section of Sentinel. It connects every repository visible to the signed-in GitHub account, reads each project's own planning documents, and reports what is actually happening: plan progress, implementation evidence, build and deployment state, dependency risk, and the work that is coming next.

Nothing in MyPlatforms is a hand-written status. Every value is derived at scan time from GitHub, the repository's own files, or the npm registry.

## Where it lives

| Surface | Path | What it shows |
|---|---|---|
| MyPlatforms overview | `/platforms` | All projects, health summary, top critical/high findings, upcoming work, monitoring configuration |
| Project dashboard | `/projects/[owner]/[repo]` | All 14 per-project sections: health, progress, completed/current/upcoming work, findings, commits, pull requests, builds, deployments, dependencies, docs, recorded history, monitoring |
| Sentinel home summary | `/` (MyPlatforms panel) | Live counts and the projects that currently need attention |
| API | `GET /api/platforms` | Aggregated scan (JSON) |
| API | `GET /api/projects/[owner]/[repo]/intelligence` | Deep scan for one project (JSON) |
| API | `GET`/`POST /api/monitoring/settings` | Stored interval and notification preferences |

Both APIs require the encrypted Sentinel session cookie and return `private, no-store` responses.

The deployed origin configured for the Android TWA is `https://sentinel.themarkkbrandoncollective.workers.dev`. Deploying this branch requires Cloudflare credentials and the four Worker secrets; the currently published Worker predates MyPlatforms.

## What is read from each repository

Sentinel discovers documents from the real file tree instead of assuming one filename:

| Kind | Filenames matched (case-insensitive, root or `docs/`) |
|---|---|
| Plan | `plan.md`, `PLAN.md` |
| Roadmap | `roadmap.md` |
| Product spec | `product_spec.md`, `PRODUCT_SPEC.md`, `product-spec.md`, `productspecification.md` |
| Checklist | `tasks.md`, `todo.md`, `checklist.md`, `implementation-plan.md`, `feature-plan.md`, `backlog.md` |
| README | `README`, `README.md`, `docs/README.md` |
| Changelog | `CHANGELOG.md`, `CHANGES.md`, `HISTORY.md`, `RELEASE_NOTES.md` |

Planning documents are read as text and parsed for Markdown checkboxes, headings (used as feature sections) and blocker markers ("waiting on", "blocked by", "requires credentials", "pending approval"). README, changelog and specification files are listed from the tree; on the deep project scan the README and changelog are also read.

Alongside the plans, every project scan reads:

- repository metadata, default branch, visibility, archive state, last push;
- up to 20 recent commits;
- open pull requests (Sentinel plan branches are detected by the `sentinel/plan-` prefix);
- open issues, including labels used to identify bug reports;
- GitHub Actions workflow runs and the number of workflow files in the tree;
- GitHub deployments with their latest status, and releases;
- Dependabot alerts (when the token is allowed to read them);
- `package.json` and the lockfile presence, plus the npm registry for a bounded outdated-dependency check;
- test-file presence and the lockfile/package manager.

## Evidence-based progress

A checkbox is a claim. Sentinel does not treat it as completion.

| Bar | Meaning | How it is computed |
|---|---|---|
| Planned | Declared plan completion | Checked / total checkbox items across the plan and roadmap documents |
| Implemented | Checked work with repository evidence | Checked items whose meaningful words appear in commit messages or repository file paths (2+ token matches, or one distinctive 8+ character token) |
| Tested | Work covered by a passing build | Implemented items only when the latest CI run passed **and** test files exist; otherwise zero with the reason shown |
| Deployed | Release readiness | 100% when a successful GitHub deployment or release exists **and** the latest CI run passed |

Each bar carries the basis text used to compute it. Feature rows use four states:

- **Completed + evidence** — checked and matched by commits/files;
- **Claimed, unverified** — checked but no matching evidence (surfaced as a `plan:unverified-claims` finding);
- **In progress** — unchecked but code evidence exists;
- **Not started** — unchecked and no evidence.

Additional readiness metrics: build readiness, testing, documentation coverage (README, plan, spec, changelog), dependency health, and open bugs including unverified claims.

This is a token-level heuristic, not AST or test-coverage analysis. It deliberately under-claims rather than over-claims, and the basis text says so.

## Findings and health

Findings are generated from observed facts, each with category, severity, detection time, evidence URL, commit or file when available, a recommendation and a resolution status.

| Finding | Severity | Source |
|---|---|---|
| CI failing on the default branch | Critical | Latest completed Actions run |
| Latest CI run failed on another branch | High | Actions |
| Deployment failed | High | Latest deployment status |
| Vulnerable dependency | Critical/high/medium/low | Dependabot advisory severity |
| Major-version dependency gap | Low | npm registry comparison |
| No lockfile | Low | File tree |
| Checked plan items without evidence | Medium | Plan parsing + commit/file evidence |
| No plan document | Medium | File tree |
| No README | Low | File tree |
| Open bug issues | Low/medium | Issue labels |
| Stale repository with open plan items | Low | Last push + plan |
| No CI workflow configured | Medium | `.github/workflows` |
| Repository archived | Low | GitHub metadata |

Health is derived, not assigned:

| Health | Rule |
|---|---|
| Failing | Any open critical finding |
| Needs attention | Any open high finding, archived repository, or medium findings when nothing else applies |
| Waiting on you | An open Sentinel plan pull request, a blocker marker in the plan, or an unavailable monitoring source |
| In development | Push within 21 days and plan work still open |
| Healthy | All plan items checked with evidence and no medium/high findings |
| Unknown | Sentinel could not read repository contents or history, or no plan exists to measure |

Open findings that disappear are marked `resolved` with `resolved_at` set instead of being deleted, so the record survives.

## Persistence (Neon)

Migration `0002_platforms.sql` adds:

- `project_snapshots` — latest derived health, counters and a JSON payload per repository;
- `project_documents` — every discovered document with its SHA, kind, task counts and read status;
- `project_findings` — findings with stable fingerprints, first/last seen and resolution timestamps;
- `project_activity` — deduplicated commits, pull requests, workflows, deployments, releases and plan-document changes;
- `monitoring_settings` — per-account interval and notification toggles.

Plan-document SHAs are compared with the previous scan; a changed plan writes a `plan_change` activity row and appears in the project dashboard's recorded history. All writes are best-effort: a missing or unreachable database never breaks a scan, and the UI states whether the snapshot was saved.

## Monitoring cadence

Scans run when MyPlatforms, a project dashboard, or the home summary panel is opened. Results are cached in memory for 90 seconds per worker isolate; `?fresh=1` forces a re-scan. The stored interval (5–1440 minutes) and notification preferences are ready for scheduled execution.

Infrastructure discovery runs as part of those scans and also through the authenticated `POST /api/monitoring/run`, which `.github/workflows/monitor.yml` calls every 15 minutes. That route uses the central organization credential and refuses to run without `MONITORING_CRON_SECRET` and `SENTINEL_GITHUB_TOKEN`; it never falls back to a signed-in user. See [INTEGRATIONS.md](./INTEGRATIONS.md).

**Not yet implemented:** Cloudflare Queues, a native Cloudflare Cron Trigger handler, and email/push delivery. Scheduled monitoring therefore depends on the GitHub Actions workflow, and no notification is sent. This is a real limitation, not a placeholder claim.

## GitHub permissions

The signed-in experience uses GitHub OAuth with `repo` scope, because it also creates plan branches and pull requests. Monitoring itself is read-only.

Organization-wide discovery and scheduled runs use the separate central `SENTINEL_GITHUB_TOKEN` (fine-grained PAT or GitHub App installation token) described in [INTEGRATIONS.md](./INTEGRATIONS.md). Without it, scans fall back to the personal session and the Infrastructure page reports the GitHub connection as unconfigured.

Dependabot alerts require the `security_events` permission. With the current OAuth scope they are frequently unavailable, and Sentinel reports that as a monitoring limitation rather than assuming there are no vulnerabilities.

## Verification

`npm test` covers plan parsing, task de-duplication, evidence evaluation, the four progress bars, findings, health rules, document-name matching, dependency version rules and platform summaries. `npm run typecheck`, `npm run lint` and `npm run build` pass.

GitHub connectivity, Neon persistence and a deployed Worker were **not** exercised in the build environment because no GitHub OAuth credentials, Neon database or Cloudflare account were available. Those remain operator steps; see `docs/NEON-MIGRATION.md` and the README.

### Deployment limits

A full scan makes roughly 10–15 GitHub subrequests per repository. On the Workers free plan the limit is 50 subrequests per invocation, so accounts with more than about 4 repositories need Workers Paid (1,000 subrequests) or the planned Queues-based scanner. The current implementation is therefore correct but not free-tier scalable; this is recorded rather than hidden.

Outdated dependency checks read only the first five production dependencies from `package.json` against the npm registry and only detect major-version gaps as findings. Private registries and non-JavaScript ecosystems are not scanned.

## Android

`android/` contains a Trusted Web Activity project and `.github/workflows/android.yml` builds an APK in CI. See `docs/ANDROID.md`. CI has built and uploaded an installable **debug** APK (run 47435225137); no release APK exists yet, and the release fingerprint in `public/.well-known/assetlinks.json` must be replaced after signing.
