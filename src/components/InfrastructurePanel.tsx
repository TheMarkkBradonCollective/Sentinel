import {
  AlertTriangle,
  ArrowUpRight,
  Boxes,
  CheckCircle2,
  Cloud,
  Database,
  FileJson,
  Github,
  HardDrive,
  Layers,
  MinusCircle,
  Server,
  ShieldAlert,
  type LucideIcon,
} from "lucide-react";
import { formatDateTime } from "@/components/platforms-ui";
import type {
  CloudflareResource,
  InfrastructureResource,
  NeonResource,
  ProviderConnection,
  ProviderLinkSummary,
  ProjectInfrastructure,
  ResourceLink,
} from "@/lib/integrations/types";

type ChipTone = "ok" | "warn" | "bad" | "neutral";

const PROVIDER_ICON: Record<"github" | "neon" | "cloudflare", LucideIcon> = {
  github: Github,
  neon: Database,
  cloudflare: Cloud,
};

function chip(tone: ChipTone, label: string) {
  return (
    <span className={`infra-chip infra-chip-${tone}`}>
      {tone === "ok" ? <CheckCircle2 size={11} /> : tone === "warn" ? <AlertTriangle size={11} /> : <MinusCircle size={11} />}
      {label}
    </span>
  );
}

function resourceKey(resource: InfrastructureResource): string {
  return `${resource.provider}:${resource.type}:${resource.id}`;
}

function resourceLabel(resource: InfrastructureResource): string {
  if (resource.provider === "neon") {
    if (resource.type === "project") return `Project · ${resource.name}`;
    if (resource.type === "branch") return `Branch · ${resource.name}`;
    return `Database · ${resource.name}`;
  }
  const types: Record<CloudflareResource["type"], string> = {
    worker: "Worker",
    pages: "Pages project",
    r2: "R2 bucket",
    durable_object: "Durable Object",
  };
  return `${types[resource.type]} · ${resource.name}`;
}

function resourceUrl(resource: InfrastructureResource): string | null {
  return resource.provider === "cloudflare" ? resource.url : null;
}

function resourceMeta(resource: InfrastructureResource): string {
  if (resource.provider === "neon") {
    const parts = [resource.projectName !== resource.name ? resource.projectName : resource.region, resource.database, resource.state];
    return parts.filter(Boolean).join(" · ");
  }
  return [resource.state, resource.modifiedAt ? `changed ${formatDateTime(resource.modifiedAt)}` : null].filter(Boolean).join(" · ");
}

function LinkRow({ link }: { link: ResourceLink }) {
  const resource = link.resource;
  const url = resourceUrl(resource);
  return (
    <li className="infra-resource">
      <span className="infra-resource-icon">
        {resource.provider === "neon" ? <Database size={13} /> : resource.type === "r2" ? <HardDrive size={13} /> : resource.type === "durable_object" ? <Layers size={13} /> : <Server size={13} />}
      </span>
      <div className="infra-resource-body">
        <div className="infra-resource-top">
          {url ? (
            <a href={url} target="_blank" rel="noreferrer">
              {resourceLabel(resource)} <ArrowUpRight size={11} />
            </a>
          ) : (
            <b>{resourceLabel(resource)}</b>
          )}
          {link.confidence === "confirmed" ? (
            <span className="infra-tag infra-tag-ok">confirmed</span>
          ) : (
            <span className="infra-tag infra-tag-warn">suggested — needs review</span>
          )}
        </div>
        <small className="infra-resource-meta">{resourceMeta(resource)}</small>
        {link.confidence === "confirmed" && <small className="infra-evidence">Evidence: {link.evidence}</small>}
      </div>
    </li>
  );
}

function linkSummaryState(summary: ProviderLinkSummary): { tone: ChipTone; label: string; detail: string } {
  if (summary.state === "provider_unavailable") {
    return { tone: "warn", label: "Provider unavailable", detail: summary.detail };
  }
  if (summary.state === "not_linked") {
    return { tone: "warn", label: "Not linked", detail: summary.detail };
  }
  const confirmed = summary.links.filter((link) => link.confidence === "confirmed").length;
  const suggested = summary.links.length - confirmed;
  if (confirmed === 0 && suggested > 0) {
    return { tone: "warn", label: "Needs review", detail: `${summary.links.length} name-based suggestion${summary.links.length === 1 ? "" : "s"} must be reviewed before it counts as linked.` };
  }
  return { tone: "ok", label: "Verified", detail: summary.detail };
}

function LinkSummaryRow({
  label,
  icon: Icon,
  summary,
  compact,
}: {
  label: string;
  icon: LucideIcon;
  summary: ProviderLinkSummary;
  compact: boolean;
}) {
  const state = linkSummaryState(summary);
  const links = compact ? summary.links.slice(0, 3) : summary.links;
  return (
    <div className="infra-row">
      <div className="infra-row-head">
        <span className="infra-row-icon"><Icon size={14} /></span>
        <b>{label}</b>
        {chip(state.tone, state.label)}
      </div>
      <p className="infra-row-detail">{state.detail}</p>
      {links.length > 0 && (
        <ul className="infra-resources">
          {links.map((link) => <LinkRow key={resourceKey(link.resource)} link={link} />)}
        </ul>
      )}
      {compact && summary.links.length > links.length && (
        <small className="infra-more">+{summary.links.length - links.length} more in the infrastructure view</small>
      )}
    </div>
  );
}

/**
 * The three foundational sources behind a project. A green state is only shown
 * when the provider answered and a repository explicitly claims the resource.
 */
export default function InfrastructurePanel({
  infrastructure,
  compact = false,
}: {
  infrastructure: ProjectInfrastructure;
  compact?: boolean;
}) {
  const githubVerified = infrastructure.github.state === "verified";
  const footer =
    infrastructure.verification === "complete"
      ? "All three sources verified"
      : infrastructure.verification === "partial"
        ? "GitHub verified · Neon and Cloudflare not fully verified"
        : "No provider verified";

  return (
    <section className={`infra-panel${compact ? " infra-panel-compact" : ""}`}>
      <header className="infra-panel-head">
        <div>
          <span className="infra-eyebrow">FIRST-PARTY INFRASTRUCTURE</span>
          <h2><Boxes size={15} /> Connected sources</h2>
        </div>
        <small className="infra-checked">Checked {formatDateTime(infrastructure.checkedAt)}</small>
      </header>

      <div className="infra-row">
        <div className="infra-row-head">
          <span className="infra-row-icon"><Github size={14} /></span>
          <b>GitHub</b>
          {githubVerified
            ? chip("ok", "Verified")
            : chip("warn", infrastructure.github.state === "unconfigured" ? "Not configured" : "Provider unavailable")}
        </div>
        <p className="infra-row-detail">{infrastructure.github.detail}</p>
      </div>

      <LinkSummaryRow label="Neon" icon={Database} summary={infrastructure.neon} compact={compact} />
      <LinkSummaryRow label="Cloudflare" icon={Cloud} summary={infrastructure.cloudflare} compact={compact} />

      <footer className={`infra-verified-foot ${infrastructure.verification === "complete" ? "ok" : "warn"}`}>
        {infrastructure.verification === "complete" ? <CheckCircle2 size={12} /> : <ShieldAlert size={12} />}
        {footer}
      </footer>
    </section>
  );
}

const CONNECTION_TONE: Record<ProviderConnection["state"], ChipTone> = {
  verified: "ok",
  unconfigured: "warn",
  unauthorized: "warn",
  rate_limited: "warn",
  error: "bad",
};

const CONNECTION_LABEL: Record<ProviderConnection["state"], string> = {
  verified: "Verified",
  unconfigured: "Not configured",
  unauthorized: "Credential rejected",
  rate_limited: "Rate limited",
  error: "Check failed",
};

/** Operator checklist for one provider: what answered, and exactly what is missing. */
export function ConnectionCard({ connection }: { connection: ProviderConnection }) {
  const Icon = PROVIDER_ICON[connection.provider];
  return (
    <article className="infra-connection">
      <header className="infra-connection-head">
        <span className="infra-connection-icon"><Icon size={16} /></span>
        <div>
          <b>{connection.label}</b>
          <small>{connection.account ?? "No account identified"}</small>
        </div>
        {chip(CONNECTION_TONE[connection.state], CONNECTION_LABEL[connection.state])}
      </header>
      <p className="infra-connection-detail">{connection.detail}</p>
      <div className="infra-connection-meta">
        <span>Checked {formatDateTime(connection.checkedAt)}</span>
        {connection.resourceCount != null && <span>{connection.resourceCount} resource{connection.resourceCount === 1 ? "" : "s"} returned</span>}
      </div>
      {connection.requirements.length > 0 && (
        <div className="infra-requirements">
          <h3>{connection.verified ? "Connection used" : "Required to connect"}</h3>
          <ul>
            {connection.requirements.map((requirement) => (
              <li key={requirement.env}>
                <div className="infra-req-top">
                  <code>{requirement.env}</code>
                  <a href={requirement.setupUrl} target="_blank" rel="noreferrer">
                    Open setup <ArrowUpRight size={11} />
                  </a>
                </div>
                <p>{requirement.purpose}</p>
                <small>{requirement.permissions}</small>
              </li>
            ))}
          </ul>
        </div>
      )}
      {connection.verified && connection.resourceCount === 0 && (
        <p className="infra-empty">The API answered, but returned no resources for this account. Verify that the credential can see them.</p>
      )}
    </article>
  );
}

const TYPE_ORDER: Array<InfrastructureResource["provider"]> = ["neon", "cloudflare"];

function typeLabel(resource: InfrastructureResource): string {
  if (resource.provider === "neon") return resource.type === "project" ? "Neon projects" : resource.type === "branch" ? "Neon branches" : "Neon databases";
  return resource.type === "worker" ? "Workers" : resource.type === "pages" ? "Pages projects" : resource.type === "r2" ? "R2 buckets" : "Durable Object namespaces";
}

function deploymentTone(status: string): ChipTone {
  if (/success|active|deployed|ready/i.test(status)) return "ok";
  if (/fail|error|cancel/i.test(status)) return "bad";
  return "neutral";
}

function ResourceRow({ resource, claims }: { resource: InfrastructureResource; claims: Array<{ repositoryFullName: string; link: ResourceLink }> }) {
  const url = resourceUrl(resource);
  const deployment = resource.provider === "cloudflare" ? resource.latestDeployment : null;
  return (
    <li className="infra-table-row">
      <div className="infra-table-name">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer">{resource.name} <ArrowUpRight size={11} /></a>
        ) : (
          <b>{resource.name}</b>
        )}
        <small>{resource.provider === "neon" ? (resource as NeonResource).projectName : resource.detail}</small>
      </div>
      <div className="infra-table-state">
        <span>{resource.state}</span>
        {deployment && (
          <span className={`infra-deploy infra-deploy-${deploymentTone(deployment.status)}`}>
            {deployment.status}
            {deployment.at ? ` · ${formatDateTime(deployment.at)}` : ""}
          </span>
        )}
      </div>
      <div className="infra-table-claims">
        {claims.length === 0 ? (
          <span className="infra-unclaimed">Unclaimed</span>
        ) : (
          claims.map(({ repositoryFullName, link }, index) => (
            <span key={`${repositoryFullName}-${link.confidence}-${index}`} className="infra-claim" title={link.evidence}>
              {repositoryFullName}
              <em className={link.confidence === "confirmed" ? "ok" : "warn"}>{link.confidence}</em>
            </span>
          ))
        )}
      </div>
    </li>
  );
}

/** Every discovered resource, grouped by provider and kind, with its claimants. */
export function ResourceTable({
  resources,
  links,
  title,
}: {
  resources: readonly InfrastructureResource[];
  links: ReadonlyArray<{ repositoryFullName: string; link: ResourceLink }>;
  title: string;
}) {
  const claimsFor = (resource: InfrastructureResource) =>
    links.filter((entry) => resourceKey(entry.link.resource) === resourceKey(resource));

  return (
    <section className="infra-table-block">
      <h2 className="infra-table-title">{title}</h2>
      {resources.length === 0 ? (
        <p className="infra-empty">
          No resources were discovered. A provider only returns resources when its credential is configured and the API answered during this check.
        </p>
      ) : (
        TYPE_ORDER.map((provider) => {
          const providerResources = resources.filter((resource) => resource.provider === provider);
          if (providerResources.length === 0) return null;
          const groups = [...new Set(providerResources.map((resource) => resource.type))];
          return groups.map((type) => {
            const group = providerResources.filter((resource) => resource.type === type);
            return (
              <div className="infra-table-group" key={`${provider}-${type}`}>
                <h3>{typeLabel(group[0])} <span>{group.length}</span></h3>
                <ul className="infra-table">
                  {group.map((resource) => (
                    <ResourceRow key={resourceKey(resource)} resource={resource} claims={claimsFor(resource)} />
                  ))}
                </ul>
              </div>
            );
          });
        })
      )}
    </section>
  );
}

/** Resources found in Neon or Cloudflare that no repository claims. Never auto-assigned. */
export function UnmatchedResources({ resources }: { resources: readonly InfrastructureResource[] }) {
  return (
    <section className="infra-unmatched">
      <header>
        <span className="infra-unmatched-icon"><AlertTriangle size={15} /></span>
        <div>
          <h2>Unmatched resources for review</h2>
          <p>
            These resources exist in Neon or Cloudflare, but no repository declares them. Sentinel does not guess an owner and does not
            count them toward any project&apos;s health.
          </p>
        </div>
        <span className="infra-unmatched-count">{resources.length}</span>
      </header>
      {resources.length === 0 ? (
        <p className="infra-empty">Every discovered resource is declared by a repository.</p>
      ) : (
        <ul className="infra-unmatched-list">
          {resources.map((resource) => (
            <li key={resourceKey(resource)}>
              <span className="infra-unmatched-provider">{resource.provider === "neon" ? <Database size={12} /> : <Cloud size={12} />}</span>
              <div>
                <b>{resourceLabel(resource)}</b>
                <small>{resource.provider === "neon" ? resource.projectName : resource.detail}</small>
              </div>
              <code>{resource.type}</code>
            </li>
          ))}
        </ul>
      )}
      <footer className="infra-unmatched-foot">
        <FileJson size={13} />
        <p>
          A project claims infrastructure by committing <code>sentinel.json</code> at its repository root, for example{" "}
          <code>{`{ "neon": { "projects": ["sentinel"] }, "cloudflare": { "workers": ["sentinel"], "r2": ["sentinel-files"] } }`}</code>.
          The repository&apos;s own <code>wrangler.jsonc</code> also declares its Worker, R2 buckets and Durable Objects.
        </p>
      </footer>
    </section>
  );
}
