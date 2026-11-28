import { z } from "zod";
import { audit, getDb, isSeeded, nowIso, SOURCE_XLSX } from "./db";
import { importWorkbook } from "./importer";

let seeding: Promise<unknown> | null = null;
/** First request on an empty DB imports the bundled source workbook. */
export async function ensureSeeded() {
  if (isSeeded()) return;
  seeding ??= importWorkbook(SOURCE_XLSX, { resetApp: true, actor: "auto-seed" }).finally(() => (seeding = null));
  await seeding;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const TaskInput = z.object({
  title: z.string().trim().min(3).max(140),
  description: z.string().max(2000).nullable().optional(),
  campaign_id: z.string().nullable().optional(),
  owner_id: z.string().nullable().optional(),
  due_date: isoDate.nullable().optional(),
  status: z.enum(["todo", "in_progress", "blocked", "done"]).optional(),
  priority: z.enum(["high", "medium", "low"]).optional(),
  source: z.enum(["manual", "ai_copilot", "simulated"]).optional(),
});

function checkRefs(v: { campaign_id?: string | null; owner_id?: string | null }) {
  const db = getDb();
  if (v.campaign_id && !db.prepare("SELECT 1 FROM campaigns WHERE campaign_id=?").get(v.campaign_id)) throw new Error(`Unknown campaign ${v.campaign_id}`);
  if (v.owner_id && !db.prepare("SELECT 1 FROM team WHERE owner_id=?").get(v.owner_id)) throw new Error(`Unknown owner ${v.owner_id}`);
}

export function createTask(input: z.infer<typeof TaskInput>, actor: string) {
  const v = TaskInput.parse(input);
  checkRefs(v);
  const t = nowIso();
  const r = getDb().prepare(`INSERT INTO tasks(title, description, campaign_id, owner_id, due_date, status, priority, source, created_at, updated_at)
    VALUES (@title, @description, @campaign_id, @owner_id, @due_date, @status, @priority, @source, @t, @t)`).run({
    title: v.title, description: v.description ?? null, campaign_id: v.campaign_id ?? null, owner_id: v.owner_id ?? null,
    due_date: v.due_date ?? null, status: v.status ?? "todo", priority: v.priority ?? "medium", source: v.source ?? "manual", t,
  });
  audit(actor, "create", "task", String(r.lastInsertRowid), v);
  return getDb().prepare("SELECT * FROM tasks WHERE task_id=?").get(r.lastInsertRowid);
}

export function updateTask(id: number, patch: Partial<z.infer<typeof TaskInput>>, actor: string) {
  const v = TaskInput.partial().parse(patch);
  checkRefs(v);
  const keys = Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined);
  if (!keys.length) throw new Error("No fields to update");
  const db = getDb();
  const before = db.prepare("SELECT * FROM tasks WHERE task_id=?").get(id);
  if (!before) throw new Error(`Task ${id} not found`);
  db.prepare(`UPDATE tasks SET ${keys.map((k) => `${k}=@${k}`).join(", ")}, updated_at=@u WHERE task_id=@id`).run({ ...v, u: nowIso(), id });
  audit(actor, "update", "task", String(id), v);
  return db.prepare("SELECT * FROM tasks WHERE task_id=?").get(id);
}

export function deleteTask(id: number, actor: string) {
  const r = getDb().prepare("DELETE FROM tasks WHERE task_id=?").run(id);
  if (!r.changes) throw new Error(`Task ${id} not found`);
  audit(actor, "delete", "task", String(id), null);
}

export const CampaignPatch = z.object({
  campaign_name: z.string().trim().min(2).max(80).optional(),
  channel: z.string().max(40).optional(),
  target_audience: z.string().max(300).optional(),
  objective: z.string().max(300).optional(),
  status: z.enum(["planned", "active", "paused", "stopped"]).optional(),
  budget_inr: z.number().min(0).nullable().optional(),
  owner_id: z.string().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

export function updateCampaign(id: string, patch: z.infer<typeof CampaignPatch>, actor: string) {
  const v = CampaignPatch.parse(patch);
  checkRefs({ owner_id: v.owner_id });
  const db = getDb();
  const before = db.prepare("SELECT * FROM campaigns WHERE campaign_id=?").get(id) as Record<string, unknown> | undefined;
  if (!before) throw new Error(`Campaign ${id} not found`);
  const keys = Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined);
  if (!keys.length) throw new Error("No fields to update");
  const extra: Record<string, unknown> = {};
  if (v.owner_id) extra.owner_name = (db.prepare("SELECT owner_name FROM team WHERE owner_id=?").get(v.owner_id) as { owner_name: string }).owner_name;
  const all = { ...v, ...extra };
  const cols = Object.keys(all).filter((k) => (all as Record<string, unknown>)[k] !== undefined);
  db.prepare(`UPDATE campaigns SET ${cols.map((k) => `${k}=@${k}`).join(", ")}, updated_at=@u WHERE campaign_id=@id`).run({ ...all, u: nowIso(), id });
  audit(actor, "update", "campaign", id, { before: Object.fromEntries(keys.map((k) => [k, before[k]])), after: v });
  return db.prepare("SELECT * FROM campaigns WHERE campaign_id=?").get(id);
}

export const CampaignCreate = z.object({
  campaign_name: z.string().trim().min(2).max(80),
  channel: z.string().max(40),
  target_audience: z.string().max(300).optional(),
  objective: z.string().max(300).optional(),
  owner_id: z.string(),
  budget_inr: z.number().min(0).optional(),
  status: z.enum(["planned", "active", "paused", "stopped"]).optional(),
  planned_start_at: isoDate.optional(),
  planned_end_at: isoDate.optional(),
});

export function createCampaign(input: z.infer<typeof CampaignCreate>, actor: string) {
  const v = CampaignCreate.parse(input);
  checkRefs({ owner_id: v.owner_id });
  const db = getDb();
  const ids = (db.prepare("SELECT campaign_id FROM campaigns").all() as { campaign_id: string }[]).map((r) => Number(r.campaign_id.replace(/\D/g, "")) || 0);
  const id = `C${String(Math.max(0, ...ids) + 1).padStart(2, "0")}`;
  const owner = db.prepare("SELECT owner_name FROM team WHERE owner_id=?").get(v.owner_id) as { owner_name: string };
  const t = nowIso();
  db.prepare(`INSERT INTO campaigns(campaign_id, campaign_name, channel, target_audience, objective, owner_name, owner_id, created_at,
      planned_start_at, planned_end_at, status, budget_inr, origin, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'app',?)`).run(
    id, v.campaign_name, v.channel, v.target_audience ?? null, v.objective ?? null, owner.owner_name, v.owner_id, t,
    v.planned_start_at ? `${v.planned_start_at}T09:00:00+05:30` : null, v.planned_end_at ? `${v.planned_end_at}T20:00:00+05:30` : null,
    v.status ?? "planned", v.budget_inr ?? 0, t,
  );
  audit(actor, "create", "campaign", id, v);
  return db.prepare("SELECT * FROM campaigns WHERE campaign_id=?").get(id);
}

export const DailyInput = z.object({
  campaign_id: z.string(),
  activity_date: isoDate,
  impressions: z.number().min(0).default(0),
  clicks: z.number().min(0).default(0),
  reported_reach: z.number().min(0).default(0),
  landing_page_sessions: z.number().min(0).default(0),
  registration_starts: z.number().min(0).default(0),
  marketing_spend_inr: z.number().int(),
  platform: z.string().max(60).default("manual entry"),
});

export function upsertDaily(input: z.input<typeof DailyInput>, actor: string, activityId?: string) {
  const v = DailyInput.parse(input);
  const db = getDb();
  const c = db.prepare("SELECT campaign_name, owner_name, owner_id FROM campaigns WHERE campaign_id=?").get(v.campaign_id) as Record<string, string> | undefined;
  if (!c) throw new Error(`Unknown campaign ${v.campaign_id}`);
  if (activityId) {
    // edit applies to every raw copy of the stable ID, so dedupe stays consistent
    const r = db.prepare(`UPDATE campaign_daily SET activity_date=@activity_date, impressions=@impressions, clicks=@clicks, reported_reach=@reported_reach,
        landing_page_sessions=@landing_page_sessions, registration_starts=@registration_starts, marketing_spend_inr=@marketing_spend_inr, platform=@platform
        WHERE activity_id=@id`).run({ ...v, id: activityId });
    if (!r.changes) throw new Error(`Activity ${activityId} not found`);
    audit(actor, "update", "campaign_daily", activityId, v);
    return db.prepare("SELECT * FROM campaign_daily_v WHERE activity_id=?").get(activityId);
  }
  const n = (db.prepare("SELECT COUNT(*) n FROM campaign_daily WHERE origin='app'").get() as { n: number }).n + 1;
  const id = `AD-${v.campaign_id}-${v.activity_date.slice(5).replace("-", "")}-M${n}`;
  db.prepare(`INSERT INTO campaign_daily(campaign_name, owner_name, activity_date, impressions, clicks, reported_reach, landing_page_sessions,
      registration_starts, marketing_spend_inr, platform, activity_id, campaign_id, owner_id, origin)
    VALUES (@cn, @on, @activity_date, @impressions, @clicks, @reported_reach, @landing_page_sessions, @registration_starts, @marketing_spend_inr, @platform, @id, @campaign_id, @oid, 'app')`)
    .run({ ...v, cn: c.campaign_name, on: c.owner_name, oid: c.owner_id, id });
  audit(actor, "create", "campaign_daily", id, v);
  return db.prepare("SELECT * FROM campaign_daily_v WHERE activity_id=?").get(id);
}

export function deleteDaily(activityId: string, actor: string) {
  const r = getDb().prepare("DELETE FROM campaign_daily WHERE activity_id=?").run(activityId);
  if (!r.changes) throw new Error(`Activity ${activityId} not found`);
  audit(actor, "delete", "campaign_daily", activityId, null);
}

export const TargetInput = z.object({
  effective_at: isoDate,
  identified_external_people_goal: z.number().min(0),
  registration_goal: z.number().min(0),
  unique_external_visitors_goal: z.number().min(0),
  marketing_budget_inr: z.number().min(0),
  target_version: z.string().trim().min(2).max(80),
});

export function addTargetVersion(input: z.infer<typeof TargetInput>, actor: string) {
  const v = TargetInput.parse(input);
  getDb().prepare(`INSERT INTO targets(effective_at, identified_external_people_goal, registration_goal, unique_external_visitors_goal, marketing_budget_inr, target_version, origin)
    VALUES (?,?,?,?,?,?,'app')`).run(`${v.effective_at}T00:00:00+05:30`, v.identified_external_people_goal, v.registration_goal, v.unique_external_visitors_goal, v.marketing_budget_inr, v.target_version);
  audit(actor, "create", "targets", v.target_version, v);
}

export function updateSettings(patch: Record<string, string>, actor: string) {
  const db = getDb();
  const allowed = new Set((db.prepare("SELECT key FROM settings").all() as { key: string }[]).map((r) => r.key));
  for (const [k, v] of Object.entries(patch)) {
    if (!allowed.has(k)) throw new Error(`Unknown setting ${k}`);
    if (k === "as_of" ? !/^\d{4}-\d{2}-\d{2}$/.test(v) : !Number.isFinite(Number(v))) throw new Error(`Invalid value for ${k}`);
  }
  const up = db.prepare("UPDATE settings SET value=? WHERE key=?");
  db.transaction(() => { for (const [k, v] of Object.entries(patch)) up.run(String(v), k); })();
  if (Object.keys(patch).some((k) => k !== "as_of")) audit(actor, "update", "settings", null, patch);
}

/** Apply or reject an AI proposal. The copilot never writes directly. */
export function resolveProposal(id: string, action: "confirm" | "reject", edits?: Record<string, unknown>) {
  const db = getDb();
  const p = db.prepare("SELECT * FROM proposals WHERE id=?").get(id) as { id: string; kind: string; payload: string; rationale: string | null; status: string } | undefined;
  if (!p) throw new Error("Proposal not found");
  if (p.status !== "pending") throw new Error(`Proposal already ${p.status}`);
  let result: unknown = null;
  if (action === "confirm") {
    const payload = { ...JSON.parse(p.payload), ...(edits ?? {}) };
    if (p.kind === "task") {
      result = createTask({ ...payload, source: "ai_copilot" }, "user (via AI copilot)");
    } else if (p.kind === "campaign_update") {
      const { campaign_id, current: _current, ...patch } = payload;
      void _current;
      result = updateCampaign(campaign_id, patch, "user (via AI copilot)");
    }
  }
  db.prepare("UPDATE proposals SET status=?, resolved_at=? WHERE id=?").run(action === "confirm" ? "confirmed" : "rejected", nowIso(), id);
  // Let the copilot know the outcome on its next turn.
  const conv = db.prepare("SELECT api_messages FROM proposals p JOIN conversations c ON c.id = p.conversation_id WHERE p.id=?").get(id) as { api_messages: string } | undefined;
  if (conv) {
    const api = JSON.parse(conv.api_messages);
    api.push({ role: "user", content: [{ type: "text", text: `[System note: the user ${action === "confirm" ? "CONFIRMED" : "REJECTED"} proposal ${id} (${p.kind}).${action === "confirm" ? " It has been saved." : " Nothing was saved."}]` }] });
    db.prepare("UPDATE conversations SET api_messages=? WHERE id=(SELECT conversation_id FROM proposals WHERE id=?)").run(JSON.stringify(api), id);
  }
  return { status: action === "confirm" ? "confirmed" : "rejected", result };
}
