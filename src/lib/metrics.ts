import { getDb, getSettings, num } from "./db";

/**
 * Metric definitions (shared by dashboard, decision tools and the AI copilot):
 *  - Snapshot: every metric is computed "as of" the END of a selected day in IST.
 *    Nothing timestamped later is visible (no future leakage into earlier snapshots).
 *  - Dedupe: *_v views count identical stable IDs once.
 *  - Identified people: distinct external person_id with first_seen_at <= cutoff,
 *    attributed to first_campaign_id.
 *  - Registrations: distinct external people with a registration created <= cutoff,
 *    attributed to the registration's campaign_id (recorded acquisition source).
 *  - Status: latest registration_history version with effective_at <= cutoff.
 *  - Verified visitors: distinct external person_id with >=1 admitted+verified
 *    check-in <= cutoff. Attributed to their registration's campaign, else the
 *    check-in's campaign, else "unattributed" (walk-ins).
 *  - Spend: net posted INR (credits negative) with activity_date <= as-of date.
 */

export type Verdict = "scale" | "keep" | "fix" | "stop" | "insufficient_data";

export interface CampaignRow {
  campaign_id: string;
  campaign_name: string;
  channel: string | null;
  owner_id: string | null;
  owner_name: string | null;
  status: string;
  budget_inr: number | null;
  spend_inr: number;
  budget_used_pct: number | null;
  impressions: number;
  clicks: number;
  reported_reach: number;
  landing_page_sessions: number;
  registration_starts_anon: number;
  identified_people: number;
  registrations: number;
  confirmed: number;
  cancelled: number;
  waitlisted: number;
  interested: number;
  visitors: number;
  opt_outs: number;
  ctr: number | null;
  session_to_registration: number | null;
  confirmation_rate: number | null;
  show_up_rate: number | null;
  opt_out_rate: number | null;
  cost_per_registration: number | null;
  cost_per_confirmed: number | null;
  cost_per_visitor: number | null;
  share_of_spend: number | null;
  share_of_registrations: number | null;
  share_of_visitors: number | null;
  verdict: Verdict;
  verdict_reasons: string[];
}

export interface Targets {
  effective_at: string;
  target_version: string;
  identified_external_people_goal: number;
  registration_goal: number;
  unique_external_visitors_goal: number;
  marketing_budget_inr: number;
}

const cutoff = (asOf: string) => `${asOf}T23:59:59+05:30`;
const div = (a: number, b: number) => (b ? a / b : null);
const round = (v: number | null, d = 4) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

export function getEvent() {
  return getDb().prepare("SELECT * FROM event LIMIT 1").get() as {
    event_name: string; history_start: string; history_end: string;
    event_starts_at: string; event_ends_at: string; timezone: string; currency: string;
  };
}

export function normalizeAsOf(asOf?: string | null): string {
  const ev = getEvent();
  const s = getSettings();
  let d = asOf ?? s.as_of ?? ev.history_end;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) d = ev.history_end;
  return d;
}

export function getTargets(asOf: string): Targets {
  const db = getDb();
  const t =
    (db.prepare("SELECT * FROM targets WHERE effective_at <= ? ORDER BY effective_at DESC LIMIT 1").get(cutoff(asOf)) as Targets | undefined) ??
    (db.prepare("SELECT * FROM targets ORDER BY effective_at ASC LIMIT 1").get() as Targets);
  return t;
}

/** Sub-queries reused across metrics, all parameterised by the cutoff timestamp. */
const SQL = {
  external: `SELECT person_id FROM people_v WHERE person_type = 'external'`,
  statusAsOf: `
    SELECT registration_id, status FROM (
      SELECT registration_id, status,
             ROW_NUMBER() OVER (PARTITION BY registration_id ORDER BY effective_at DESC, history_id DESC) AS rn
      FROM registration_history_v WHERE effective_at <= @cut) WHERE rn = 1`,
  // One registration row per external person (earliest), created by cutoff.
  regs: `
    SELECT * FROM (
      SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.person_id ORDER BY r.registered_at, r.registration_id) AS rn
      FROM registrations_v r
      WHERE r.registered_at <= @cut
        AND r.person_id IN (SELECT person_id FROM people_v WHERE person_type = 'external')) WHERE rn = 1`,
  visitors: `
    SELECT c.person_id, MIN(c.occurred_at) AS first_admit,
           COALESCE(MAX(fr.campaign_id), MAX(c.campaign_id)) AS campaign_id,
           MAX(CASE WHEN fr.registration_id IS NOT NULL OR c.registration_id IS NOT NULL THEN 1 ELSE 0 END) AS has_registration
    FROM checkins_v c
    LEFT JOIN (SELECT person_id, campaign_id, registration_id FROM (
        SELECT person_id, campaign_id, registration_id,
               ROW_NUMBER() OVER (PARTITION BY person_id ORDER BY registered_at, registration_id) AS rn
        FROM registrations_v WHERE registered_at <= @cut) WHERE rn = 1) fr ON fr.person_id = c.person_id
    WHERE c.result = 'admitted' AND c.verification = 'verified' AND c.occurred_at <= @cut
      AND c.person_id IN (SELECT person_id FROM people_v WHERE person_type = 'external')
    GROUP BY c.person_id`,
};

function eventStarted(asOf: string) {
  return cutoff(asOf) >= getEvent().event_starts_at;
}

export function getCampaignMetrics(asOfIn?: string | null): { as_of: string; rows: CampaignRow[]; blended: Record<string, number | null>; unattributed_visitors: number } {
  const asOf = normalizeAsOf(asOfIn);
  const db = getDb();
  const cut = cutoff(asOf);
  const p = { cut, asOf };
  const settings = getSettings();
  const postEvent = eventStarted(asOf);

  const camps = db.prepare("SELECT c.*, t.owner_name AS team_owner FROM campaigns c LEFT JOIN team t ON t.owner_id = c.owner_id ORDER BY c.campaign_id").all() as Record<string, string | number | null>[];

  const daily = new Map(
    (db.prepare(`SELECT campaign_id, SUM(impressions) impressions, SUM(clicks) clicks, SUM(reported_reach) reported_reach,
        SUM(landing_page_sessions) lps, SUM(registration_starts) starts, SUM(marketing_spend_inr) spend
        FROM campaign_daily_v WHERE activity_date <= @asOf GROUP BY campaign_id`).all(p) as Record<string, number>[]).map((r) => [r.campaign_id as unknown as string, r]),
  );
  const people = new Map(
    (db.prepare(`SELECT first_campaign_id AS cid, COUNT(*) n FROM people_v WHERE person_type='external' AND first_seen_at <= @cut GROUP BY first_campaign_id`).all(p) as { cid: string; n: number }[]).map((r) => [r.cid, r.n]),
  );
  const regs = db.prepare(`SELECT r.campaign_id AS cid, COUNT(*) n,
        SUM(CASE WHEN s.status='confirmed' THEN 1 ELSE 0 END) confirmed,
        SUM(CASE WHEN s.status='cancelled' THEN 1 ELSE 0 END) cancelled,
        SUM(CASE WHEN s.status='waitlisted' THEN 1 ELSE 0 END) waitlisted,
        SUM(CASE WHEN s.status='interested' OR s.status IS NULL THEN 1 ELSE 0 END) interested
      FROM (${SQL.regs}) r LEFT JOIN (${SQL.statusAsOf}) s ON s.registration_id = r.registration_id
      GROUP BY r.campaign_id`).all(p) as Record<string, number>[];
  const regMap = new Map(regs.map((r) => [r.cid as unknown as string, r]));
  const vis = db.prepare(`SELECT campaign_id AS cid, COUNT(*) n FROM (${SQL.visitors}) GROUP BY campaign_id`).all(p) as { cid: string | null; n: number }[];
  const visMap = new Map(vis.map((r) => [r.cid, r.n]));
  const optouts = new Map(
    (db.prepare(`SELECT campaign_id AS cid, COUNT(DISTINCT person_id) n FROM lead_interactions_v
        WHERE event_type='opted_out' AND occurred_at <= @cut GROUP BY campaign_id`).all(p) as { cid: string; n: number }[]).map((r) => [r.cid, r.n]),
  );

  const rows: CampaignRow[] = camps.map((c) => {
    const id = c.campaign_id as string;
    const d = daily.get(id) ?? ({} as Record<string, number>);
    const r = regMap.get(id) ?? ({} as Record<string, number>);
    const spend = d.spend ?? 0;
    const registrations = r.n ?? 0;
    const confirmed = r.confirmed ?? 0;
    const visitors = visMap.get(id) ?? 0;
    const identified = people.get(id) ?? 0;
    const opt = optouts.get(id) ?? 0;
    return {
      campaign_id: id,
      campaign_name: c.campaign_name as string,
      channel: c.channel as string | null,
      owner_id: c.owner_id as string | null,
      owner_name: (c.team_owner ?? c.owner_name) as string | null,
      status: c.status as string,
      budget_inr: c.budget_inr as number | null,
      spend_inr: spend,
      budget_used_pct: c.budget_inr ? round(spend / (c.budget_inr as number)) : null,
      impressions: d.impressions ?? 0,
      clicks: d.clicks ?? 0,
      reported_reach: d.reported_reach ?? 0,
      landing_page_sessions: d.lps ?? 0,
      registration_starts_anon: d.starts ?? 0,
      identified_people: identified,
      registrations,
      confirmed,
      cancelled: r.cancelled ?? 0,
      waitlisted: r.waitlisted ?? 0,
      interested: r.interested ?? 0,
      visitors,
      opt_outs: opt,
      ctr: round(div(d.clicks ?? 0, d.impressions ?? 0)),
      session_to_registration: round(div(registrations, d.lps ?? 0)),
      confirmation_rate: round(div(confirmed, registrations)),
      show_up_rate: postEvent ? round(div(visitors, registrations)) : null,
      opt_out_rate: round(div(opt, identified)),
      cost_per_registration: round(div(spend, registrations), 2),
      cost_per_confirmed: round(div(spend, confirmed), 2),
      cost_per_visitor: postEvent ? round(div(spend, visitors), 2) : null,
      share_of_spend: null, share_of_registrations: null, share_of_visitors: null,
      verdict: "keep", verdict_reasons: [],
    };
  });

  const tot = rows.reduce((a, r) => ({ spend: a.spend + r.spend_inr, regs: a.regs + r.registrations, conf: a.conf + r.confirmed, vis: a.vis + r.visitors }), { spend: 0, regs: 0, conf: 0, vis: 0 });
  const blended = {
    cost_per_registration: round(div(tot.spend, tot.regs), 2),
    cost_per_confirmed: round(div(tot.spend, tot.conf), 2),
    cost_per_visitor: postEvent ? round(div(tot.spend, tot.vis), 2) : null,
    show_up_rate: postEvent ? round(div(tot.vis, tot.regs)) : null,
    confirmation_rate: round(div(tot.conf, tot.regs)),
  };

  const th = {
    scale: num(settings, "scale_cost_ratio"), fix: num(settings, "fix_cost_ratio"), stop: num(settings, "stop_cost_ratio"),
    optout: num(settings, "stop_optout_rate"), quality: num(settings, "min_quality_rate"),
  };
  for (const r of rows) {
    r.share_of_spend = round(div(r.spend_inr, tot.spend));
    r.share_of_registrations = round(div(r.registrations, tot.regs));
    r.share_of_visitors = postEvent ? round(div(r.visitors, tot.vis)) : null;
    Object.assign(r, judge(r, blended, th, postEvent));
  }
  const unattributed = visMap.get(null) ?? 0;
  return { as_of: asOf, rows, blended, unattributed_visitors: unattributed };
}

/** Rule-based verdict. Thresholds live in settings so the team can tune them. */
function judge(
  r: CampaignRow,
  blended: Record<string, number | null>,
  th: { scale: number; fix: number; stop: number; optout: number; quality: number },
  postEvent: boolean,
): { verdict: Verdict; verdict_reasons: string[] } {
  const reasons: string[] = [];
  if (r.registrations < 20) return { verdict: "insufficient_data", verdict_reasons: [`Only ${r.registrations} registrations so far (need ≥ 20 to judge).`] };
  const costKey = postEvent ? "cost_per_visitor" : "cost_per_confirmed";
  const cost = r[costKey];
  const base = blended[costKey];
  const ratio = cost !== null && base ? cost / base : null;
  const quality = postEvent ? r.show_up_rate : r.confirmation_rate;
  const qLabel = postEvent ? "show-up rate (visitors ÷ registrations)" : "confirmation rate";
  const costLabel = postEvent ? "cost per verified visitor" : "cost per confirmed registration";
  const optout = r.opt_out_rate ?? 0;

  if (ratio !== null) reasons.push(`${costLabel} ₹${Math.round(cost!)} is ${ratio.toFixed(2)}× the blended ₹${Math.round(base!)}.`);
  else if (r.spend_inr <= 0) reasons.push("No paid spend posted; judged on quality only.");
  if (quality !== null) reasons.push(`${qLabel} ${(quality * 100).toFixed(0)}% (floor ${(th.quality * 100).toFixed(0)}%).`);
  if (optout >= th.optout / 2) reasons.push(`opt-out rate ${(optout * 100).toFixed(1)}% of identified people (stop at ${(th.optout * 100).toFixed(0)}%).`);

  if ((ratio !== null && ratio >= th.stop) || optout >= th.optout) return { verdict: "stop", verdict_reasons: reasons };
  if ((ratio !== null && ratio >= th.fix) || (quality !== null && quality < th.quality)) return { verdict: "fix", verdict_reasons: reasons };
  if ((ratio === null || ratio <= th.scale) && (quality === null || quality >= th.quality)) return { verdict: "scale", verdict_reasons: reasons };
  return { verdict: "keep", verdict_reasons: reasons };
}

export function getOverview(asOfIn?: string | null) {
  const asOf = normalizeAsOf(asOfIn);
  const db = getDb();
  const cut = cutoff(asOf);
  const p = { cut, asOf };
  const settings = getSettings();
  const ev = getEvent();
  const targets = getTargets(asOf);
  const postEvent = eventStarted(asOf);
  const camp = getCampaignMetrics(asOf);

  const identified = (db.prepare(`SELECT COUNT(*) n FROM people_v WHERE person_type='external' AND first_seen_at <= @cut`).get(p) as { n: number }).n;
  const registrations = (db.prepare(`SELECT COUNT(*) n FROM (${SQL.regs})`).get(p) as { n: number }).n;
  const statusCounts = db.prepare(`SELECT COALESCE(s.status,'interested') status, COUNT(*) n FROM (${SQL.regs}) r
      LEFT JOIN (${SQL.statusAsOf}) s ON s.registration_id = r.registration_id GROUP BY 1`).all(p) as { status: string; n: number }[];
  const status = Object.fromEntries(statusCounts.map((s) => [s.status, s.n])) as Record<string, number>;
  const visitorsRow = db.prepare(`SELECT COUNT(*) n, SUM(CASE WHEN has_registration=0 THEN 1 ELSE 0 END) walkins FROM (${SQL.visitors})`).get(p) as { n: number; walkins: number | null };
  const spend = (db.prepare(`SELECT COALESCE(SUM(marketing_spend_inr),0) s FROM campaign_daily_v WHERE activity_date <= @asOf`).get(p) as { s: number }).s;
  const totals = camp.rows.reduce(
    (a, r) => ({ impressions: a.impressions + r.impressions, clicks: a.clicks + r.clicks, lps: a.lps + r.landing_page_sessions, starts: a.starts + r.registration_starts_anon }),
    { impressions: 0, clicks: 0, lps: 0, starts: 0 },
  );
  const checkinIssues = db.prepare(`SELECT result, verification, COUNT(*) n FROM checkins_v WHERE occurred_at <= @cut
      AND NOT (result='admitted' AND verification='verified') GROUP BY 1,2`).all(p);
  const nonExternalAdmits = (db.prepare(`SELECT COUNT(DISTINCT c.person_id) n FROM checkins_v c JOIN people_v pp ON pp.person_id=c.person_id
      WHERE pp.person_type <> 'external' AND c.result='admitted' AND c.occurred_at <= @cut`).get(p) as { n: number }).n;
  const rawDupes = db.prepare(`SELECT 'campaign_daily' t, (SELECT COUNT(*) FROM campaign_daily) - (SELECT COUNT(*) FROM campaign_daily_v) n
      UNION ALL SELECT 'registration_history', (SELECT COUNT(*) FROM registration_history) - (SELECT COUNT(*) FROM registration_history_v)
      UNION ALL SELECT 'checkins', (SELECT COUNT(*) FROM checkins) - (SELECT COUNT(*) FROM checkins_v)`).all();

  // Projection (pre-event only): 14-day registration run-rate carried to event start.
  const eventDate = ev.event_starts_at.slice(0, 10);
  const daysLeft = Math.max(0, Math.round((Date.parse(eventDate) - Date.parse(asOf)) / 86400000));
  const regsLast14 = (db.prepare(`SELECT COUNT(*) n FROM (${SQL.regs}) WHERE registered_at > @from`).get({ ...p, from: `${shiftDate(asOf, -14)}T23:59:59+05:30` }) as { n: number }).n;
  const runRate = regsLast14 / 14;
  const confRate = registrations ? (status.confirmed ?? 0) / registrations : 0;
  const showRate = num(settings, "show_rate_assumption");
  const walkins = num(settings, "walkin_assumption");
  const projection = postEvent
    ? { basis: "actual", registrations, visitors: visitorsRow.n, note: "Event has started; figures are actuals, not projections." }
    : {
        basis: "projection",
        days_to_event: daysLeft,
        registration_run_rate_per_day_14d: round(runRate, 2),
        registrations: Math.round(registrations + runRate * daysLeft),
        confirmed: Math.round((status.confirmed ?? 0) + runRate * daysLeft * confRate),
        visitors: Math.round(((status.confirmed ?? 0) + runRate * daysLeft * confRate) * showRate + walkins),
        assumptions: { show_rate_assumption: showRate, walkin_assumption: walkins, confirmation_rate_observed: round(confRate) },
        note: "Projection = current + 14-day run-rate × days left; visitors = projected confirmed × show-rate assumption + walk-in assumption. Assumptions are editable in Data → Settings.",
      };

  const required = !postEvent && daysLeft > 0
    ? { registrations_per_day_needed: round(Math.max(0, targets.registration_goal - registrations) / daysLeft, 1) }
    : null;

  return {
    event: ev,
    as_of: asOf,
    phase: postEvent ? "post_event" : "pre_event",
    targets,
    actuals: {
      identified_external_people: identified,
      registrations,
      registration_status: status,
      verified_visitors: visitorsRow.n,
      walk_in_visitors: visitorsRow.walkins ?? 0,
      attributed_visitors: visitorsRow.n - (visitorsRow.walkins ?? 0),
      marketing_spend_inr: spend,
    },
    attainment: {
      identified_people: round(identified / targets.identified_external_people_goal),
      registrations: round(registrations / targets.registration_goal),
      visitors: round(visitorsRow.n / targets.unique_external_visitors_goal),
      budget_used: round(spend / targets.marketing_budget_inr),
    },
    funnel: [
      { stage: "Impressions", value: totals.impressions, kind: "anonymous events" },
      { stage: "Clicks", value: totals.clicks, kind: "anonymous events" },
      { stage: "Landing-page sessions", value: totals.lps, kind: "anonymous sessions" },
      { stage: "Registration starts", value: totals.starts, kind: "anonymous form starts" },
      { stage: "Identified people", value: identified, kind: "distinct people" },
      { stage: "Registrations", value: registrations, kind: "distinct people" },
      { stage: "Confirmed (current)", value: status.confirmed ?? 0, kind: "distinct people" },
      { stage: "Verified visitors", value: visitorsRow.n, kind: "distinct people" },
    ],
    blended: camp.blended,
    projection,
    required,
    data_quality: { duplicate_rows_removed: rawDupes, excluded_checkins: checkinIssues, non_external_people_admitted: nonExternalAdmits },
  };
}

export function shiftDate(d: string, days: number): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

/** Daily or weekly series of registrations, identified people, spend, visitors (optionally one campaign). */
export function getTimeSeries(opts: { asOf?: string | null; granularity?: "day" | "week"; campaignId?: string | null }) {
  const asOf = normalizeAsOf(opts.asOf);
  const db = getDb();
  const cut = cutoff(asOf);
  const ev = getEvent();
  const cid = opts.campaignId ?? null;
  const p = { cut, asOf, cid };
  const byDay = new Map<string, { date: string; registrations: number; identified_people: number; spend_inr: number; landing_page_sessions: number; visitors: number; cancellations: number }>();
  const get = (d: string) => {
    if (!byDay.has(d)) byDay.set(d, { date: d, registrations: 0, identified_people: 0, spend_inr: 0, landing_page_sessions: 0, visitors: 0, cancellations: 0 });
    return byDay.get(d)!;
  };
  for (let d = ev.history_start; d <= asOf; d = shiftDate(d, 1)) get(d);
  for (const r of db.prepare(`SELECT substr(registered_at,1,10) d, COUNT(*) n FROM (${SQL.regs}) WHERE (@cid IS NULL OR campaign_id=@cid) GROUP BY 1`).all(p) as { d: string; n: number }[]) get(r.d).registrations = r.n;
  for (const r of db.prepare(`SELECT substr(first_seen_at,1,10) d, COUNT(*) n FROM people_v WHERE person_type='external' AND first_seen_at <= @cut AND (@cid IS NULL OR first_campaign_id=@cid) GROUP BY 1`).all(p) as { d: string; n: number }[]) get(r.d).identified_people = r.n;
  for (const r of db.prepare(`SELECT activity_date d, SUM(marketing_spend_inr) s, SUM(landing_page_sessions) l FROM campaign_daily_v WHERE activity_date <= @asOf AND (@cid IS NULL OR campaign_id=@cid) GROUP BY 1`).all(p) as { d: string; s: number; l: number }[]) { get(r.d).spend_inr = r.s; get(r.d).landing_page_sessions = r.l; }
  for (const r of db.prepare(`SELECT substr(first_admit,1,10) d, COUNT(*) n FROM (${SQL.visitors}) WHERE (@cid IS NULL OR campaign_id IS @cid) GROUP BY 1`).all(p) as { d: string; n: number }[]) get(r.d).visitors = r.n;
  for (const r of db.prepare(`SELECT substr(effective_at,1,10) d, COUNT(*) n FROM registration_history_v h WHERE status='cancelled' AND effective_at <= @cut
      AND (@cid IS NULL OR campaign_id=@cid) AND person_id IN (SELECT person_id FROM people_v WHERE person_type='external') GROUP BY 1`).all(p) as { d: string; n: number }[]) get(r.d).cancellations = r.n;

  let days = [...byDay.values()].filter((d) => d.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
  // cumulative columns for pacing charts
  let cr = 0, cs = 0, cv = 0;
  const withCum = days.map((d) => ({ ...d, cum_registrations: (cr += d.registrations), cum_spend_inr: (cs += d.spend_inr), cum_visitors: (cv += d.visitors) }));
  if (opts.granularity !== "week") return { as_of: asOf, granularity: "day", campaign_id: cid, series: withCum };
  const weeks = new Map<string, Record<string, number | string>>();
  for (const d of withCum) {
    const wk = weekStart(d.date);
    const w = weeks.get(wk) ?? { week_start: wk, registrations: 0, identified_people: 0, spend_inr: 0, landing_page_sessions: 0, visitors: 0, cancellations: 0 };
    for (const k of ["registrations", "identified_people", "spend_inr", "landing_page_sessions", "visitors", "cancellations"] as const) w[k] = (w[k] as number) + d[k];
    weeks.set(wk, w);
  }
  days = [];
  const series = [...weeks.values()].map((w) => ({
    ...w,
    cost_per_registration: (w.registrations as number) ? Math.round((w.spend_inr as number) / (w.registrations as number)) : null,
  }));
  return { as_of: asOf, granularity: "week", campaign_id: cid, series };
}

function weekStart(d: string) {
  const t = new Date(`${d}T00:00:00Z`);
  const dow = (t.getUTCDay() + 6) % 7; // Monday = 0
  t.setUTCDate(t.getUTCDate() - dow);
  return t.toISOString().slice(0, 10);
}

export interface Finding {
  severity: "high" | "medium" | "low";
  area: string;
  campaign_id?: string;
  finding: string;
  evidence: string;
  suggested_action: string;
}

/** Rule-based diagnosis: bottlenecks, pacing, efficiency gaps, trend breaks, data quality. */
export function getDiagnostics(asOfIn?: string | null) {
  const asOf = normalizeAsOf(asOfIn);
  const ov = getOverview(asOf);
  const camp = getCampaignMetrics(asOf);
  const findings: Finding[] = [];
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(0)}%`);

  // 1. Target attainment & pacing
  if (ov.phase === "pre_event" && ov.projection.basis === "projection") {
    const pj = ov.projection as { registrations: number; visitors: number; registration_run_rate_per_day_14d: number | null };
    if (pj.registrations < ov.targets.registration_goal)
      findings.push({ severity: "high", area: "pacing", finding: `Registrations projected to miss goal (${pj.registrations} vs ${ov.targets.registration_goal}).`,
        evidence: `14-day run-rate ${pj.registration_run_rate_per_day_14d}/day; need ${ov.required?.registrations_per_day_needed}/day.`,
        suggested_action: "Shift budget toward the lowest cost-per-confirmed campaigns and add a referral push." });
    if (pj.visitors < ov.targets.unique_external_visitors_goal)
      findings.push({ severity: "high", area: "pacing", finding: `Visitors projected below goal (${pj.visitors} vs ${ov.targets.unique_external_visitors_goal}).`,
        evidence: "Projection uses the show-rate and walk-in assumptions (editable).", suggested_action: "Add confirmation reminders to lift show-up, not only registrations." });
  } else {
    for (const [k, goalKey, label] of [["registrations", "registration_goal", "Registrations"], ["verified_visitors", "unique_external_visitors_goal", "Verified visitors"], ["identified_external_people", "identified_external_people_goal", "Identified people"]] as const) {
      const a = ov.actuals[k]; const g = ov.targets[goalKey];
      if (a < g) findings.push({ severity: k === "verified_visitors" ? "high" : "medium", area: "targets", finding: `${label} finished at ${a} vs goal ${g} (${pct(a / g)}).`, evidence: `Target version "${ov.targets.target_version}".`, suggested_action: "Use per-campaign efficiency below to decide where next year's budget goes." });
    }
  }
  const budgetUsed = ov.attainment.budget_used ?? 0;
  if (budgetUsed > 1) findings.push({ severity: "high", area: "budget", finding: `Spend exceeds approved budget (${pct(budgetUsed)}).`, evidence: `₹${ov.actuals.marketing_spend_inr} vs ₹${ov.targets.marketing_budget_inr}.`, suggested_action: "Freeze discretionary spend on stop/fix campaigns." });

  // 2. Funnel bottleneck: identified -> registered -> confirmed -> visited
  const status = ov.actuals.registration_status;
  const stages: [string, number, number][] = [
    ["identified → registered", ov.actuals.registrations, ov.actuals.identified_external_people],
    ["registered → confirmed", status.confirmed ?? 0, ov.actuals.registrations],
  ];
  if (ov.phase === "post_event") stages.push(["confirmed → attended", ov.actuals.attributed_visitors, status.confirmed ?? 0]);
  const worst = stages.map(([s, a, b]) => ({ s, r: b ? a / b : 1 })).sort((a, b) => a.r - b.r)[0];
  if (worst) findings.push({ severity: "medium", area: "funnel", finding: `Weakest identified-funnel step: ${worst.s} at ${pct(worst.r)}.`, evidence: stages.map(([s, a, b]) => `${s}: ${a}/${b}`).join("; "), suggested_action: worst.s.includes("attended") ? "Reminder + calendar-hold sequence for confirmed registrants of low show-up campaigns." : "Simplify registration and follow up with identified-but-unregistered people." });

  // 3. Campaign-level verdicts
  for (const r of camp.rows) {
    if (r.verdict === "stop" || r.verdict === "fix")
      findings.push({ severity: r.verdict === "stop" ? "high" : "medium", area: "campaign", campaign_id: r.campaign_id, finding: `${r.campaign_name}: ${r.verdict.toUpperCase()}`, evidence: r.verdict_reasons.join(" "), suggested_action: r.verdict === "stop" ? "Pause new spend; move budget to scale-verdict campaigns; keep only retargeting of already-registered people." : "Change creative/targeting and re-test for 7 days against the thresholds." });
    if (r.verdict === "scale") findings.push({ severity: "low", area: "campaign", campaign_id: r.campaign_id, finding: `${r.campaign_name}: SCALE`, evidence: r.verdict_reasons.join(" "), suggested_action: "Increase budget in 20–30% steps while cost stays below the scale threshold." });
    if (r.budget_used_pct !== null && r.budget_used_pct > 1) findings.push({ severity: "medium", area: "budget", campaign_id: r.campaign_id, finding: `${r.campaign_name} is over its planned allocation (${pct(r.budget_used_pct)}).`, evidence: `₹${r.spend_inr} spent of ₹${r.budget_inr}.`, suggested_action: "Rebalance allocations or approve the overrun explicitly." });
  }

  // 4. Trend break: last full 7 days vs prior 7 days, registrations vs spend
  const ts = getTimeSeries({ asOf, granularity: "day" }).series as { date: string; registrations: number; spend_inr: number }[];
  const last = ts.filter((d) => d.date > shiftDate(asOf, -7));
  const prev = ts.filter((d) => d.date > shiftDate(asOf, -14) && d.date <= shiftDate(asOf, -7));
  const sum = (a: typeof ts, k: "registrations" | "spend_inr") => a.reduce((s, d) => s + d[k], 0);
  if (prev.length === 7 && sum(prev, "registrations") > 0) {
    const regChange = sum(last, "registrations") / sum(prev, "registrations") - 1;
    const spendChange = sum(prev, "spend_inr") ? sum(last, "spend_inr") / sum(prev, "spend_inr") - 1 : 0;
    if (regChange < -0.25 && ov.phase === "pre_event")
      findings.push({ severity: "high", area: "trend", finding: `Registrations fell ${pct(-regChange)} week-over-week.`, evidence: `Last 7d ${sum(last, "registrations")} vs prior ${sum(prev, "registrations")}; spend change ${pct(spendChange)}.`, suggested_action: spendChange >= 0 ? "Spend held while results fell: diminishing returns or creative fatigue — refresh creative or reallocate." : "Results fell with spend — check whether the spend cut was intentional." });
  }

  // 5. Data-quality notes
  const dq = ov.data_quality;
  const excluded = (dq.excluded_checkins as { result: string; verification: string; n: number }[]).reduce((a, r) => a + r.n, 0);
  if (excluded) findings.push({ severity: "low", area: "data_quality", finding: `${excluded} check-in records excluded (denied, pending or unverified).`, evidence: JSON.stringify(dq.excluded_checkins), suggested_action: "Audit the gate process for the campaign(s) involved." });

  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return { as_of: asOf, phase: ov.phase, findings };
}

/**
 * Budget reallocation simulator. Assumes diminishing returns:
 *   outcome(b) = outcome0 × (b / spend0) ^ elasticity
 * where outcome0 is the campaign's current verified visitors (post-event) or
 * projected visitors from confirmed registrations (pre-event). Assumption, not fact.
 */
export function simulateBudget(changes: { campaign_id: string; new_budget_inr: number }[], asOfIn?: string | null) {
  const asOf = normalizeAsOf(asOfIn);
  const camp = getCampaignMetrics(asOf);
  const s = getSettings();
  const e = num(s, "budget_elasticity");
  const showRate = num(s, "show_rate_assumption");
  const post = camp.rows.some((r) => r.show_up_rate !== null);
  const rows = camp.rows.map((r) => {
    const change = changes.find((c) => c.campaign_id === r.campaign_id);
    const base = post ? r.visitors : Math.round(r.confirmed * showRate);
    const spend0 = Math.max(r.spend_inr, 0);
    const newB = change ? Math.max(0, change.new_budget_inr) : spend0;
    let projected = base;
    let note = "unchanged";
    if (change) {
      if (spend0 <= 0) { projected = base; note = "no paid spend baseline: cannot model budget response"; }
      else { projected = Math.round(base * Math.pow(newB / spend0, e)); note = `base × (${newB}/${spend0})^${e}`; }
    }
    return { campaign_id: r.campaign_id, campaign_name: r.campaign_name, current_spend_inr: spend0, new_budget_inr: newB, baseline_visitors: base, projected_visitors: projected, delta_visitors: projected - base, note };
  });
  const before = rows.reduce((a, r) => a + r.baseline_visitors, 0);
  const after = rows.reduce((a, r) => a + r.projected_visitors, 0);
  return {
    as_of: asOf,
    basis: post ? "actual verified visitors" : `confirmed registrations × show-rate assumption ${showRate}`,
    elasticity_assumption: e,
    total_budget_before: rows.reduce((a, r) => a + r.current_spend_inr, 0),
    total_budget_after: rows.reduce((a, r) => a + r.new_budget_inr, 0),
    visitors_before: before,
    visitors_after: after,
    delta_visitors: after - before,
    rows,
    caveat: "Model assumption: response follows a power curve fitted to nothing but each campaign's own average cost. Treat as directional; validate with a 7-day test before committing.",
  };
}
