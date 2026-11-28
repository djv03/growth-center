"use client";
import { useEffect, useState } from "react";
import { useApp } from "@/components/AppShell";
import { api, Button, Card, ErrorBox, Field, inputCls, inr, Loading, n } from "@/components/ui";

/* eslint-disable @typescript-eslint/no-explicit-any */
const SETTING_LABELS: Record<string, [string, string]> = {
  show_rate_assumption: ["Show-rate assumption", "Share of confirmed registrants expected to attend (pre-event projections only). Observed final value in the source data: 1925/2500 = 0.77."],
  walkin_assumption: ["Walk-in assumption", "Unregistered visitors expected at the gate (pre-event projections only). Observed final: 125."],
  scale_cost_ratio: ["Scale threshold (cost ratio ≤)", "Campaign cost ÷ blended cost at or below which a quality campaign is marked SCALE."],
  fix_cost_ratio: ["Fix threshold (cost ratio ≥)", "At or above this, the campaign is marked FIX."],
  stop_cost_ratio: ["Stop threshold (cost ratio ≥)", "At or above this, the campaign is marked STOP."],
  stop_optout_rate: ["Stop threshold (opt-out rate ≥)", "Opt-outs ÷ identified people at or above this → STOP (audience fatigue / spam risk)."],
  min_quality_rate: ["Quality floor", "Minimum show-up rate (post-event) or confirmation rate (pre-event)."],
  budget_elasticity: ["Budget elasticity", "Exponent for diminishing returns in the budget simulator (1 = linear, 0.5 = strong diminishing returns)."],
};

export default function DataPage() {
  const { version, refresh } = useApp();
  const [settings, setSettings] = useState<Record<string, string> | null>(null);
  const [targets, setTargets] = useState<any[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tForm, setTForm] = useState({ effective_at: "", target_version: "", identified_external_people_goal: 0, registration_goal: 0, unique_external_visitors_goal: 0, marketing_budget_inr: 0 });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Record<string, string>>("/api/settings").then(setSettings);
    api<any[]>("/api/targets").then((t) => {
      setTargets(t);
      const last = t[t.length - 1];
      if (last) setTForm({ effective_at: "", target_version: "", identified_external_people_goal: last.identified_external_people_goal, registration_goal: last.registration_goal, unique_external_visitors_goal: last.unique_external_visitors_goal, marketing_budget_inr: last.marketing_budget_inr });
    });
    api<any[]>("/api/audit").then(setAudit);
  }, [version]);

  async function wrap(fn: () => Promise<unknown>, ok: string) {
    setErr(null); setMsg(null); setBusy(true);
    try { await fn(); setMsg(ok); refresh(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  if (!settings) return <Loading />;
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Data &amp; Settings</h1>
        <p className="text-xs text-slate-500">Assumptions vs sourced facts, target versions, dataset import/reset, and a full change log.</p>
      </div>
      {msg && <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      <ErrorBox error={err} />

      <Card title="Assumptions & decision thresholds" subtitle="These are NOT sourced facts. They drive projections, verdicts and the simulator, and the copilot labels them as assumptions.">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {Object.entries(SETTING_LABELS).map(([k, [label, hint]]) => (
            <Field key={k} label={label} hint={hint}>
              <input className={inputCls} value={settings[k] ?? ""} onChange={(e) => setSettings({ ...settings, [k]: e.target.value })} />
            </Field>
          ))}
        </div>
        <div className="mt-3">
          <Button disabled={busy} onClick={() => wrap(() => api("/api/settings", { method: "PATCH", json: Object.fromEntries(Object.keys(SETTING_LABELS).map((k) => [k, settings[k]])) }), "Settings saved; analytics recalculated.")}>Save settings</Button>
        </div>
      </Card>

      <Card title="Target versions" subtitle="The dashboard uses the latest version effective on or before the snapshot date. Add a version instead of overwriting history.">
        <table className="mb-3 w-full text-xs">
          <thead className="text-left text-[11px] uppercase text-slate-400"><tr><th className="py-1">Effective</th><th>Version</th><th className="text-right">People goal</th><th className="text-right">Registration goal</th><th className="text-right">Visitor goal</th><th className="text-right">Budget</th><th>Origin</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {targets.map((t) => (
              <tr key={t.id}><td className="py-1">{t.effective_at.slice(0, 16).replace("T", " ")}</td><td>{t.target_version}</td><td className="text-right">{n(t.identified_external_people_goal)}</td><td className="text-right">{n(t.registration_goal)}</td><td className="text-right">{n(t.unique_external_visitors_goal)}</td><td className="text-right">{inr(t.marketing_budget_inr)}</td><td>{t.origin}</td></tr>
            ))}
          </tbody>
        </table>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-6">
          <Field label="Effective date"><input type="date" className={inputCls} value={tForm.effective_at} onChange={(e) => setTForm({ ...tForm, effective_at: e.target.value })} /></Field>
          <Field label="Version name"><input className={inputCls} value={tForm.target_version} onChange={(e) => setTForm({ ...tForm, target_version: e.target.value })} /></Field>
          <Field label="People goal"><input type="number" className={inputCls} value={tForm.identified_external_people_goal} onChange={(e) => setTForm({ ...tForm, identified_external_people_goal: +e.target.value })} /></Field>
          <Field label="Registration goal"><input type="number" className={inputCls} value={tForm.registration_goal} onChange={(e) => setTForm({ ...tForm, registration_goal: +e.target.value })} /></Field>
          <Field label="Visitor goal"><input type="number" className={inputCls} value={tForm.unique_external_visitors_goal} onChange={(e) => setTForm({ ...tForm, unique_external_visitors_goal: +e.target.value })} /></Field>
          <Field label="Budget ₹"><input type="number" className={inputCls} value={tForm.marketing_budget_inr} onChange={(e) => setTForm({ ...tForm, marketing_budget_inr: +e.target.value })} /></Field>
        </div>
        <div className="mt-2"><Button disabled={busy} onClick={() => wrap(() => api("/api/targets", { method: "POST", json: tForm }), "Target version added.")}>Add target version</Button></div>
      </Card>

      <Card title="Dataset" subtitle="Source tables are kept exactly as delivered (duplicates included); deduplication happens in views at query time.">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-white px-3 py-1.5 font-medium text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">
            Import modified workbook (.xlsx)
            <input type="file" accept=".xlsx" className="hidden" onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const fd = new FormData(); fd.append("file", file);
              wrap(() => fetch("/api/admin/import", { method: "POST", body: fd }).then(async (r) => { if (!r.ok) throw new Error((await r.json()).error); }), `Imported ${file.name}. Tasks, settings and app-created campaigns were kept.`);
              e.target.value = "";
            }} />
          </label>
          <Button variant="danger" disabled={busy} onClick={() => { if (window.confirm("Reset ALL data to the original source workbook? Tasks, conversations and settings will be cleared.")) wrap(() => api("/api/admin/reset", { method: "POST" }), "Reset to the original dataset."); }}>Reset to original dataset</Button>
          <span className="text-slate-500">The workbook must keep the original sheet names and headers.</span>
        </div>
      </Card>

      <Card title="Change log" subtitle="Every edit made in the app (by people or confirmed copilot proposals). The copilot can query this.">
        <div className="max-h-80 overflow-y-auto">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0 bg-white text-left text-slate-400"><tr><th className="py-1">When (UTC)</th><th>Actor</th><th>Action</th><th>Entity</th><th>Detail</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {audit.map((a) => (
                <tr key={a.id}><td className="py-1 pr-2 whitespace-nowrap">{a.at.slice(0, 19).replace("T", " ")}</td><td className="pr-2">{a.actor}</td><td className="pr-2">{a.action}</td><td className="pr-2">{a.entity} {a.entity_id}</td><td className="max-w-md truncate text-slate-500" title={a.detail}>{a.detail}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
