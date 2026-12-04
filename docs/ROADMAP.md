# Sentinel — Implementation Roadmap

## Phase 0 — Foundation
- [x] Create the Sentinel GitHub repository.
- [x] Define product scope, security principles, and implementation phases.
- [x] Add the responsive Next.js + TypeScript application scaffold.
- [x] Establish type-checking, linting and test commands with CI coverage.
- [x] Add CI checks for pull requests and the main branch.

## Phase 1 — GitHub connection and inventory
- [ ] Register/configure a least-privilege GitHub App.
- [x] Implement a secure account connection flow (OAuth prototype; HttpOnly encrypted session).
- [ ] Let users select repositories rather than granting blanket access.
- [x] Import repository metadata, default branches, commits, PRs, issues, and workflow runs.
- [x] Build the global dashboard and per-project overview (MyPlatforms).
- [x] Record sync timestamps and show stale/unavailable data clearly, including per-source limitations.
- [x] Discover and parse each repository's plan, roadmap, specification, README, changelog and checklist documents.
- [x] Derive evidence-based planned/implemented/tested/deployed progress and per-feature states.

## Phase 2 — Build, deployment, and health monitoring
- [x] Display GitHub Actions workflow results and failure findings.
- [x] Ingest GitHub deployments and releases with their latest status.
- [ ] Add deployment provider integrations and URL inventory.
- [ ] Add configurable uptime and API health checks.
- [x] Add Neon/database connection status checks without exposing credentials.
- [x] Detect vulnerable dependencies from Dependabot alerts and major-version gaps from npm, with limitations when unreadable.
- [ ] Add environment-variable inventory (names and status only).
- [ ] Add webhook processing and scheduled background jobs (settings are stored; the Worker is not built).

## Phase 3 — Code quality and security
- [ ] Ingest CodeQL and Dependabot alerts.
- [ ] Integrate Semgrep and repository-native lint/type/test commands.
- [ ] Normalize findings into a consistent model.
- [ ] Add severity, evidence, remediation guidance, and verification state.
- [ ] Detect regressions and reopened findings.

## Phase 4 — Planner and feature verification
- [x] Add a repository-backed plan.md editor and plan commit workflow.
- [x] Create isolated plan-run branches and review pull requests.
- [x] Generate Cursor, ChatGPT, and Claude implementation handoff prompts.
- [ ] Add project goals, blueprints, milestones, and tasks.
- [ ] Add acceptance criteria and test references.
- [ ] Track implemented vs. tested vs. verified states.
- [ ] Link findings and commits to affected features.

## Phase 5 — Project knowledge and assistant
- [ ] Generate architecture and file-map summaries from repository evidence.
- [ ] Maintain decision records and known-issue documentation.
- [ ] Add evidence-linked project Q&A.
- [ ] Enforce secret redaction and prompt-injection boundaries.

## Phase 6 — Alerts, PWA, and release hardening
- [ ] Add configurable email/push/in-app notifications (preferences are stored; delivery is not implemented).
- [x] Add installable PWA behavior, offline shell, app shortcuts and responsive mobile layouts.
- [x] Add an Android Trusted Web Activity project and APK workflow; CI builds and uploads an installable debug APK (release signing still needs secrets).
- [ ] Add audit log, retention controls, and account/repository disconnect flows.
- [ ] Add backups, observability, rate limits, and abuse protection.
- [ ] Complete security review and production deployment checklist.

## MyPlatforms delivery (2026-12-04)

- [x] `/platforms` overview with health summary, critical/high findings and upcoming work.
- [x] `/projects/[owner]/[repo]` dashboard with the fourteen required sections.
- [x] Plan-document discovery, task parsing, evidence matching and four progress bars.
- [x] Findings engine and derived health with reasons.
- [x] Neon schema `0002_platforms.sql`, snapshot/finding/activity persistence and plan-change detection.
- [x] PWA service worker, manifest upgrades and install guidance.
- [x] Android TWA project, asset-links template and APK workflow.
- [ ] Live GitHub/Neon/deployment validation and APK build (need credentials, database, JDK and Android SDK).
- [ ] Scheduled monitoring with Cloudflare Queues and a scheduled Worker.

## Release gates

A phase is not considered complete until its acceptance tests pass, security implications are reviewed, and the feature is verified in a deployed environment. A checklist item marked implemented is not automatically considered tested or production-ready.
