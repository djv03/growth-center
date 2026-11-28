import Anthropic from "@anthropic-ai/sdk";
import { randomUUID } from "crypto";
import { getDb, nowIso } from "../db";
import { getEvent, normalizeAsOf } from "../metrics";
import { runTool, toolDefinitions } from "./tools";

export const MODEL = process.env.GC_MODEL ?? "claude-opus-5-5";
const MAX_TOOL_ROUNDS = 12;

/**
 * Frozen system prompt: no timestamps or per-request values, so the tools +
 * system prefix is cached across turns. The as-of date travels in each user turn.
 */
const SYSTEM = `You are the Growth Analyst & Copilot embedded in "Growth Center", the command center for CampusFest (a two-day college festival; the historical dataset is synthetic). You help the team understand attendee-acquisition performance, diagnose problems, decide what to scale/change/stop, and turn decisions into tracked actions.

# Ground rules
- Answer from the application's data via tools, never from general knowledge or memory. Call tools before stating any number. Data may have been edited since your last answer, so re-query instead of reusing earlier numbers when the question depends on current values.
- Show your working for calculations (inputs → formula → result). Prefer exact numbers from tools; round only in presentation.
- Separate EVIDENCE (sourced data) from ASSUMPTIONS (show-rate, walk-ins, elasticity, verdict thresholds, simulated budget allocations, simulated tasks) and label each.
- If the data cannot answer a question (e.g. demographics, ticket revenue, venue capacity, social sentiment, unique reach across days, why someone cancelled, causal/incremental lift), say so plainly, explain what data would be needed, and offer the closest answer the data does support. Never invent numbers.
- Attribution caveat: campaign_id on registrations is the recorded acquisition source (last recorded source, not proof of incrementality). Summed reach/impressions are not unique people.
- Write actions require user confirmation: use propose_task / propose_campaign_update, then tell the user a confirmation card is shown. Never claim something was saved unless the user confirmed.
- Be concise and decision-oriented: lead with the answer, then the evidence (compact markdown table when comparing), then a recommendation with the metric threshold that would change your mind. Use INR (₹) with Indian digit grouping where natural.
- For follow-ups, resolve references ("it", "that campaign", "the second one") from the conversation.

# Metric definitions (already implemented in the get_* tools)
- Snapshot "as of" date D = end of day D in IST (+05:30). Only records timestamped at or before the cutoff count. Targets: the latest target version with effective_at <= cutoff.
- Identified people = distinct external person_id with first_seen_at <= cutoff (people.person_type = 'external'; internal/staff/test are excluded everywhere).
- Registrations = distinct external people with a registration created <= cutoff, attributed to registrations.campaign_id.
- Registration status = latest registration_history version (effective_at <= cutoff) per registration_id: interested | confirmed | cancelled | waitlisted.
- Verified visitors = distinct external person_id with at least one check-in where result='admitted' AND verification='verified' at or before cutoff. Multiple admissions (two event days, scanner + manual) count once. Denied/pending/unverified never count. Attributed to the person's registration campaign, else unattributed (walk-ins).
- Spend = net posted INR (credits are negative) by activity_date. Impressions/clicks/sessions/registration_starts are anonymous event counts, not people.
- Verdict rules (thresholds are editable settings): cost metric = cost per verified visitor after the event starts, else cost per confirmed registration; ratio = campaign cost ÷ blended cost. STOP if ratio >= stop threshold or opt-out rate >= stop threshold; FIX if ratio >= fix threshold or quality (show-up rate post-event / confirmation rate pre-event) below floor; SCALE if ratio <= scale threshold and quality ok; else KEEP. Fewer than 20 registrations => insufficient data.

# Database (for query_data; SQLite; timestamps are ISO text like '2025-03-02T10:00:00+05:30', dates 'YYYY-MM-DD')
Use the deduplicated *_v views for source data (identical stable IDs from import retries removed).
- event(event_name, history_start, history_end, event_starts_at, event_ends_at, timezone, currency)
- targets(effective_at, identified_external_people_goal, registration_goal, unique_external_visitors_goal, marketing_budget_inr, target_version, origin)
- campaigns(campaign_id, campaign_name, channel, target_audience, objective, owner_id, owner_name, created_at, planned_start_at, planned_end_at, status, budget_inr [simulated planned allocation], notes, origin ['source'|'app'])
- team(owner_id, owner_name)
- campaign_daily_v(activity_id, campaign_id, activity_date, impressions, clicks, reported_reach, landing_page_sessions, registration_starts, marketing_spend_inr, platform, origin)
- people_v(person_id, person_name, person_type, first_seen_at, first_touch_source ['campaign'|'internal_registration'|'walk_in'|'event_access'], first_campaign_id, owner_id)
- lead_interactions_v(interaction_id, person_id, campaign_id, occurred_at, event_type ['page_visit'|'brochure_download'|'registration_start'|'event_question_submitted'|'nurture_email_sent'|'nurture_email_opened'|'nurture_email_clicked'|'opted_out'], detail)
- registrations_v(registration_id, person_id, campaign_id, registered_at)
- registration_history_v(history_id, registration_id, person_id, campaign_id, effective_at, status)
- checkins_v(event_id, person_id, registration_id, campaign_id [empty = unattributed], occurred_at, result ['admitted'|'denied'|'pending'], verification ['verified'|'unverified'], source ['scanner'|'manual'])
- tasks(task_id, title, description, campaign_id, owner_id, due_date, status ['todo'|'in_progress'|'blocked'|'done'], priority, source ['manual'|'ai_copilot'|'simulated'], created_at, updated_at)
- audit_log(at, actor, action, entity, entity_id, detail) — history of edits made in the app
- settings(key, value) — assumptions and verdict thresholds
Person names are display labels and can repeat; always count by person_id.`;

type Msg = Anthropic.Beta.BetaMessageParam;

export interface ChatTrace {
  tool: string;
  input: unknown;
  ok: boolean;
  summary: string;
}
export interface ChatResult {
  conversationId: string;
  reply: string;
  trace: ChatTrace[];
  proposals: { id: string; kind: string; payload: Record<string, unknown>; rationale: string | null }[];
  stopReason: string | null;
  servedBy?: string;
}

export interface DisplayMessage {
  role: "user" | "assistant";
  text: string;
  trace?: ChatTrace[];
  proposals?: ChatResult["proposals"];
  at: string;
}

let client: Anthropic | null = null;
function getClient() {
  if (!client) client = new Anthropic();
  return client;
}

export function loadConversation(id: string): { api: Msg[]; display: DisplayMessage[] } | null {
  const row = getDb().prepare("SELECT api_messages, display FROM conversations WHERE id=?").get(id) as { api_messages: string; display: string } | undefined;
  if (!row) return null;
  return { api: JSON.parse(row.api_messages), display: JSON.parse(row.display) };
}

function saveConversation(id: string, api: Msg[], display: DisplayMessage[]) {
  getDb().prepare(`INSERT INTO conversations(id, api_messages, display, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET api_messages=excluded.api_messages, display=excluded.display, updated_at=excluded.updated_at`)
    .run(id, JSON.stringify(api), JSON.stringify(display), nowIso());
}

function summarize(tool: string, content: string, isError?: boolean): string {
  if (isError) return content.slice(0, 200);
  try {
    const v = JSON.parse(content);
    if (tool === "query_data") return `${v.row_count} row(s)`;
    if (tool === "list_tasks") return `${v.count} task(s)`;
    if (tool === "get_campaign_performance") return v.campaign ? v.campaign.campaign_name : `${v.rows?.length ?? 0} campaigns`;
    if (tool === "get_diagnostics") return `${v.findings?.length ?? 0} finding(s)`;
    if (tool === "get_time_series") return `${v.series?.length ?? 0} ${v.granularity} points`;
    if (tool === "simulate_budget_reallocation") return `Δ visitors ${v.delta_visitors >= 0 ? "+" : ""}${v.delta_visitors}`;
    if (tool.startsWith("propose_")) return "confirmation card shown";
    return "ok";
  } catch {
    return "ok";
  }
}

export async function chat(opts: { conversationId?: string | null; message: string; asOf?: string | null }): Promise<ChatResult> {
  const conversationId = opts.conversationId || randomUUID();
  const existing = opts.conversationId ? loadConversation(opts.conversationId) : null;
  const api: Msg[] = existing?.api ?? [];
  const display: DisplayMessage[] = existing?.display ?? [];
  const asOf = normalizeAsOf(opts.asOf);
  const ev = getEvent();

  api.push({
    role: "user",
    content: [
      { type: "text", text: `[Dashboard context: as-of snapshot ${asOf} (end of day IST). Event ${ev.event_name} runs ${ev.event_starts_at.slice(0, 10)} to ${ev.event_ends_at.slice(0, 10)}. Tools default to this as-of date.]` },
      { type: "text", text: opts.message },
    ],
  });
  display.push({ role: "user", text: opts.message, at: nowIso() });

  const trace: ChatTrace[] = [];
  const proposals: ChatResult["proposals"] = [];
  let reply = "";
  let stopReason: string | null = null;
  let servedBy: string | undefined;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const response = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      system: SYSTEM,
      tools: toolDefinitions as Anthropic.Beta.BetaTool[],
      messages: api,
    });
    stopReason = response.stop_reason;
    servedBy = response.model;
    api.push({ role: "assistant", content: response.content as Anthropic.Beta.BetaContentBlockParam[] });

    const text = response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n");
    if (text) reply = reply ? `${reply}\n\n${text}` : text;

    if (response.stop_reason === "refusal") {
      reply ||= "I can't help with that request.";
      break;
    }
    if (response.stop_reason === "pause_turn") continue;
    const uses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || uses.length === 0) break;
    if (round === MAX_TOOL_ROUNDS) {
      reply += "\n\n_(Stopped after the maximum number of analysis steps; ask me to continue.)_";
      // close the pending tool calls so the history stays valid
      api.push({ role: "user", content: uses.map((u) => ({ type: "tool_result" as const, tool_use_id: u.id, content: "Not executed: step limit reached.", is_error: true })) });
      break;
    }

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = uses.map((u) => {
      const out = runTool(u.name, u.input, { conversationId, asOf });
      trace.push({ tool: u.name, input: u.input, ok: !out.isError, summary: summarize(u.name, out.content, out.isError) });
      if (out.proposal) proposals.push(out.proposal);
      return { type: "tool_result", tool_use_id: u.id, content: out.content, ...(out.isError ? { is_error: true } : {}) };
    });
    api.push({ role: "user", content: results });
  }

  display.push({ role: "assistant", text: reply, trace, proposals, at: nowIso() });
  saveConversation(conversationId, api, display);
  return { conversationId, reply, trace, proposals, stopReason, servedBy };
}
