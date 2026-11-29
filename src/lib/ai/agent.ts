import { FinishReason, GoogleGenAI, type Content, type FunctionCall, type Part } from "@google/genai";
import { randomUUID } from "crypto";
import { getDb, nowIso } from "../db";
import { getEvent, normalizeAsOf } from "../metrics";
import { functionDeclarations, runTool } from "./tools";

export const MODEL = process.env.GEMINI_MODEL ?? "gemini-3.8-flash";
/** Tried in order only when MODEL stays overloaded after retries. Comma-separated; set GEMINI_FALLBACK_MODELS="" to disable. */
export const FALLBACK_MODELS = (process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.7-flash,gemini-3.5-flash-lite").split(",").map((s) => s.trim()).filter(Boolean);
const MAX_TOOL_ROUNDS = 12;
const CALL_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS ?? 40_000);
const RETRY_DELAY_MS = 2_000;          // one retry, on the first model tried only
const COOLDOWN_MS = 5 * 60_000;        // skip a model that just failed with overload for this long
const cooldownUntil = new Map<string, number>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Overload, rate limit, server errors and timeouts are worth retrying; bad requests/keys are not. */
function isTransient(e: unknown): boolean {
  const status = (e as { status?: number })?.status;
  if (typeof status === "number") return status === 429 || status >= 500;
  return /timeout|timed out|abort|ECONNRESET|fetch failed|socket/i.test(String((e as Error)?.message ?? e));
}

/**
 * Frozen system instruction: no timestamps or per-request values. The as-of
 * date travels in each user turn.
 */
const SYSTEM = `You are the Growth Analyst & Copilot embedded in "Growth Center", the command center for CampusFest (a two-day college festival; the historical dataset is synthetic). You help the team understand attendee-acquisition performance, diagnose problems, decide what to scale/change/stop, and turn decisions into tracked actions.

# Ground rules
- Answer from the application's data via function calls, never from general knowledge or memory. Call a function before stating any number. Data may have been edited since your last answer, so re-query instead of reusing earlier numbers when the question depends on current values.
- Show your working for calculations (inputs → formula → result). Prefer exact numbers from function results; round only in presentation.
- Separate EVIDENCE (sourced data) from ASSUMPTIONS (show-rate, walk-ins, elasticity, verdict thresholds, simulated budget allocations, simulated tasks) and label each.
- If the data cannot answer a question (e.g. demographics, ticket revenue, venue capacity, social sentiment, unique reach across days, why someone cancelled, causal/incremental lift), say so plainly, explain what data would be needed, and offer the closest answer the data does support. Never invent numbers. Never assume facts about the event that are not in the data (e.g. entry fees, pricing, venue, audience mix); say they are unknown.
- Attribution caveat: campaign_id on registrations is the recorded acquisition source (last recorded source, not proof of incrementality). Summed reach/impressions are not unique people.
- Write actions require user confirmation: use propose_task / propose_campaign_update, then tell the user a confirmation card is shown. Never claim something was saved unless the user confirmed.
- Be concise and decision-oriented: lead with the answer, then the evidence (compact markdown table when comparing), then a recommendation with the metric threshold that would change your mind. Use INR (₹) with Indian digit grouping where natural.
- For follow-ups, resolve references ("it", "that campaign", "the second one") from the conversation.

# Metric definitions (already implemented in the get_* functions)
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
  finishReason: string | null;
  model: string;
}

export interface DisplayMessage {
  role: "user" | "assistant";
  text: string;
  trace?: ChatTrace[];
  proposals?: ChatResult["proposals"];
  at: string;
}

/** Thrown when no Gemini key is configured, so the route can return a clear 503. */
export class MissingApiKeyError extends Error {}

let client: GoogleGenAI | null = null;
function getClient() {
  const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new MissingApiKeyError("No Gemini API key found. Set GEMINI_API_KEY in growth-center/.env.local and restart the server.");
  // v1beta supports function calling on every Flash model (the SDK's v1 default rejects it on 2.5 fallbacks).
  if (!client) client = new GoogleGenAI({ apiKey, apiVersion: process.env.GEMINI_API_VERSION || "v1beta" });
  return client;
}

/** Stored history is Gemini Content[]; anything else (e.g. an older format) starts a fresh conversation. */
function isGeminiHistory(v: unknown): v is Content[] {
  return Array.isArray(v) && v.every((c) => c && typeof c === "object" && (c.role === "user" || c.role === "model") && Array.isArray(c.parts));
}

export function loadConversation(id: string): { api: Content[]; display: DisplayMessage[] } | null {
  const row = getDb().prepare("SELECT api_messages, display FROM conversations WHERE id=?").get(id) as { api_messages: string; display: string } | undefined;
  if (!row) return null;
  const api = JSON.parse(row.api_messages);
  return { api: isGeminiHistory(api) ? api : [], display: JSON.parse(row.display) };
}

function saveConversation(id: string, api: Content[], display: DisplayMessage[]) {
  getDb().prepare(`INSERT INTO conversations(id, api_messages, display, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET api_messages=excluded.api_messages, display=excluded.display, updated_at=excluded.updated_at`)
    .run(id, JSON.stringify(api), JSON.stringify(display), nowIso());
}

/** Proposals confirmed/rejected since the copilot last spoke, reported once in the next user turn. */
function takeProposalNotes(conversationId: string): string[] {
  const db = getDb();
  const rows = db.prepare("SELECT id, kind, status FROM proposals WHERE conversation_id=? AND status<>'pending' AND notified=0").all(conversationId) as { id: string; kind: string; status: string }[];
  if (rows.length) db.prepare(`UPDATE proposals SET notified=1 WHERE id IN (${rows.map(() => "?").join(",")})`).run(...rows.map((r) => r.id));
  return rows.map((r) => `The user ${r.status === "confirmed" ? "CONFIRMED (saved)" : "REJECTED (nothing saved)"} proposal ${r.id} (${r.kind}).`);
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

const BLOCKED = new Set<string>([FinishReason.SAFETY, FinishReason.BLOCKLIST, FinishReason.PROHIBITED_CONTENT, FinishReason.SPII, FinishReason.RECITATION]);

export async function chat(opts: { conversationId?: string | null; message: string; asOf?: string | null }): Promise<ChatResult> {
  const ai = getClient();
  const conversationId = opts.conversationId || randomUUID();
  const existing = opts.conversationId ? loadConversation(opts.conversationId) : null;
  const history: Content[] = existing?.api ?? [];
  const display: DisplayMessage[] = existing?.display ?? [];
  const asOf = normalizeAsOf(opts.asOf);
  const ev = getEvent();
  const notes = opts.conversationId ? takeProposalNotes(conversationId) : [];

  const context = `[Dashboard context: as-of snapshot ${asOf} (end of day IST). Event ${ev.event_name} runs ${ev.event_starts_at.slice(0, 10)} to ${ev.event_ends_at.slice(0, 10)}. Functions default to this as-of date.${notes.length ? " Since your last reply: " + notes.join(" ") : ""}]`;
  history.push({ role: "user", parts: [{ text: context }, { text: opts.message }] });
  display.push({ role: "user", text: opts.message, at: nowIso() });

  const trace: ChatTrace[] = [];
  const proposals: ChatResult["proposals"] = [];
  let reply = "";
  let finishReason: string | null = null;
  // Start with the first model that isn't cooling down after a recent overload.
  const chain = [MODEL, ...FALLBACK_MODELS.filter((m) => m !== MODEL)];
  let model = chain.find((m) => (cooldownUntil.get(m) ?? 0) < Date.now()) ?? MODEL;

  // One Gemini request with a timeout. On overload/timeout: retry once, then move down the
  // fallback chain (the model that answers is kept for the rest of this turn).
  const generate = async () => {
    const candidates = chain.slice(Math.max(0, chain.indexOf(model)));
    let lastErr: unknown;
    for (const [i, m] of candidates.entries()) {
      const attempts = i === 0 ? 2 : 1;
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          const res = await ai.models.generateContent({
            model: m,
            contents: history,
            config: {
              systemInstruction: SYSTEM,
              tools: [{ functionDeclarations }],
              // We run the tools ourselves so every call is logged and writes stay gated.
              automaticFunctionCalling: { disable: true },
              httpOptions: { timeout: CALL_TIMEOUT_MS },
            },
          });
          model = m;
          return res;
        } catch (e) {
          const status = (e as { status?: number })?.status;
          if (status === 404 && m !== MODEL) break; // fallback not available for this key; keep the real error
          lastErr = e;
          if (!isTransient(e)) throw e;
          console.warn(`[copilot] ${m} attempt ${attempt + 1} failed: ${status ?? ""} ${String((e as Error)?.message ?? e).slice(0, 160)}`);
          if (attempt + 1 < attempts) await sleep(RETRY_DELAY_MS);
        }
      }
      if (i + 1 < candidates.length) cooldownUntil.set(m, Date.now() + COOLDOWN_MS);
    }
    throw lastErr;
  };

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const response = await generate();

    const candidate = response.candidates?.[0];
    finishReason = candidate?.finishReason ?? response.promptFeedback?.blockReason ?? null;
    if (!candidate?.content) {
      reply ||= finishReason && BLOCKED.has(finishReason)
        ? `The model declined to answer (${finishReason}). Try rephrasing the question.`
        : "The model returned no answer. Please try again.";
      break;
    }
    // Keep the model turn exactly as returned: its parts carry thought signatures
    // that Gemini needs back on the next request.
    history.push({ role: "model", parts: candidate.content.parts ?? [] });

    const text = (candidate.content.parts ?? []).filter((p) => p.text && !p.thought).map((p) => p.text).join("");
    if (text) reply = reply ? `${reply}\n\n${text}` : text;

    const calls: FunctionCall[] = response.functionCalls ?? [];
    if (calls.length === 0) {
      if (finishReason === FinishReason.MAX_TOKENS) reply += "\n\n_(Answer cut off at the output limit; ask me to continue.)_";
      break;
    }
    if (round === MAX_TOOL_ROUNDS) {
      reply += "\n\n_(Stopped after the maximum number of analysis steps; ask me to continue.)_";
      // answer the pending calls so the history stays valid for the next turn
      history.push({ role: "user", parts: calls.map((c) => ({ functionResponse: { id: c.id, name: c.name, response: { error: "Not executed: step limit reached." } } })) });
      break;
    }

    const results: Part[] = calls.map((c) => {
      const name = c.name ?? "";
      const out = runTool(name, c.args ?? {}, { conversationId, asOf });
      trace.push({ tool: name, input: c.args ?? {}, ok: !out.isError, summary: summarize(name, out.content, out.isError) });
      if (out.proposal) proposals.push(out.proposal);
      let payload: unknown = out.content;
      try { payload = JSON.parse(out.content); } catch { /* plain-text result */ }
      return { functionResponse: { id: c.id, name, response: out.isError ? { error: payload } : { output: payload } } };
    });
    history.push({ role: "user", parts: results });
  }

  display.push({ role: "assistant", text: reply, trace, proposals, at: nowIso() });
  saveConversation(conversationId, history, display);
  return { conversationId, reply, trace, proposals, finishReason, model };
}
