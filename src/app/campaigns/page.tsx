"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { CartesianGrid, ComposedChart, Bar, Line, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useApp } from "@/components/AppShell";
import { api, Button, Card, ErrorBox, Field, inputCls, inr, Loading, Modal, n, pct, Pill, Progress, VerdictBadge } from "@/components/ui";
import type { CampaignRow } from "@/lib/metrics";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Team = { owner_id: string; owner_name: string }[];

export default function CampaignsPage() {
  return <Suspense fallback={<Loading />}><Campaigns /></Suspense>;
}

function Campaigns() {
  const { asOf, version, refresh } = useApp();
  const params = useSearchParams();
  const router = useRouter();
  const selected = params.get("id");
  const [rows, setRows] = useState<CampaignRow[] | null>(null);
  const [team, setTeam] = useState<Team>([]);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    api<{ rows: CampaignRow[] }>(`/api/campaigns?asOf=${asOf}`).then((r) => setRows(r.rows)).catch((e) => setErr(e.message));
    api<Team>("/api/team").then(setTeam);
  }, [asOf, version]);

  if (err) return <ErrorBox error={err} />;
  if (!rows) return <Loading />;
  const sel = rows.find((r) => r.campaign_id === selected);

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">Campaigns</h1>
          <p className="text-xs text-slate-500">Edit status, owner and planned budget; log daily activity. Every change recalculates the analytics and is visible to the copilot.</p>
        </div>
        <Button onClick={() => setCreating(true)}>+ New campaign</Button>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((r) => (
          <button key={r.campaign_id} onClick={() => router.push(`/campaigns?id=${r.campaign_id}`)} className={`rounded-xl border bg-white p-4 text-left shadow-sm transition hover:border-indigo-300 ${selected === r.campaign_id ? "border-indigo-500 ring-1 ring-indigo-500" : "border-slate-200"}`}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-sm font-semibold">{r.campaign_name}</div>
                <div className="text-[11px] text-slate-500">{r.campaign_id} · {r.channel} · {r.owner_name}</div>
              </div>
              <div className="flex flex-col items-end gap-1"><VerdictBadge verdict={r.verdict} /><Pill value={r.status} /></div>
            </div>
            <div className="mt-3 grid grid-cols-4 gap-2 text-center text-xs">
              <div><div className="text-slate-400">Spend</div><div className="font-medium">{inr(r.spend_inr, { compact: true })}</div></div>
              <div><div className="text-slate-400">Regs</div><div className="font-medium">{n(r.registrations)}</div></div>
              <div><div className="text-slate-400">Visitors</div><div className="font-medium">{r.show_up_rate === null ? "—" : n(r.visitors)}</div></div>
              <div><div className="text-slate-400">{r.cost_per_visitor !== null ? "₹/visitor" : "₹/conf."}</div><div className="font-medium">{inr(r.cost_per_visitor ?? r.cost_per_confirmed)}</div></div>
            </div>
            <div className="mt-3">
              <div className="mb-1 flex justify-between text-[11px] text-slate-500"><span>Budget used</span><span>{inr(r.spend_inr)} / {inr(r.budget_inr)} ({pct(r.budget_used_pct)})</span></div>
              <Progress value={r.budget_used_pct} tone={(r.budget_used_pct ?? 0) > 1 ? "rose" : "indigo"} />
            </div>
          </button>
        ))}
      </div>

      {sel && <CampaignDetail key={sel.campaign_id + version} row={sel} team={team} onChanged={refresh} />}

      <NewCampaign open={creating} onClose={() => setCreating(false)} team={team} onCreated={(id) => { setCreating(false); refresh(); router.push(`/campaigns?id=${id}`); }} />
    </div>
  );
}

function CampaignDetail({ row, team, onChanged }: { row: CampaignRow; team: Team; onChanged: () => void }) {
  const { asOf, askCopilot } = useApp();
  const [detail, setDetail] = useState<any>(null);
  const [form, setForm] = useState({ status: row.status, budget_inr: row.budget_inr ?? 0, owner_id: row.owner_id ?? "", notes: "" });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dailyEdit, setDailyEdit] = useState<any | null>(null);

  useEffect(() => {
    api<any>(`/api/campaigns/${row.campaign_id}?asOf=${asOf}`).then((d) => { setDetail(d); setForm((f) => ({ ...f, notes: d.campaign.notes ?? "" })); });
  }, [row.campaign_id, asOf]);

  async function save() {
    setSaving(true); setErr(null);
    try {
      await api(`/api/campaigns/${row.campaign_id}`, { method: "PATCH", json: { status: form.status, budget_inr: Number(form.budget_inr), owner_id: form.owner_id, notes: form.notes || null } });
      onChanged();
    } catch (e) { setErr((e as Error).message); } finally { setSaving(false); }
  }

  const metrics: [string, string][] = [
    ["Impressions", n(row.impressions)], ["Clicks", n(row.clicks)], ["CTR", pct(row.ctr, 2)], ["Landing sessions", n(row.landing_page_sessions)],
    ["Identified people", n(row.identified_people)], ["Registrations", n(row.registrations)], ["Session→reg", pct(row.session_to_registration, 1)],
    ["Confirmed", n(row.confirmed)], ["Cancelled", n(row.cancelled)], ["Waitlisted", n(row.waitlisted)], ["Confirmation rate", pct(row.confirmation_rate)],
    ["Verified visitors", row.show_up_rate === null ? "—" : n(row.visitors)], ["Show-up rate", pct(row.show_up_rate)], ["Opt-outs", `${n(row.opt_outs)} (${pct(row.opt_out_rate, 1)})`],
    ["₹ / registration", inr(row.cost_per_registration)], ["₹ / confirmed", inr(row.cost_per_confirmed)], ["₹ / visitor", inr(row.cost_per_visitor)],
    ["Share of spend", pct(row.share_of_spend)], ["Share of regs", pct(row.share_of_registrations)], ["Share of visitors", pct(row.share_of_visitors)],
  ];

  return (
    <Card
      title={<span>{row.campaign_name} <span className="font-normal text-slate-400">· {row.campaign_id}</span></span>}
      subtitle={detail?.campaign?.objective}
      right={<Button variant="secondary" onClick={() => askCopilot(`Diagnose ${row.campaign_name} (${row.campaign_id}) and recommend whether to scale, change or stop it, with thresholds.`)}>✦ Ask copilot</Button>}
    >
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-3 lg:col-span-2">
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
            {metrics.map(([k, v]) => (
              <div key={k} className="flex justify-between border-b border-slate-50 py-0.5"><span className="text-slate-500">{k}</span><span className="font-medium">{v}</span></div>
            ))}
          </div>
          <div className="rounded-md bg-slate-50 p-2 text-[11px] text-slate-600"><b>Verdict {row.verdict.toUpperCase()}:</b> {row.verdict_reasons.join(" ")}</div>
          {detail && (
            <div className="h-52">
              <ResponsiveContainer>
                <ComposedChart data={detail.series.series} margin={{ left: -10, right: 8 }}>
                  <CartesianGrid stroke="#f1f5f9" />
                  <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(v) => v.slice(5)} minTickGap={24} />
                  <YAxis yAxisId="l" tick={{ fontSize: 10 }} />
                  <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 10 }} />
                  <Tooltip contentStyle={{ fontSize: 12 }} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar yAxisId="l" dataKey="registrations" name="Registrations/day" fill="#6366f1" />
                  <Line yAxisId="r" dataKey="spend_inr" name="Spend ₹/day" stroke="#f59e0b" dot={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
        <div className="space-y-2">
          <Field label="Status">
            <select className={inputCls} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {["planned", "active", "paused", "stopped"].map((s) => <option key={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="Planned budget (₹)" hint="Initial allocations are simulated: approved budget split by posted spend share.">
            <input type="number" min={0} step={1000} className={inputCls} value={form.budget_inr} onChange={(e) => setForm({ ...form, budget_inr: Number(e.target.value) })} />
          </Field>
          <Field label="Owner">
            <select className={inputCls} value={form.owner_id} onChange={(e) => setForm({ ...form, owner_id: e.target.value })}>
              {team.map((t) => <option key={t.owner_id} value={t.owner_id}>{t.owner_name}</option>)}
            </select>
          </Field>
          <Field label="Notes"><textarea rows={3} className={inputCls} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
          <ErrorBox error={err} />
          <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save changes"}</Button>
        </div>
      </div>

      <div className="mt-5">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-700">Daily activity ({detail?.daily?.length ?? 0} rows)</h3>
          <Button variant="secondary" onClick={() => setDailyEdit({ campaign_id: row.campaign_id, activity_date: asOf, impressions: 0, clicks: 0, reported_reach: 0, landing_page_sessions: 0, registration_starts: 0, marketing_spend_inr: 0, platform: "manual entry" })}>+ Log activity</Button>
        </div>
        <div className="max-h-64 overflow-y-auto rounded border border-slate-100">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0 bg-slate-50 text-left text-slate-500">
              <tr><th className="px-2 py-1">Date</th><th className="px-2 text-right">Impr.</th><th className="px-2 text-right">Clicks</th><th className="px-2 text-right">Sessions</th><th className="px-2 text-right">Reg starts</th><th className="px-2 text-right">Spend</th><th className="px-2">Platform</th><th className="px-2">ID</th><th></th></tr>
            </thead>
            <tbody>
              {detail?.daily?.map((d: any) => (
                <tr key={d.activity_id} className="border-t border-slate-50">
                  <td className="px-2 py-1">{d.activity_date}</td><td className="px-2 text-right">{n(d.impressions)}</td><td className="px-2 text-right">{n(d.clicks)}</td>
                  <td className="px-2 text-right">{n(d.landing_page_sessions)}</td><td className="px-2 text-right">{n(d.registration_starts)}</td>
                  <td className={`px-2 text-right ${d.marketing_spend_inr < 0 ? "text-emerald-700" : ""}`}>{inr(d.marketing_spend_inr)}</td>
                  <td className="px-2">{d.platform}</td><td className="px-2 text-slate-400">{d.activity_id}{d.origin === "app" ? " ✎" : ""}</td>
                  <td className="px-2"><button className="text-indigo-600 hover:underline" onClick={() => setDailyEdit({ ...d, _id: d.activity_id })}>edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <DailyModal value={dailyEdit} onClose={() => setDailyEdit(null)} onSaved={() => { setDailyEdit(null); onChanged(); }} />
    </Card>
  );
}

function DailyModal({ value, onClose, onSaved }: { value: any | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(value);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setF(value); setErr(null); }, [value]);
  if (!value || !f) return null;
  const numF = ["impressions", "clicks", "reported_reach", "landing_page_sessions", "registration_starts", "marketing_spend_inr"];
  async function save() {
    try {
      const body = { campaign_id: f.campaign_id, activity_date: f.activity_date, platform: f.platform, ...Object.fromEntries(numF.map((k) => [k, Number(f[k])])) };
      if (f._id) await api(`/api/daily/${encodeURIComponent(f._id)}`, { method: "PUT", json: body });
      else await api("/api/daily", { method: "POST", json: body });
      onSaved();
    } catch (e) { setErr((e as Error).message); }
  }
  async function del() {
    if (!f._id) return;
    try { await api(`/api/daily/${encodeURIComponent(f._id)}`, { method: "DELETE" }); onSaved(); } catch (e) { setErr((e as Error).message); }
  }
  return (
    <Modal open title={f._id ? `Edit ${f._id}` : "Log daily activity"} onClose={onClose}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Date"><input type="date" className={inputCls} value={f.activity_date} onChange={(e) => setF({ ...f, activity_date: e.target.value })} /></Field>
        <Field label="Platform"><input className={inputCls} value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })} /></Field>
        {numF.map((k) => (
          <Field key={k} label={k.replace(/_/g, " ")} hint={k === "marketing_spend_inr" ? "whole INR; negative = vendor credit" : undefined}>
            <input type="number" step={1} className={inputCls} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
          </Field>
        ))}
      </div>
      <div className="mt-3"><ErrorBox error={err} /></div>
      <div className="mt-3 flex justify-between">
        {f._id ? <Button variant="danger" onClick={del}>Delete</Button> : <span />}
        <div className="flex gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Save</Button></div>
      </div>
    </Modal>
  );
}

function NewCampaign({ open, onClose, team, onCreated }: { open: boolean; onClose: () => void; team: Team; onCreated: (id: string) => void }) {
  const [f, setF] = useState({ campaign_name: "", channel: "", target_audience: "", objective: "", owner_id: "", budget_inr: 0, status: "planned" });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try {
      const c = await api<{ campaign_id: string }>("/api/campaigns", { method: "POST", json: { ...f, owner_id: f.owner_id || team[0]?.owner_id, budget_inr: Number(f.budget_inr) } });
      onCreated(c.campaign_id);
    } catch (e) { setErr((e as Error).message); }
  }
  return (
    <Modal open={open} onClose={onClose} title="New campaign">
      <div className="space-y-2">
        <Field label="Name"><input className={inputCls} value={f.campaign_name} onChange={(e) => setF({ ...f, campaign_name: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Channel"><input className={inputCls} placeholder="e.g. tech_parks" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })} /></Field>
          <Field label="Owner">
            <select className={inputCls} value={f.owner_id} onChange={(e) => setF({ ...f, owner_id: e.target.value })}>
              <option value="">Select…</option>
              {team.map((t) => <option key={t.owner_id} value={t.owner_id}>{t.owner_name}</option>)}
            </select>
          </Field>
          <Field label="Planned budget (₹)"><input type="number" className={inputCls} value={f.budget_inr} onChange={(e) => setF({ ...f, budget_inr: Number(e.target.value) })} /></Field>
          <Field label="Status">
            <select className={inputCls} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{["planned", "active", "paused"].map((s) => <option key={s}>{s}</option>)}</select>
          </Field>
        </div>
        <Field label="Target audience"><input className={inputCls} value={f.target_audience} onChange={(e) => setF({ ...f, target_audience: e.target.value })} /></Field>
        <Field label="Objective"><input className={inputCls} value={f.objective} onChange={(e) => setF({ ...f, objective: e.target.value })} /></Field>
        <ErrorBox error={err} />
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Create</Button></div>
      </div>
    </Modal>
  );
}
