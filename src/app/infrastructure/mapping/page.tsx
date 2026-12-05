import Link from "next/link";
import { AlertTriangle, ArrowLeft, ArrowUpRight, Boxes, GitBranch, Github, Layers, RefreshCw } from "lucide-react";
import MappingForm from "@/components/MappingForm";
import { formatDateTime } from "@/components/platforms-ui";
import { readSession } from "@/lib/session";
import { discoverInfrastructure } from "@/lib/integrations/discover";
import { databaseConfigured } from "@/lib/db/client";
import { listManualMappings } from "@/lib/application/store";
import type { InfrastructureDiscovery } from "@/lib/integrations/types";
import "@/app/mapping.css";

export const dynamic = "force-dynamic";

/**
 * Administrative mapping screen.
 *
 * Automatic links come only from repository declarations. This screen records a
 * human decision for a discovered resource that no declaration claims, and shows
 * exactly what is already matched so a mapping is never made blind.
 */
export default async function MappingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const fresh = params.fresh === "1";
  const session = await readSession();

  if (!session) {
    return (
      <main className="pf-page">
        <header className="pf-topbar"><Link href="/" className="pf-back"><ArrowLeft size={15} /> Command center</Link></header>
        <section className="pf-empty">
          <Github size={26} />
          <h1>Connect GitHub to manage mappings</h1>
          <p>Mapping resources requires a signed-in operator; every change is recorded against the Sentinel database.</p>
          <a className="pf-primary" href="/api/auth/login">Connect GitHub</a>
        </section>
      </main>
    );
  }

  let discovery: InfrastructureDiscovery | null = null;
  let discoveryError = "";
  try {
    discovery = (await discoverInfrastructure({ session, trigger: "manual", fresh })).discovery;
  } catch (error) {
    discoveryError = error instanceof Error ? error.message : "Infrastructure discovery failed.";
  }
  const [mappings, databaseReady] = await Promise.all([listManualMappings(), databaseConfigured()]);

  const discoveredRepositories = discovery?.repositories.map((repository) => repository.fullName) ?? [];
  const linkedRepositories = discovery ? [...new Set(discovery.links.map((entry) => entry.repositoryFullName))] : [];
  const mappingRepositories = mappings.map((mapping) => mapping.repositoryFullName);
  const repositories = [...new Set([...discoveredRepositories, ...linkedRepositories, ...mappingRepositories])].sort((a, b) => a.localeCompare(b));

  const linksFor = (fullName: string) =>
    (discovery?.links ?? []).filter((entry) => entry.repositoryFullName.toLowerCase() === fullName.toLowerCase());

  return (
    <main className="pf-page map-page">
      <header className="pf-topbar">
        <Link href="/infrastructure" className="pf-back"><ArrowLeft size={15} /> Infrastructure</Link>
        <div className="pf-topbar-actions">
          <Link href="/platforms" className="pf-ghost"><Boxes size={14} /> MyPlatforms</Link>
          <a href={fresh ? "/infrastructure/mapping" : "/infrastructure/mapping?fresh=1"} className="pf-ghost">
            <RefreshCw size={14} /> {fresh ? "Cached discovery" : "Re-run discovery"}
          </a>
        </div>
      </header>

      <section className="pf-heading">
        <div>
          <div className="pf-eyebrow"><span className="pulse" /> RESOURCE MAPPING</div>
          <h1>Link resources to applications</h1>
          <p>
            Automatic links come only from <code>sentinel.json</code> and each repository&apos;s <code>wrangler</code> configuration. When a resource
            cannot be matched that way, confirm it here. Sentinel never assigns an unmatched resource on its own.
          </p>
        </div>
        <div className="pf-scan-note">
          <Layers size={14} /> {discovery ? `Discovery ${formatDateTime(discovery.capturedAt)}` : "No discovery result"}
          <span>{repositories.length} repositories · {mappings.length} manual mappings</span>
        </div>
      </section>

      {discoveryError && (
        <div className="pf-banner pf-banner-error"><AlertTriangle size={16} /> {discoveryError} Manual mappings already stored are still listed below.</div>
      )}

      <section className="pf-panel">
        <div className="pf-panel-head">
          <h2><GitBranch size={16} /> Current automatic links</h2>
          <span>{discovery?.links.filter((entry) => entry.link.confidence === "confirmed").length ?? 0} confirmed · {discovery?.links.filter((entry) => entry.link.confidence === "suggested").length ?? 0} suggested</span>
        </div>
        {discovery && discovery.repositories.length > 0 ? (
          <ul className="map-repo-list">
            {discovery.repositories.map((repository) => {
              const links = linksFor(repository.fullName);
              return (
                <li key={repository.fullName}>
                  <div className="map-repo-head">
                    <b>{repository.fullName}</b>
                    <span>
                      {repository.metadataFile ?? repository.configFile ?? "no declaration file"}
                    </span>
                  </div>
                  <div className="map-repo-declared">
                    <span>Neon: {repository.declared.neonProjects.join(", ") || "—"}</span>
                    <span>Workers: {repository.declared.workers.join(", ") || "—"}</span>
                    <span>Pages: {repository.declared.pages.join(", ") || "—"}</span>
                    <span>R2: {repository.declared.r2.join(", ") || "—"}</span>
                    <span>Durable Objects: {repository.declared.durableObjects.join(", ") || "—"}</span>
                  </div>
                  {links.length === 0 ? (
                    <small className="map-repo-empty">No confirmed or suggested resource links. Use the form below to map a discovered resource.</small>
                  ) : (
                    <ul className="map-repo-links">
                      {links.map((entry) => (
                        <li key={`${entry.link.resource.provider}-${entry.link.resource.type}-${entry.link.resource.id}`}>
                          <span className={`map-tag ${entry.link.confidence}`}>{entry.link.confidence}</span>
                          <b>{entry.link.resource.name}</b>
                          <small>{entry.link.resource.provider} {entry.link.resource.type} · {entry.link.evidence}</small>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="pf-muted">
            No repository declarations were read in this pass. Provide <code>SENTINEL_GITHUB_TOKEN</code> or sign in with access to the repositories,
            then run discovery again.
          </p>
        )}
      </section>

      <MappingForm
        repositories={repositories}
        resources={discovery?.resources ?? []}
        mappings={mappings}
        databaseReady={databaseReady}
      />

      <section className="pf-panel">
        <div className="pf-panel-head"><h2><AlertTriangle size={16} /> Unmatched resources</h2><span>{discovery?.unmatched.length ?? 0} awaiting review</span></div>
        {!discovery || discovery.unmatched.length === 0 ? (
          <p className="pf-muted">Every discovered resource is either declared by a repository or already mapped manually.</p>
        ) : (
          <ul className="map-unmatched">
            {discovery.unmatched.slice(0, 40).map((resource) => (
              <li key={`${resource.provider}-${resource.type}-${resource.id}`}>
                <b>{resource.name}</b>
                <small>{resource.provider} {resource.type} · {resource.id}</small>
              </li>
            ))}
          </ul>
        )}
        <p className="pf-muted">
          Mapping a resource here is a human decision. It is stored in <code>resource_mappings</code> and treated as confirmed on the next discovery
          pass. A name that merely resembles a repository is never converted into a mapping automatically.
        </p>
      </section>

      <div className="pf-detail-actions">
        <Link href="/infrastructure" className="pf-primary"><Layers size={14} /> Infrastructure overview</Link>
        <a href="https://console.neon.tech" target="_blank" rel="noreferrer" className="pf-ghost">Neon console <ArrowUpRight size={12} /></a>
        <a href="https://dash.cloudflare.com" target="_blank" rel="noreferrer" className="pf-ghost">Cloudflare dashboard <ArrowUpRight size={12} /></a>
      </div>
      <footer className="pf-footer">SENTINEL · RESOURCE MAPPING · CONFIRMED BY A HUMAN, RECORDED IN NEON</footer>
    </main>
  );
}
