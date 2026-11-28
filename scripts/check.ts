import { getOverview, getCampaignMetrics, getDiagnostics, getTimeSeries } from "../src/lib/metrics";
const asOf = process.argv[2];
const t = Date.now();
const o = getOverview(asOf);
console.log(JSON.stringify({ as_of: o.as_of, phase: o.phase, targets: o.targets, actuals: o.actuals, projection: o.projection, dq: o.data_quality }, null, 1));
for (const r of getCampaignMetrics(asOf).rows) console.log(r.campaign_name.padEnd(22), r.spend_inr, r.registrations, r.confirmed, r.visitors, r.cost_per_visitor ?? r.cost_per_confirmed, r.verdict);
console.log(getDiagnostics(asOf).findings.map((f) => `[${f.severity}] ${f.finding}`).join("\n"));
console.log("weeks", getTimeSeries({ asOf, granularity: "week" }).series.length, "ms", Date.now() - t);
