"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, ReferenceLine } from "recharts";
import { useApp } from "@/components/AppShell";
import { api, Card, ErrorBox, inr, Loading, n, pct, Progress, VerdictBadge } from "@/components/ui";
import type { CampaignRow, Finding } from "@/lib/metrics";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Dash = { overview: any; campaigns: { rows: CampaignRow[]; blended: any; unattributed_visitors: number }; diagnostics: { findings: Finding[] }; daily: { series: any[] }; weekly: { series: any[] } };

export default function Overview() {
  const { asOf, version, askCopilot } = useApp();
  const [d, setD] = useState<Dash | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<Dash>(`/api/dashboard?asOf=${asOf}`).then((x) => { setD(x); setErr(null); }).catch((e) => setErr(e.message));
  }, [asOf, version]);

  if (err) return <ErrorBox error={err} />;
  if (!d) return <Loading />;
  const o = d.overview;
  const t = o.targets;
  const post = o.phase === "post_event";
  const pj = o.projection;

  const kpis = [
    { label: "Verified visitors", actual: o.actuals.verified_visitors, goal: t.unique_external_visitors_goal, att: o.attainment.visitors, proj: post ? null : pj.visitors, note: post ? `${n(o.actuals.walk_in_visitors)} walk-ins incl.` : "event not started" },
    { label: "Registrations", actual: o.actuals.registrations, goal: t.registration_goal, att: o.attainment.registrations, proj: post ? null : pj.registrations, note: `${n(o.actuals.registration_status.confirmed ?? 0)} currently confirmed` },
    { label: "Identified people", actual: o.actuals.identified_external_people, goal: t.identified_external_people_goal, att: o.attainment.identified_people, proj: null, note: "distinct external people" },
    { label: "Marketing spend", actual: o.actuals.marketing_spend_inr, goal: t.marketing_budget_inr, att: o.attainment.budget_used, proj: null, note: "of approved budget", money: true },
  ];

  // cumulative registrations vs linear pacing to the registration goal by event start
  const start = Date.parse(o.event.history_start);
  const evStart = Date.parse(o.event.event_starts_at.slice(0, 10));
  const pace = d.daily.series.map((x: any) => ({
    ...x,
    pace: Math.round(Math.min(1, (Date.parse(x.date) - start) / (evStart - start)) * t.registration_goal),
  }));
  const maxFunnel = o.funnel[0].value || 1;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">{o.event.event_name} · Attendee growth</h1>
          <p className="text-xs text-slate-500">
            Targets: <b>{t.target_version}</b> (effective {t.effective_at.slice(0, 10)}) · Event {o.event.event_starts_at.slice(0, 10)} → {o.event.event_ends_at.slice(0, 10)}
          </p>
        </div>
        <button onClick={() => askCopilot("Give me a 5-bullet briefing for this snapshot: where we stand vs target, the biggest risk, and the top 3 actions with owners.")} className="rounded-md bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100">
          ✦ Brief me on this snapshot
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((k) => {
          const tone = k.money ? ((k.att ?? 0) > 1 ? "rose" : "indigo") : (k.att ?? 0) >= 1 ? "emerald" : (k.att ?? 0) >= 0.9 ? "amber" : "rose";
          return (
            <Card key={k.label}>
              <div className="text-xs text-slate-500">{k.label}</div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-semibold">{k.money ? inr(k.actual, { compact: true }) : n(k.actual)}</span>
                <span className="text-xs text-slate-400">/ {k.money ? inr(k.goal, { compact: true }) : n(k.goal)}</span>
              </div>
              <div className="mt-2"><Progress value={k.att} tone={tone as any} /></div>
              <div className="mt-1.5 flex justify-between text-[11px] text-slate-500">
                <span>{pct(k.att)} of {k.money ? "budget" : "goal"}</span>
                <span>{k.proj !== null ? <>proj. <b className={k.proj >= k.goal ? "text-emerald-600" : "text-rose-600"}>{n(k.proj)}</b></> : k.note}</span>
              </div>
            </Card>
          );
        })}
      </div>

      {!post && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <b>Projection (assumption-based):</b> {pj.note} Run-rate {pj.registration_run_rate_per_day_14d}/day vs <b>{o.required?.registrations_per_day_needed}/day needed</b> for the registration goal · show-rate assumption {pct(pj.assumptions.show_rate_assumption)} · walk-ins {pj.assumptions.walkin_assumption}.
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <Card title="Growth funnel" subtitle="Anonymous events (grey) are not people; identified stages are distinct external people." className="lg:col-span-2">
          <div className="space-y-1.5">
            {o.funnel.map((f: any, i: number) => {
              const prev = i ? o.funnel[i - 1].value : null;
              const people = f.kind === "distinct people";
              return (
                <div key={f.stage}>
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-600">{f.stage}</span>
                    <span className="font-medium">{n(f.value)} {prev ? <span className="font-normal text-slate-400">· {pct(f.value / prev, 1)} of prev</span> : null}</span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded bg-slate-100">
                    <div className={people ? "h-full bg-indigo-500" : "h-full bg-slate-300"} style={{ width: `${Math.max(1.5, Math.sqrt(f.value / maxFunnel) * 100)}%` }} />
                  </div>
                </div>
              );
            })}
            <p className="pt-1 text-[10px] text-slate-400">Bar width uses a square-root scale so small stages stay visible.</p>
          </div>
        </Card>

        <Card title="Registration pacing" subtitle="Cumulative registrations vs straight-line path to the goal by event start" className="lg:col-span-3">
          <div className="h-64">
            <ResponsiveContainer>
              <ComposedChart data={pace} margin={{ left: -10, right: 8 }}>
                <CartesianGrid stroke="#f1f5f9" />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(v) => v.slice(5)} minTickGap={24} />
                <YAxis tick={{ fontSize: 10 }} />
                <Tooltip contentStyle={{ fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line dataKey="cum_registrations" name="Registrations (cum.)" stroke="#4f46e5" dot={false} strokeWidth={2} />
                <Line dataKey="pace" name="Goal pace" stroke="#94a3b8" strokeDasharray="4 4" dot={false} />
                <Line dataKey="cum_visitors" name="Verified visitors (cum.)" stroke="#10b981" dot={false} strokeWidth={2} />
                <ReferenceLine y={t.registration_goal} stroke="#cbd5e1" label={{ value: "reg goal", fontSize: 10, fill: "#64748b" }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>

      <Card title="Weekly registrations vs spend" subtitle="Weeks start Monday. Watch for weeks where spend rises but registrations fall.">
        <div className="h-56">
          <ResponsiveContainer>
            <ComposedChart data={d.weekly.series} margin={{ left: -10, right: 8 }}>
              <CartesianGrid stroke="#f1f5f9" />
              <XAxis dataKey="week_start" tick={{ fontSize: 10 }} tickFormatter={(v) => v.slice(5)} />
              <YAxis yAxisId="l" tick={{ fontSize: 10 }} />
              <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 10 }} tickFormatter={(v) => `₹${Math.round(v / 1000)}k`} />
              <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v: any, name: any) => (String(name).includes("Spend") ? inr(v) : v)} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar yAxisId="l" dataKey="registrations" name="Registrations" fill="#6366f1" radius={[3, 3, 0, 0]} />
              <Line yAxisId="r" dataKey="spend_inr" name="Spend (₹)" stroke="#f59e0b" strokeWidth={2} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </Card>

      <Card
        title="Campaign scorecard"
        subtitle={`Verdicts use ${post ? "cost per verified visitor & show-up rate" : "cost per confirmed registration & confirmation rate"} vs blended (thresholds editable). ${d.campaigns.unattributed_visitors ? `${d.campaigns.unattributed_visitors} unattributed walk-in visitors not shown.` : ""}`}
        right={<Link href="/decisions" className="text-xs text-indigo-600 hover:underline">Open decisions →</Link>}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-left text-[11px] uppercase tracking-wide text-slate-400">
              <tr>
                <th className="py-1.5 pr-2">Campaign</th><th className="px-2 text-right">Spend</th><th className="px-2 text-right">Regs</th>
                <th className="px-2 text-right">Confirmed</th><th className="px-2 text-right">Visitors</th><th className="px-2 text-right">{post ? "Show-up" : "Conf. rate"}</th>
                <th className="px-2 text-right">{post ? "₹/visitor" : "₹/confirmed"}</th><th className="px-2 text-right">Opt-out</th><th className="px-2">Verdict</th><th></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {d.campaigns.rows.map((r) => (
                <tr key={r.campaign_id} className="hover:bg-slate-50">
                  <td className="py-2 pr-2"><Link href={`/campaigns?id=${r.campaign_id}`} className="font-medium hover:text-indigo-600">{r.campaign_name}</Link><div className="text-[11px] text-slate-400">{r.owner_name} · {r.status}</div></td>
                  <td className="px-2 text-right">{inr(r.spend_inr)}</td>
                  <td className="px-2 text-right">{n(r.registrations)}</td>
                  <td className="px-2 text-right">{n(r.confirmed)}</td>
                  <td className="px-2 text-right">{post ? n(r.visitors) : "—"}</td>
                  <td className="px-2 text-right">{pct(post ? r.show_up_rate : r.confirmation_rate)}</td>
                  <td className="px-2 text-right font-medium">{inr(post ? r.cost_per_visitor : r.cost_per_confirmed)}</td>
                  <td className="px-2 text-right">{pct(r.opt_out_rate, 1)}</td>
                  <td className="px-2"><VerdictBadge verdict={r.verdict} title={r.verdict_reasons.join("\n")} /></td>
                  <td className="pl-2 text-right"><button onClick={() => askCopilot(`Diagnose ${r.campaign_name} (${r.campaign_id}): what's driving its performance, and what should we do next?`)} className="text-indigo-600 hover:underline">Ask ✦</button></td>
                </tr>
              ))}
              <tr className="bg-slate-50 font-medium">
                <td className="py-2 pr-2">Blended</td><td className="px-2 text-right">{inr(o.actuals.marketing_spend_inr)}</td><td className="px-2 text-right">{n(o.actuals.registrations)}</td>
                <td className="px-2 text-right">{n(o.actuals.registration_status.confirmed ?? 0)}</td><td className="px-2 text-right">{post ? n(o.actuals.attributed_visitors) : "—"}</td>
                <td className="px-2 text-right">{pct(post ? d.campaigns.blended.show_up_rate : d.campaigns.blended.confirmation_rate)}</td>
                <td className="px-2 text-right">{inr(post ? d.campaigns.blended.cost_per_visitor : d.campaigns.blended.cost_per_confirmed)}</td><td colSpan={3}></td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Diagnosis" subtitle="Rule-based findings for this snapshot, highest severity first">
        <ul className="divide-y divide-slate-100">
          {d.diagnostics.findings.map((f, i) => (
            <li key={i} className="flex gap-3 py-2 text-xs">
              <span className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${f.severity === "high" ? "bg-rose-500" : f.severity === "medium" ? "bg-amber-500" : "bg-slate-300"}`} />
              <div className="min-w-0 flex-1">
                <div className="font-medium text-slate-800">{f.finding}</div>
                <div className="text-slate-500">{f.evidence}</div>
                <div className="text-slate-700">→ {f.suggested_action}</div>
              </div>
              <button onClick={() => askCopilot(`Investigate this finding and propose a concrete task if warranted: "${f.finding}" (evidence: ${f.evidence})`)} className="shrink-0 self-start text-indigo-600 hover:underline">Act ✦</button>
            </li>
          ))}
        </ul>
      </Card>

      <p className="text-[11px] text-slate-400">
        Data quality applied: duplicate import rows removed ({o.data_quality.duplicate_rows_removed.map((x: any) => `${x.t} ${x.n}`).join(", ")}); {o.data_quality.non_external_people_admitted} internal/staff/test people admitted but excluded; denied/pending/unverified check-ins excluded.
      </p>
    </div>
  );
}
