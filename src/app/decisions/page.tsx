"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis, Cell, LabelList } from "recharts";
import { useApp } from "@/components/AppShell";
import { api, Button, Card, ErrorBox, inr, Loading, n, pct, VerdictBadge } from "@/components/ui";
import type { CampaignRow } from "@/lib/metrics";

/* eslint-disable @typescript-eslint/no-explicit-any */
const COLORS: Record<string, string> = { scale: "#10b981", keep: "#0ea5e9", fix: "#f59e0b", stop: "#f43f5e", insufficient_data: "#94a3b8" };

export default function Decisions() {
  const { asOf, version, refresh, askCopilot } = useApp();
  const [data, setData] = useState<{ rows: CampaignRow[]; blended: any } | null>(null);
  const [settings, setSettings] = useState<Record<string, string> | null>(null);
  const [budgets, setBudgets] = useState<Record<string, number>>({});
  const [sim, setSim] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [applied, setApplied] = useState<string | null>(null);

  useEffect(() => {
    api<any>(`/api/campaigns?asOf=${asOf}`).then((d) => {
      setData(d);
      setBudgets(Object.fromEntries(d.rows.map((r: CampaignRow) => [r.campaign_id, Math.max(0, r.spend_inr)])));
      setSim(null);
    }).catch((e) => setErr(e.message));
    api<Record<string, string>>("/api/settings").then(setSettings);
  }, [asOf, version]);

  const post = !!data?.rows.some((r) => r.show_up_rate !== null);
  const points = useMemo(() => (data?.rows ?? []).map((r) => {
    const cost = post ? r.cost_per_visitor : r.cost_per_confirmed;
    const base = post ? data!.blended.cost_per_visitor : data!.blended.cost_per_confirmed;
    return { name: r.campaign_name, id: r.campaign_id, x: cost && base ? +(cost / base).toFixed(2) : 0, y: +(((post ? r.show_up_rate : r.confirmation_rate) ?? 0) * 100).toFixed(1), z: Math.max(1, r.spend_inr), verdict: r.verdict, cost };
  }), [data, post]);

  async function runSim() {
    setErr(null);
    try {
      const changes = Object.entries(budgets).map(([campaign_id, new_budget_inr]) => ({ campaign_id, new_budget_inr }));
      setSim(await api("/api/simulate", { method: "POST", json: { asOf, changes } }));
    } catch (e) { setErr((e as Error).message); }
  }
  async function applyBudgets() {
    if (!data) return;
    setErr(null);
    try {
      for (const r of data.rows) if (budgets[r.campaign_id] !== r.budget_inr) await api(`/api/campaigns/${r.campaign_id}`, { method: "PATCH", json: { budget_inr: budgets[r.campaign_id] } });
      setApplied("Planned budgets updated. Campaign pages and the copilot now use the new allocation.");
      refresh();
    } catch (e) { setErr((e as Error).message); }
  }

  if (err && !data) return <ErrorBox error={err} />;
  if (!data || !settings) return <Loading />;
  const totalNow = data.rows.reduce((a, r) => a + Math.max(0, r.spend_inr), 0);
  const totalNew = Object.values(budgets).reduce((a, b) => a + b, 0);
  const th = { scale: +settings.scale_cost_ratio, fix: +settings.fix_cost_ratio, stop: +settings.stop_cost_ratio, q: +settings.min_quality_rate * 100 };

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Decisions</h1>
        <p className="text-xs text-slate-500">Where to put the next rupee: efficiency vs quality, explicit scale/fix/stop thresholds, and a what-if budget simulator.</p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <Card title="Prioritization matrix" subtitle={`x = ${post ? "cost per verified visitor" : "cost per confirmed reg."} ÷ blended (lower is better) · y = ${post ? "show-up rate" : "confirmation rate"} · bubble = spend`} className="lg:col-span-3">
          <div className="h-80">
            <ResponsiveContainer>
              <ScatterChart margin={{ top: 10, right: 20, bottom: 10, left: -10 }}>
                <CartesianGrid stroke="#f1f5f9" />
                <XAxis type="number" dataKey="x" name="Cost ratio" tick={{ fontSize: 10 }} domain={[0, "dataMax + 0.3"]} label={{ value: "cost ratio vs blended", position: "insideBottom", offset: -4, fontSize: 10 }} />
                <YAxis type="number" dataKey="y" name="Quality %" tick={{ fontSize: 10 }} domain={[40, 100]} unit="%" />
                <ZAxis type="number" dataKey="z" range={[80, 900]} />
                <ReferenceLine x={th.scale} stroke="#10b981" strokeDasharray="3 3" label={{ value: "scale", fontSize: 10, fill: "#10b981", position: "top" }} />
                <ReferenceLine x={th.fix} stroke="#f59e0b" strokeDasharray="3 3" label={{ value: "fix", fontSize: 10, fill: "#f59e0b", position: "top" }} />
                <ReferenceLine x={th.stop} stroke="#f43f5e" strokeDasharray="3 3" label={{ value: "stop", fontSize: 10, fill: "#f43f5e", position: "top" }} />
                <ReferenceLine y={th.q} stroke="#94a3b8" strokeDasharray="3 3" />
                <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v: any, k: any) => (k === "z" ? inr(v) : v)} labelFormatter={() => ""} />
                <Scatter data={points}>
                  {points.map((p) => <Cell key={p.id} fill={COLORS[p.verdict]} fillOpacity={0.75} />)}
                  <LabelList dataKey="name" position="right" style={{ fontSize: 10, fill: "#334155" }} />
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title="Decision rules" subtitle="Editable under Data & Settings" className="lg:col-span-2">
          <ul className="space-y-2 text-xs text-slate-700">
            <li><VerdictBadge verdict="scale" /> cost ratio ≤ {th.scale} and quality ≥ {th.q}% → add budget in 20–30% steps, re-check weekly.</li>
            <li><VerdictBadge verdict="keep" /> between thresholds → hold budget, optimise creative.</li>
            <li><VerdictBadge verdict="fix" /> cost ratio ≥ {th.fix} or quality &lt; {th.q}% → change one variable, 7-day re-test.</li>
            <li><VerdictBadge verdict="stop" /> cost ratio ≥ {th.stop} or opt-out ≥ {pct(+settings.stop_optout_rate)} → pause new spend, reallocate.</li>
            <li className="text-slate-500">Cost metric switches from ₹/confirmed (pre-event leading indicator) to ₹/verified visitor once the event starts. &lt; 20 registrations = insufficient data.</li>
          </ul>
          <div className="mt-3 space-y-1">
            {data.rows.map((r) => (
              <div key={r.campaign_id} className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate">{r.campaign_name}</span>
                <span className="flex items-center gap-2"><span className="text-slate-400">{inr(post ? r.cost_per_visitor : r.cost_per_confirmed)}</span><VerdictBadge verdict={r.verdict} title={r.verdict_reasons.join("\n")} /></span>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card
        title="Budget reallocation simulator"
        subtitle={`Baseline = current spend per campaign. Response curve: outcome × (new ÷ current)^${settings.budget_elasticity} (assumed diminishing returns). Directional only; validate with a 7-day test.`}
        right={<Button variant="secondary" onClick={() => askCopilot(`I'm considering these planned budgets: ${data.rows.map((r) => `${r.campaign_name} ₹${budgets[r.campaign_id]}`).join(", ")}. Simulate it, tell me the expected impact on visitors, the risks, and what you'd change.`)}>✦ Critique with copilot</Button>}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-left text-[11px] uppercase tracking-wide text-slate-400">
              <tr><th className="py-1">Campaign</th><th className="text-right">Current spend</th><th className="px-3">New budget</th><th className="text-right">Δ</th><th className="text-right">Baseline visitors</th><th className="text-right">Projected</th><th className="text-right">Δ visitors</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.rows.map((r) => {
                const s = sim?.rows.find((x: any) => x.campaign_id === r.campaign_id);
                const cur = Math.max(0, r.spend_inr);
                return (
                  <tr key={r.campaign_id}>
                    <td className="py-1.5">{r.campaign_name} <VerdictBadge verdict={r.verdict} /></td>
                    <td className="text-right">{inr(cur)}</td>
                    <td className="px-3">
                      <div className="flex items-center gap-2">
                        <input type="range" min={0} max={Math.max(cur * 2.5, 20000)} step={1000} value={budgets[r.campaign_id] ?? 0} onChange={(e) => setBudgets({ ...budgets, [r.campaign_id]: Number(e.target.value) })} className="w-32" />
                        <span className="w-16 text-right">{inr(budgets[r.campaign_id])}</span>
                      </div>
                    </td>
                    <td className={`text-right ${budgets[r.campaign_id] > cur ? "text-emerald-600" : budgets[r.campaign_id] < cur ? "text-rose-600" : ""}`}>{inr((budgets[r.campaign_id] ?? 0) - cur)}</td>
                    <td className="text-right">{s ? n(s.baseline_visitors) : "—"}</td>
                    <td className="text-right">{s ? n(s.projected_visitors) : "—"}</td>
                    <td className={`text-right font-medium ${s?.delta_visitors > 0 ? "text-emerald-600" : s?.delta_visitors < 0 ? "text-rose-600" : ""}`}>{s ? (s.delta_visitors > 0 ? "+" : "") + s.delta_visitors : "—"}</td>
                  </tr>
                );
              })}
              <tr className="bg-slate-50 font-medium">
                <td className="py-1.5">Total</td><td className="text-right">{inr(totalNow)}</td><td className="px-3 text-right">{inr(totalNew)}</td>
                <td className={`text-right ${totalNew > totalNow ? "text-rose-600" : ""}`}>{inr(totalNew - totalNow)}</td>
                <td className="text-right">{sim ? n(sim.visitors_before) : "—"}</td><td className="text-right">{sim ? n(sim.visitors_after) : "—"}</td>
                <td className="text-right">{sim ? (sim.delta_visitors > 0 ? "+" : "") + sim.delta_visitors : "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button onClick={runSim}>Simulate</Button>
          <Button variant="secondary" onClick={() => setBudgets(Object.fromEntries(data.rows.map((r) => [r.campaign_id, Math.max(0, r.spend_inr)])))}>Reset</Button>
          <Button variant="secondary" onClick={applyBudgets}>Save as planned budgets</Button>
          {sim && <span className="text-xs text-slate-500">Basis: {sim.basis}. {sim.caveat}</span>}
        </div>
        {applied && <p className="mt-2 text-xs text-emerald-700">{applied} <Link href="/campaigns" className="underline">View campaigns</Link></p>}
        <div className="mt-2"><ErrorBox error={err} /></div>
      </Card>
    </div>
  );
}
