import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

export const DATA_DIR = path.join(process.cwd(), "data");
export const DB_PATH = process.env.GC_DB_PATH ?? path.join(DATA_DIR, "growth.db");
export const SOURCE_XLSX = path.join(DATA_DIR, "source", "Attendee Dataset.xlsx");

/**
 * Raw source tables mirror the CSV/Sheet names from the dataset's field guide.
 * Duplicate import-retry rows are kept in the raw tables (as delivered) and
 * removed by the *_v views, so the original data stays available and every
 * consumer (dashboard, chatbot, SQL tool) applies the same dedupe rule.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS event (
  event_name TEXT, history_start TEXT, history_end TEXT,
  event_starts_at TEXT, event_ends_at TEXT, timezone TEXT, currency TEXT, fictional INTEGER
);
CREATE TABLE IF NOT EXISTS targets (
  effective_at TEXT NOT NULL,
  identified_external_people_goal REAL, registration_goal REAL,
  unique_external_visitors_goal REAL, marketing_budget_inr REAL,
  target_version TEXT, origin TEXT NOT NULL DEFAULT 'source'
);
CREATE TABLE IF NOT EXISTS team (owner_id TEXT PRIMARY KEY, owner_name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS campaigns (
  campaign_id TEXT PRIMARY KEY, campaign_name TEXT NOT NULL, channel TEXT, target_audience TEXT,
  objective TEXT, owner_name TEXT, owner_id TEXT, created_at TEXT, planned_start_at TEXT, planned_end_at TEXT,
  -- app-managed fields (not in source)
  status TEXT NOT NULL DEFAULT 'active',          -- planned | active | paused | stopped
  budget_inr REAL,                                -- planned allocation (simulated, editable)
  notes TEXT, origin TEXT NOT NULL DEFAULT 'source', updated_at TEXT
);
CREATE TABLE IF NOT EXISTS campaign_daily (
  campaign_name TEXT, owner_name TEXT, activity_date TEXT, impressions REAL, clicks REAL,
  reported_reach REAL, landing_page_sessions REAL, registration_starts REAL, marketing_spend_inr REAL,
  platform TEXT, activity_id TEXT, campaign_id TEXT, owner_id TEXT, origin TEXT NOT NULL DEFAULT 'source'
);
CREATE TABLE IF NOT EXISTS people (
  person_name TEXT, person_type TEXT, first_seen_at TEXT, first_touch_source TEXT,
  first_campaign_name TEXT, owner_name TEXT, person_id TEXT, first_campaign_id TEXT, owner_id TEXT
);
CREATE TABLE IF NOT EXISTS lead_interactions (
  person_name TEXT, campaign_name TEXT, owner_name TEXT, occurred_at TEXT, event_type TEXT, detail TEXT,
  interaction_id TEXT, person_id TEXT, campaign_id TEXT, owner_id TEXT
);
CREATE TABLE IF NOT EXISTS registrations (
  person_name TEXT, campaign_name TEXT, owner_name TEXT, registered_at TEXT, registration_id TEXT,
  person_id TEXT, campaign_id TEXT, owner_id TEXT
);
CREATE TABLE IF NOT EXISTS registration_history (
  person_name TEXT, campaign_name TEXT, owner_name TEXT, effective_at TEXT, status TEXT, history_id TEXT,
  registration_id TEXT, person_id TEXT, campaign_id TEXT, owner_id TEXT
);
CREATE TABLE IF NOT EXISTS checkins (
  person_name TEXT, campaign_name TEXT, owner_name TEXT, occurred_at TEXT, result TEXT, verification TEXT,
  source TEXT, event_id TEXT, person_id TEXT, registration_id TEXT, campaign_id TEXT, owner_id TEXT
);

-- App tables
CREATE TABLE IF NOT EXISTS tasks (
  task_id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL, description TEXT, campaign_id TEXT, owner_id TEXT,
  due_date TEXT, status TEXT NOT NULL DEFAULT 'todo',   -- todo | in_progress | blocked | done
  priority TEXT NOT NULL DEFAULT 'medium',              -- high | medium | low
  source TEXT NOT NULL DEFAULT 'manual',                -- manual | ai_copilot | simulated
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL,
  action TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT, detail TEXT
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, api_messages TEXT NOT NULL, display TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY, conversation_id TEXT, kind TEXT NOT NULL, payload TEXT NOT NULL,
  rationale TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, resolved_at TEXT,
  notified INTEGER NOT NULL DEFAULT 0              -- outcome reported back to the copilot?
);

-- Deduplicated views: identical stable IDs from import retries count once.
DROP VIEW IF EXISTS campaign_daily_v;
CREATE VIEW campaign_daily_v AS SELECT * FROM campaign_daily
  WHERE rowid IN (SELECT MIN(rowid) FROM campaign_daily GROUP BY activity_id);
DROP VIEW IF EXISTS people_v;
CREATE VIEW people_v AS SELECT * FROM people
  WHERE rowid IN (SELECT MIN(rowid) FROM people GROUP BY person_id);
DROP VIEW IF EXISTS lead_interactions_v;
CREATE VIEW lead_interactions_v AS SELECT * FROM lead_interactions
  WHERE rowid IN (SELECT MIN(rowid) FROM lead_interactions GROUP BY interaction_id);
DROP VIEW IF EXISTS registrations_v;
CREATE VIEW registrations_v AS SELECT * FROM registrations
  WHERE rowid IN (SELECT MIN(rowid) FROM registrations GROUP BY registration_id);
DROP VIEW IF EXISTS registration_history_v;
CREATE VIEW registration_history_v AS SELECT * FROM registration_history
  WHERE rowid IN (SELECT MIN(rowid) FROM registration_history GROUP BY history_id);
DROP VIEW IF EXISTS checkins_v;
CREATE VIEW checkins_v AS SELECT * FROM checkins
  WHERE rowid IN (SELECT MIN(rowid) FROM checkins GROUP BY event_id);

CREATE INDEX IF NOT EXISTS ix_daily_id ON campaign_daily(activity_id);
CREATE INDEX IF NOT EXISTS ix_people_id ON people(person_id);
CREATE INDEX IF NOT EXISTS ix_li_id ON lead_interactions(interaction_id);
CREATE INDEX IF NOT EXISTS ix_reg_id ON registrations(registration_id);
CREATE INDEX IF NOT EXISTS ix_rh_id ON registration_history(history_id);
CREATE INDEX IF NOT EXISTS ix_rh_reg ON registration_history(registration_id, effective_at);
CREATE INDEX IF NOT EXISTS ix_chk_id ON checkins(event_id);
`;

export const DEFAULT_SETTINGS: Record<string, string> = {
  as_of: "2025-04-20",
  // Assumptions (not sourced facts) used only for pre-event projections and verdicts.
  show_rate_assumption: "0.75",        // share of confirmed registrants expected to attend
  walkin_assumption: "100",            // expected unregistered walk-in visitors
  scale_cost_ratio: "0.8",             // cost/blended at or below this (with good quality) => scale
  fix_cost_ratio: "1.25",              // cost/blended at or above this => fix
  stop_cost_ratio: "1.8",              // cost/blended at or above this => stop
  stop_optout_rate: "0.10",            // opt-outs / identified people at or above this => stop
  min_quality_rate: "0.75",            // show-up (post-event) or confirmation (pre-event) floor
  budget_elasticity: "0.7",            // diminishing-returns exponent for budget simulation
};

declare global {
  var __gcDb: Database.Database | undefined;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function getDb(): Database.Database {
  if (global.__gcDb) return global.__gcDb;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.exec(SCHEMA);
  // migration for databases created before proposals.notified existed
  const cols = (db.prepare("PRAGMA table_info(proposals)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("notified")) db.exec("ALTER TABLE proposals ADD COLUMN notified INTEGER NOT NULL DEFAULT 0");
  const ins = db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)");
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, v);
  global.__gcDb = db;
  return db;
}

/** A separate read-only connection for the chatbot's SQL tool. */
declare global {
  var __gcRoDb: Database.Database | undefined;
}
export function getReadonlyDb(): Database.Database {
  getDb(); // ensure file + schema exist
  if (global.__gcRoDb) return global.__gcRoDb;
  global.__gcRoDb = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  return global.__gcRoDb;
}

export function isSeeded(): boolean {
  const r = getDb().prepare("SELECT COUNT(*) AS n FROM event").get() as { n: number };
  return r.n > 0;
}

export function getSettings(): Record<string, string> {
  const rows = getDb().prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export function num(settings: Record<string, string>, key: string): number {
  const v = Number(settings[key] ?? DEFAULT_SETTINGS[key]);
  return Number.isFinite(v) ? v : Number(DEFAULT_SETTINGS[key]);
}

export function audit(actor: string, action: string, entity: string, entityId: string | null, detail: unknown) {
  getDb()
    .prepare("INSERT INTO audit_log(at, actor, action, entity, entity_id, detail) VALUES (?,?,?,?,?,?)")
    .run(nowIso(), actor, action, entity, entityId, typeof detail === "string" ? detail : JSON.stringify(detail));
}
