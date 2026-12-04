"use client";

import { useEffect, useState } from "react";
import { Check, RefreshCw, Save, ShieldCheck } from "lucide-react";

type Settings = {
  intervalMinutes: number;
  notificationsEnabled: boolean;
  notifyCritical: boolean;
  notifyHigh: boolean;
  notifyPlanChanges: boolean;
  notifyDeployments: boolean;
  stored?: boolean;
  error?: string;
  reason?: string;
};

const DEFAULTS: Settings = {
  intervalMinutes: 15,
  notificationsEnabled: true,
  notifyCritical: true,
  notifyHigh: true,
  notifyPlanChanges: true,
  notifyDeployments: true,
};

const TOGGLES: Array<{ key: keyof Pick<Settings, "notificationsEnabled" | "notifyCritical" | "notifyHigh" | "notifyPlanChanges" | "notifyDeployments">; label: string }> = [
  { key: "notificationsEnabled", label: "Notifications enabled" },
  { key: "notifyCritical", label: "Critical findings" },
  { key: "notifyHigh", label: "High-severity findings" },
  { key: "notifyPlanChanges", label: "Plan document changes" },
  { key: "notifyDeployments", label: "Deployment failures" },
];

export default function MonitoringSettings() {
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetch("/api/monitoring/settings", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: Settings) => setSettings({ ...DEFAULTS, ...data }))
      .catch(() => setMessage("Could not load monitoring settings."))
      .finally(() => setLoading(false));
  }, []);

  async function save() {
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/monitoring/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      const data = (await response.json()) as Settings & { settings?: Settings };
      if (!response.ok) {
        setMessage(data.reason === "not_configured" ? "Neon is not configured, so these preferences were not stored." : data.error || "Could not save settings.");
        return;
      }
      setSettings({ ...settings, ...(data.settings ?? data) });
      setMessage("Monitoring preferences saved.");
    } catch {
      setMessage("Could not save monitoring preferences.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="pf-panel">
      <div className="pf-panel-head">
        <h2><ShieldCheck size={16} /> Monitoring configuration</h2>
        <span>{loading ? "Loading…" : settings.stored ? "Stored in Neon" : "Defaults (not stored)"}</span>
      </div>
      <div className="pf-settings">
        <label className="pf-field">
          <span>Scan interval (minutes)</span>
          <input
            type="number"
            min={5}
            max={1440}
            value={settings.intervalMinutes}
            onChange={(event) => setSettings({ ...settings, intervalMinutes: Number(event.target.value) })}
          />
        </label>
        <div className="pf-toggles">
          {TOGGLES.map(({ key, label }) => (
            <label className="pf-toggle" key={key}>
              <input
                type="checkbox"
                checked={Boolean(settings[key])}
                onChange={(event) => setSettings({ ...settings, [key]: event.target.checked })}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <button type="button" className="pf-primary" onClick={() => void save()} disabled={saving || loading}>
          {saving ? <RefreshCw size={13} className="spin" /> : <Save size={13} />} Save preferences
        </button>
      </div>
      {message && <p className="pf-muted pf-settings-message"><Check size={12} /> {message}</p>}
      <p className="pf-muted">
        The interval is stored per account. Scheduled scans run through Cloudflare Queues and a scheduled Worker, which still requires the deployment configuration described in docs/MYPLATFORMS.md; until then a scan runs whenever MyPlatforms or a project dashboard is opened.
      </p>
    </section>
  );
}
