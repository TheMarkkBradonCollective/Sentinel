"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Cloud, Database, Plus, Trash2 } from "lucide-react";
import type { StoredMapping } from "@/lib/application/store";
import type { InfrastructureResource } from "@/lib/integrations/types";

type Provider = "neon" | "cloudflare";

const TYPES: Record<Provider, Array<{ value: string; label: string }>> = {
  neon: [
    { value: "project", label: "Neon project" },
    { value: "branch", label: "Neon branch" },
    { value: "database", label: "Neon database" },
  ],
  cloudflare: [
    { value: "worker", label: "Cloudflare Worker" },
    { value: "pages", label: "Cloudflare Pages project" },
    { value: "r2", label: "R2 bucket" },
    { value: "durable_object", label: "Durable Object namespace" },
  ],
};

function resourceType(resource: InfrastructureResource): string {
  return resource.type;
}

function resourceLabel(resource: InfrastructureResource): string {
  const kind = resource.type.replace("_", " ");
  return `${resource.name} · ${kind} · ${resource.id}`;
}

export default function MappingForm({
  repositories,
  resources,
  mappings,
  databaseReady,
}: {
  repositories: string[];
  resources: InfrastructureResource[];
  mappings: StoredMapping[];
  databaseReady: boolean;
}) {
  const router = useRouter();
  const [repository, setRepository] = useState(repositories[0] ?? "");
  const [provider, setProvider] = useState<Provider>("neon");
  const [type, setType] = useState("project");
  const [selection, setSelection] = useState("");
  const [evidence, setEvidence] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const available = useMemo(
    () =>
      resources.filter((resource) => {
        if (resource.provider !== provider) return false;
        return resourceType(resource) === type;
      }),
    [resources, provider, type],
  );

  const selected = available.find((resource) => `${resource.provider}|${resource.type}|${resource.id}` === selection) ?? null;

  function switchProvider(next: Provider) {
    setProvider(next);
    setType(TYPES[next][0].value);
    setSelection("");
    setError("");
    setMessage("");
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    if (!repository) {
      setError("Choose the repository this resource belongs to.");
      return;
    }
    if (!selected) {
      setError("Choose a discovered resource. Sentinel does not accept a made-up resource id.");
      return;
    }
    setSaving(true);
    try {
      const response = await fetch("/api/mappings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repositoryFullName: repository,
          provider: selected.provider,
          resourceType: selected.type,
          resourceId: selected.id,
          resourceName: selected.name,
          evidence: evidence.trim() || null,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; required?: string[]; saved?: boolean };
      if (!response.ok) {
        throw new Error(payload.error ? `${payload.error}${payload.required ? ` Required: ${payload.required.join(", ")}.` : ""}` : `Save failed (HTTP ${response.status}).`);
      }
      setMessage("Mapping saved. It is now treated as a confirmed link on the next discovery pass.");
      setEvidence("");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the mapping.");
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    setError("");
    setMessage("");
    setRemoving(id);
    try {
      const response = await fetch(`/api/mappings?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; required?: string[]; deleted?: boolean };
      if (!response.ok) {
        throw new Error(payload.error ? `${payload.error}${payload.required ? ` Required: ${payload.required.join(", ")}.` : ""}` : `Remove failed (HTTP ${response.status}).`);
      }
      setMessage(payload.deleted ? "Mapping removed." : "That mapping was already removed.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not remove the mapping.");
    } finally {
      setRemoving(null);
    }
  }

  const canChooseResource = repository.length > 0 && selected != null;

  return (
    <div className="map-stack">
      {!databaseReady && (
        <div className="map-warning">
          <AlertTriangle size={16} />
          <div>
            <b>Manual mappings cannot be stored yet.</b>
            <p>
              <code>DATABASE_URL</code> is not configured, so <code>resource_mappings</code> does not exist for this deployment. The form will report
              the server&apos;s refusal instead of pretending the save worked. Apply <code>db/migrations/0004_application_intelligence.sql</code> and set
              the pooled Neon connection string.
            </p>
          </div>
        </div>
      )}

      <form className="map-form pf-panel" onSubmit={save}>
        <div className="map-form-head">
          <div>
            <div className="pf-eyebrow">HUMAN-CONFIRMED LINK</div>
            <h2><Plus size={16} /> Map a discovered resource to an application</h2>
          </div>
          <span>Recorded in Neon, never guessed</span>
        </div>

        <div className="map-fields">
          <label>
            Repository
            <select value={repository} onChange={(event) => setRepository(event.target.value)} disabled={repositories.length === 0}>
              {repositories.length === 0 && <option value="">No repositories discovered</option>}
              {repositories.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>

          <label>
            Provider
            <select value={provider} onChange={(event) => switchProvider(event.target.value as Provider)}>
              <option value="neon">Neon</option>
              <option value="cloudflare">Cloudflare</option>
            </select>
          </label>

          <label>
            Resource type
            <select
              value={type}
              onChange={(event) => {
                setType(event.target.value);
                setSelection("");
              }}
            >
              {TYPES[provider].map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>

          <label className="map-wide">
            Discovered resource
            <select value={selection} onChange={(event) => setSelection(event.target.value)} disabled={available.length === 0}>
              <option value="">
                {available.length === 0
                  ? `No ${provider} ${type.replace("_", " ")} resources were returned by the API`
                  : `Choose from ${available.length} discovered resource${available.length === 1 ? "" : "s"}`}
              </option>
              {available.map((resource) => {
                const value = `${resource.provider}|${resource.type}|${resource.id}`;
                return <option key={value} value={value}>{resourceLabel(resource)}</option>;
              })}
            </select>
          </label>

          <label className="map-wide">
            Evidence <span className="map-optional">optional, stored with the link</span>
            <input
              value={evidence}
              onChange={(event) => setEvidence(event.target.value)}
              maxLength={500}
              placeholder="Why this resource belongs to this application (e.g. the deploy config in the repo)"
            />
          </label>
        </div>

        {selected && (
          <div className="map-preview">
            {selected.provider === "neon" ? <Database size={14} /> : <Cloud size={14} />}
            <span>
              <b>{selected.name}</b> ({selected.provider} {selected.type}) will be confirmed for <b>{repository}</b>.
            </span>
          </div>
        )}

        {error && <div className="map-error"><AlertTriangle size={14} /> {error}</div>}
        {message && <div className="map-success"><CheckCircle2 size={14} /> {message}</div>}

        <div className="map-actions">
          <button type="submit" className="pf-primary" disabled={saving || !canChooseResource}>
            {saving ? "Saving…" : "Save mapping"}
          </button>
          <small>Only resources returned by the live provider APIs can be selected.</small>
        </div>
      </form>

      <section className="pf-panel">
        <div className="pf-panel-head">
          <h2><CheckCircle2 size={16} /> Manual mappings</h2>
          <span>{mappings.length} recorded</span>
        </div>
        {mappings.length === 0 ? (
          <p className="pf-muted">
            No manual mapping has been recorded. Automatic links still come from <code>sentinel.json</code> and each repository&apos;s{" "}
            <code>wrangler</code> configuration.
          </p>
        ) : (
          <div className="map-table-wrap">
            <table className="map-table">
              <thead>
                <tr>
                  <th>Repository</th>
                  <th>Provider</th>
                  <th>Resource</th>
                  <th>Evidence</th>
                  <th>Created</th>
                  <th><span className="map-sr">Remove</span></th>
                </tr>
              </thead>
              <tbody>
                {mappings.map((mapping) => (
                  <tr key={mapping.id}>
                    <td data-label="Repository">{mapping.repositoryFullName}</td>
                    <td data-label="Provider">{mapping.provider}</td>
                    <td data-label="Resource">
                      <b>{mapping.resourceName}</b>
                      <small>{mapping.resourceType} · {mapping.resourceId}</small>
                    </td>
                    <td data-label="Evidence">{mapping.evidence ?? "—"}</td>
                    <td data-label="Created">{mapping.createdAt ? new Date(mapping.createdAt).toISOString().slice(0, 16).replace("T", " ") : "—"}</td>
                    <td data-label="Remove">
                      <button
                        type="button"
                        className="map-remove"
                        onClick={() => void remove(mapping.id)}
                        disabled={removing === mapping.id}
                        aria-label={`Remove ${mapping.resourceName} from ${mapping.repositoryFullName}`}
                      >
                        <Trash2 size={13} /> {removing === mapping.id ? "Removing…" : "Remove"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

