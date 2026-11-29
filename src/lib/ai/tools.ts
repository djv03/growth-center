import type { FunctionDeclaration } from "@google/genai";
import { z } from "zod";
import { randomUUID } from "crypto";
import { getDb, getReadonlyDb, nowIso } from "../db";
import { getCampaignMetrics, getDiagnostics, getOverview, getTimeSeries, simulateBudget, normalizeAsOf } from "../metrics";

const asOf = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Snapshot date YYYY-MM-DD (end of day IST). Omit to use the dashboard's current as-of date.");

/** Zod schemas are the single source of truth for validation; JSON schemas are derived for the API. */
const schemas = {
  get_overview: z.object({ as_of: asOf }),
  get_campaign_performance: z.object({ as_of: asOf, campaign_id: z.string().optional().describe("e.g. C02. Omit for all campaigns.") }),
  get_time_series: z.object({
    as_of: asOf,
    granularity: z.enum(["day", "week"]).describe("day or week (weeks start Monday)"),
    campaign_id: z.string().optional().describe("Limit to one campaign; omit for all."),
  }),
  get_diagnostics: z.object({ as_of: asOf }),
  simulate_budget_reallocation: z.object({
    as_of: asOf,
    changes: z.array(z.object({ campaign_id: z.string(), new_budget_inr: z.number().min(0) })).min(1),
  }),
  list_tasks: z.object({
    status: z.enum(["todo", "in_progress", "blocked", "done"]).optional(),
    campaign_id: z.string().optional(),
    owner_id: z.string().optional(),
    overdue_only: z.boolean().optional().describe("Only tasks whose due_date is before the as-of date and not done."),
  }),
  query_data: z.object({
    sql: z.string().describe("A single read-only SELECT (or WITH ... SELECT) statement in SQLite dialect."),
    purpose: z.string().describe("One line: what question this query answers."),
  }),
  propose_task: z.object({
    title: z.string().min(3).max(140),
    description: z.string().max(1000).describe("What to do and the evidence behind it."),
    campaign_id: z.string().nullable().describe("Campaign the task belongs to, or null."),
    owner_id: z.string().nullable().describe("Team member id (e.g. T03), or null if unknown."),
    due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    priority: z.enum(["high", "medium", "low"]),
  }),
  propose_campaign_update: z.object({
    campaign_id: z.string(),
    status: z.enum(["planned", "active", "paused", "stopped"]).optional(),
    budget_inr: z.number().min(0).optional().describe("New planned budget allocation in INR."),
    owner_id: z.string().optional(),
    rationale: z.string().describe("Evidence-based reason for the change."),
  }),
} as const;

export type ToolName = keyof typeof schemas;

const descriptions: Record<ToolName, string> = {
  get_overview:
    "Targets vs actuals for the selected snapshot: identified people, registrations (with status split), verified visitors, spend vs budget, full funnel, blended costs, projection (pre-event) and data-quality notes. Start here for any 'how are we doing' question.",
  get_campaign_performance:
    "Per-campaign funnel and efficiency: spend, budget, impressions, clicks, sessions, identified people, registrations, confirmed/cancelled/waitlisted, verified visitors, opt-outs, CTR, conversion rates, cost per registration/confirmed/visitor, shares, and the rule-based verdict (scale/keep/fix/stop) with reasons.",
  get_time_series:
    "Daily or weekly series of registrations, identified people, spend, landing-page sessions, verified visitors and cancellations (optionally for one campaign). Use for trends, week-over-week changes and pacing.",
  get_diagnostics:
    "Rule-based diagnosis: pacing vs goal, funnel bottleneck, campaign verdicts, week-over-week trend breaks, budget overruns and data-quality issues, each with evidence and a suggested action.",
  simulate_budget_reallocation:
    "What-if: projected visitors if campaigns' budgets change. Uses a diminishing-returns ASSUMPTION (elasticity in settings). Always report the result as an estimate and mention the assumption.",
  list_tasks: "List action items from the management tool with owner, campaign, due date, status, priority and source.",
  query_data:
    "Run a read-only SQL query against the app database for questions the other tools don't cover. Max 200 rows returned. See the schema in the system prompt. You must apply the business rules yourself (dedupe views, external people, admitted+verified, as-of cutoff).",
  propose_task:
    "Propose a new action item. This does NOT save anything: it shows the user a confirmation card and the task is created only if they confirm. Use when the user asks to turn an insight into an action, or when you recommend an action and the user agrees.",
  propose_campaign_update:
    "Propose changing a campaign's status, planned budget or owner. Include ONLY the fields the user asked to change; omit the others (omitted fields stay unchanged). Does NOT apply the change: the user must confirm the card in the UI.",
};

/** Gemini function declarations; parameters are passed as plain JSON Schema. */
export const functionDeclarations: FunctionDeclaration[] = (Object.keys(schemas) as ToolName[]).map((name) => ({
  name,
  description: descriptions[name],
  parametersJsonSchema: zodToJsonSchema(schemas[name]),
}));

/** Minimal zod(v3) -> JSON Schema converter for the shapes used above. */
function zodToJsonSchema(s: z.ZodTypeAny): Record<string, unknown> {
  const desc = s.description ? { description: s.description } : {};
  if (s instanceof z.ZodOptional) return { ...zodToJsonSchema(s.unwrap()), ...desc };
  if (s instanceof z.ZodNullable) {
    const inner = zodToJsonSchema(s.unwrap());
    return { ...inner, type: [inner.type as string, "null"], ...desc };
  }
  if (s instanceof z.ZodObject) {
    const shape = s.shape as Record<string, z.ZodTypeAny>;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [k, v] of Object.entries(shape)) {
      properties[k] = zodToJsonSchema(v);
      if (!(v instanceof z.ZodOptional)) required.push(k);
    }
    return { type: "object", properties, required, additionalProperties: false, ...desc };
  }
  if (s instanceof z.ZodArray) return { type: "array", items: zodToJsonSchema(s.element), ...desc };
  if (s instanceof z.ZodEnum) return { type: "string", enum: s.options, ...desc };
  if (s instanceof z.ZodString) return { type: "string", ...desc };
  if (s instanceof z.ZodNumber) return { type: "number", ...desc };
  if (s instanceof z.ZodBoolean) return { type: "boolean", ...desc };
  return { ...desc };
}

export interface ToolContext {
  conversationId: string;
  asOf: string;
}

export interface ToolOutcome {
  content: string;
  isError?: boolean;
  proposal?: { id: string; kind: string; payload: Record<string, unknown>; rationale: string | null };
}

const FORBIDDEN_SQL = /\b(insert|update|delete|drop|alter|create|replace|attach|detach|pragma|vacuum|reindex)\b/i;

export function runTool(name: string, rawInput: unknown, ctx: ToolContext): ToolOutcome {
  if (!(name in schemas)) return { content: `Unknown tool ${name}`, isError: true };
  const parsed = schemas[name as ToolName].safeParse(rawInput);
  if (!parsed.success) return { content: `Invalid input: ${parsed.error.message}`, isError: true };
  const input = parsed.data as Record<string, unknown>;
  const snap = (input.as_of as string | undefined) ?? ctx.asOf;

  try {
    switch (name as ToolName) {
      case "get_overview":
        return json(getOverview(snap));
      case "get_campaign_performance": {
        const m = getCampaignMetrics(snap);
        const id = input.campaign_id as string | undefined;
        if (id) {
          const row = m.rows.find((r) => r.campaign_id.toLowerCase() === id.toLowerCase());
          if (!row) return { content: `No campaign with id ${id}. Known ids: ${m.rows.map((r) => r.campaign_id).join(", ")}`, isError: true };
          return json({ as_of: m.as_of, blended: m.blended, campaign: row });
        }
        return json(m);
      }
      case "get_time_series":
        return json(getTimeSeries({ asOf: snap, granularity: input.granularity as "day" | "week", campaignId: (input.campaign_id as string) ?? null }));
      case "get_diagnostics":
        return json(getDiagnostics(snap));
      case "simulate_budget_reallocation":
        return json(simulateBudget(input.changes as { campaign_id: string; new_budget_inr: number }[], snap));
      case "list_tasks": {
        const where: string[] = [];
        const p: Record<string, unknown> = { asOf: normalizeAsOf(ctx.asOf) };
        if (input.status) { where.push("t.status = @status"); p.status = input.status; }
        if (input.campaign_id) { where.push("t.campaign_id = @cid"); p.cid = input.campaign_id; }
        if (input.owner_id) { where.push("t.owner_id = @oid"); p.oid = input.owner_id; }
        if (input.overdue_only) where.push("t.status <> 'done' AND t.due_date < @asOf");
        const rows = getDb().prepare(`SELECT t.*, c.campaign_name, tm.owner_name FROM tasks t
            LEFT JOIN campaigns c ON c.campaign_id = t.campaign_id LEFT JOIN team tm ON tm.owner_id = t.owner_id
            ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY t.due_date`).all(p);
        return json({ as_of: p.asOf, count: rows.length, tasks: rows });
      }
      case "query_data": {
        const sql = String(input.sql).trim().replace(/;\s*$/, "");
        if (!/^(select|with)\b/i.test(sql) || sql.includes(";") || FORBIDDEN_SQL.test(sql))
          return { content: "Only a single read-only SELECT/WITH statement is allowed.", isError: true };
        const stmt = getReadonlyDb().prepare(sql);
        if (!stmt.reader || !stmt.readonly) return { content: "Statement is not a read-only query.", isError: true };
        const rows = stmt.all() as unknown[];
        return json({ row_count: rows.length, truncated: rows.length > 200, rows: rows.slice(0, 200) });
      }
      case "propose_task": {
        const db = getDb();
        if (input.campaign_id && !db.prepare("SELECT 1 FROM campaigns WHERE campaign_id=?").get(input.campaign_id))
          return { content: `Unknown campaign_id ${input.campaign_id}`, isError: true };
        if (input.owner_id && !db.prepare("SELECT 1 FROM team WHERE owner_id=?").get(input.owner_id))
          return { content: `Unknown owner_id ${input.owner_id}. Team: ${JSON.stringify(db.prepare("SELECT * FROM team").all())}`, isError: true };
        return propose(ctx, "task", input, (input.description as string) ?? null);
      }
      case "propose_campaign_update": {
        const db = getDb();
        const c = db.prepare("SELECT campaign_id, campaign_name, status, budget_inr, owner_id FROM campaigns WHERE campaign_id=?").get(input.campaign_id) as Record<string, unknown> | undefined;
        if (!c) return { content: `Unknown campaign_id ${input.campaign_id}`, isError: true };
        if (input.owner_id && !db.prepare("SELECT 1 FROM team WHERE owner_id=?").get(input.owner_id)) return { content: `Unknown owner_id ${input.owner_id}`, isError: true };
        const { rationale, ...change } = input;
        if (Object.keys(change).length <= 1) return { content: "Nothing to change: give status, budget_inr or owner_id.", isError: true };
        return propose(ctx, "campaign_update", { ...change, current: c }, rationale as string);
      }
    }
  } catch (e) {
    return { content: `Tool error: ${(e as Error).message}`, isError: true };
  }
  return { content: "unreachable", isError: true };
}

function propose(ctx: ToolContext, kind: string, payload: Record<string, unknown>, rationale: string | null): ToolOutcome {
  const id = randomUUID();
  getDb().prepare("INSERT INTO proposals(id, conversation_id, kind, payload, rationale, status, created_at) VALUES (?,?,?,?,?,'pending',?)")
    .run(id, ctx.conversationId, kind, JSON.stringify(payload), rationale, nowIso());
  return {
    content: JSON.stringify({ proposal_id: id, status: "pending_user_confirmation", note: "Shown to the user as a confirmation card. Nothing has been saved yet; tell the user to confirm or reject it." }),
    proposal: { id, kind, payload, rationale },
  };
}

function json(v: unknown): ToolOutcome {
  return { content: JSON.stringify(v) };
}
