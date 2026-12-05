import Link from "next/link";
import { Activity, AlertTriangle, ArrowLeft, ArrowUpRight, Boxes, Cloud, Database, Github, RefreshCw, ShieldCheck } from "lucide-react";
import { ConnectionCard, ResourceTable, UnmatchedResources } from "@/components/InfrastructurePanel";
import { formatDateTime } from "@/components/platforms-ui";
import { readSession } from "@/lib/session";
import { discoverInfrastructure } from "@/lib/integrations/discover";
import { readInfrastructureRun } from "@/lib/integrations/store";
import { readCentralCredentials, credentialsPresent } from "@/lib/integrations/credentials";

export const dynamic = "force-dynamic";

/**
 * Operator view of the three hard-wired integrations: what answered, what was
 * discovered, what is linked by declaration, and what still needs review.
 */
export default async function InfrastructurePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const fresh = params.fresh === "1";
  const session = await readSession();

  if (!session) {
    return (
      <main className="pf-page">
        <header className="pf-topbar"><Link href="/" className="pf-back"><ArrowLeft size={15} /> Command center</Link></header>
        <section className="pf-empty">
          <Github size={26} />
          <h1>Connect GitHub to inspect infrastructure</h1>
          <p>Sentinel verifies its GitHub, Neon and Cloudflare connections server-side and only reports what those APIs return.</p>
          <a className="pf-primary" href="/api/auth/login">Connect GitHub</a>
        </section>
      </main>
    );
  }

  let outcome: Awaited<ReturnType<typeof discoverInfrastructure>> | null = null;
  let error = "";
  try {
    outcome = await discoverInfrastructure({ session, trigger: "manual", fresh });
  } catch (err) {
    error = err instanceof Error ? err.message : "Infrastructure discovery failed.";
  }
  const runs = await readInfrastructureRun(8);
  const presence = credentialsPresent(readCentralCredentials());
  const discovery = outcome?.discovery;
  const connections = discovery?.connections ?? [];
  const verified = connections.filter((connection) => connection.verified).length;
  const confirmedLinks = discovery?.links.filter((entry) => entry.link.confidence === "confirmed") ?? [];
  const suggestions = discovery?.links.filter((entry) => entry.link.confidence === "suggested") ?? [];

  return (
    <main className="pf-page infra-page">
      <header className="pf-topbar">
        <Link href="/" className="pf-back"><ArrowLeft size={15} /> Command center</Link>
        <div className="pf-topbar-actions">
          <Link href="/platforms" className="pf-ghost"><Boxes size={14} /> MyPlatforms</Link>
          <Link href="/infrastructure/mapping" className="pf-ghost"><Database size={14} /> Mapping</Link>
          <a href={fresh ? "/infrastructure" : "/infrastructure?fresh=1"} className="pf-ghost"><RefreshCw size={14} /> {fresh ? "Cached check" : "Check connections"}</a>
          <a href="/api/infrastructure" className="pf-ghost"><ShieldCheck size={14} /> JSON</a>
        </div>
      </header>

      <section className="pf-heading">
        <div>
          <div className="pf-eyebrow"><span className="pulse" /> FIRST-PARTY INFRASTRUCTURE</div>
          <h1>Connections and discovery</h1>
          <p>
            Sentinel is wired to TheMarkkBradonCollective on GitHub, its Neon account and its Cloudflare account. This page shows the result of the
            live check, every resource those APIs returned, and which repositories claim them.
          </p>
        </div>
        <div className="pf-scan-note">
          <Activity size={14} /> {discovery ? `Checked ${formatDateTime(discovery.capturedAt)}` : "No check completed"}
          <span>{verified}/3 providers verified</span>
        </div>
      </section>

      {error && <div className="pf-banner pf-banner-error"><AlertTriangle size={16} /> {error}</div>}

      <section className="infra-stat-grid">
        <article><span>PROVIDERS VERIFIED</span><b className={verified === 3 ? "ok" : "warn"}>{verified}/3</b><small>GitHub · Neon · Cloudflare</small></article>
        <article><span>DISCOVERED WINDOWS</span><b>{presence.github ? "Central" : "Session"}</b><small>{presence.neon && presence.cloudflare ? "Neon and Cloudflare credentials present" : "Some provider credentials are missing"}</small></article>
        <article><span>RESOURCES</span><b>{discovery?.resources.length ?? 0}</b><small>{discovery?.unmatched.length ?? 0} unmatched</small></article>
        <article><span>CONFIRMED LINKS</span><b>{confirmedLinks.length}</b><small>{suggestions.length} name-only suggestions</small></article>
      </section>

      <div className="pf-section-head">
        <h2>Provider connections</h2>
        <span>Each card states exactly what the API answered, or what must be configured</span>
      </div>
      <section className="infra-connection-grid">
        {connections.length === 0 ? (
          <p className="pf-muted">No provider check ran. Reload the page to run one.</p>
        ) : (
          connections.map((connection) => <ConnectionCard key={connection.provider} connection={connection} />)
        )}
      </section>

      {discovery && discovery.warnings.length > 0 && (
        <section className="pf-panel">
          <div className="pf-panel-head"><h2><AlertTriangle size={16} /> Discovery warnings</h2><span>{discovery.warnings.length}</span></div>
          <ul className="pf-link-list">
            {discovery.warnings.map((warning) => <li key={warning}><span>{warning}</span></li>)}
          </ul>
        </section>
      )}

      <section className="pf-panel">
        <div className="pf-panel-head">
          <h2><Database size={16} /> <Cloud size={16} /> Discovered resources</h2>
          <span>{confirmedLinks.length} confirmed links · {suggestions.length} suggestions</span>
        </div>
        <p className="pf-muted">
          A <b>confirmed</b> link comes from the repository&apos;s own <code>sentinel.json</code> or <code>wrangler</code> configuration. A{" "}
          <b>suggested</b> link is only a name match and never affects health until it is declared.
        </p>
        <ResourceTable title="Resources returned by Neon and Cloudflare" resources={discovery?.resources ?? []} links={discovery?.links ?? []} />
      </section>

      <UnmatchedResources resources={discovery?.unmatched ?? []} />

      <section className="pf-panel">
        <div className="pf-panel-head"><h2><Activity size={16} /> Recorded monitoring runs</h2><span>{runs.length} stored</span></div>
        {runs.length === 0 ? (
          <p className="pf-muted">
            No monitoring run has been stored yet. Runs are written to Neon when DATABASE_URL is configured and the infrastructure migration has been
            applied; scheduled runs additionally require SENTINEL_GITHUB_TOKEN and MONITORING_CRON_SECRET.
          </p>
        ) : (
          <ul className="pf-link-list">
            {runs.map((run) => (
              <li key={run.id}>
                <span>{formatDateTime(run.finishedAt)} · {run.trigger} · {run.repositories} repositories · {run.links} links · {run.unmatched} unmatched</span>
                <small>{run.error ?? Object.entries(run.providerStates).map(([provider, state]) => `${provider}: ${state}`).join(" · ")}</small>
              </li>
            ))}
          </ul>
        )}
        <p className="pf-muted">
          Scheduled monitoring is configured in <code>.github/workflows/monitor.yml</code> and calls <code>POST /api/monitoring/run</code> every 15 minutes.
        </p>
      </section>

      <div className="pf-detail-actions">
        <Link href="/platforms" className="pf-primary"><Boxes size={14} /> Open MyPlatforms</Link>
        <a href="https://dash.cloudflare.com" target="_blank" rel="noreferrer" className="pf-ghost"><Cloud size={14} /> Cloudflare dashboard <ArrowUpRight size={12} /></a>
        <a href="https://console.neon.tech" target="_blank" rel="noreferrer" className="pf-ghost"><Database size={14} /> Neon console <ArrowUpRight size={12} /></a>
      </div>
      <footer className="pf-footer">SENTINEL · FIRST-PARTY INFRASTRUCTURE · NO SIMULATED CONNECTIONS</footer>
    </main>
  );
}
