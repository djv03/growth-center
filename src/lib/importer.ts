import ExcelJS from "exceljs";
import { getDb, nowIso, audit, DEFAULT_SETTINGS } from "./db";

/** Sheet name in the source workbook -> table name in SQLite (matches the field guide's CSV names). */
const SHEETS: Record<string, string> = {
  Event: "event",
  Targets: "targets",
  Campaigns: "campaigns",
  "Daily Marketing": "campaign_daily",
  People: "people",
  "Interest and Engagement": "lead_interactions",
  Registrations: "registrations",
  "Registration History": "registration_history",
  "Check-ins": "checkins",
};

const DATE_ONLY = new Set(["activity_date", "history_start", "history_end"]);
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Excel stores wall-clock IST values without an offset; ExcelJS surfaces them as
 * UTC-based Date objects. Re-emit the same wall-clock time with the +05:30 offset
 * so lexical comparison against "YYYY-MM-DDT23:59:59+05:30" is correct.
 */
function toCell(col: string, v: ExcelJS.CellValue): string | number | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) {
    const d = `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
    if (DATE_ONLY.has(col)) return d;
    return `${d}T${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}+05:30`;
  }
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "string") return v;
  if (typeof v === "object" && "result" in v) return toCell(col, (v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
  if (typeof v === "object" && "richText" in v) return (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join("");
  return String(v);
}

export interface ImportSummary {
  tables: Record<string, number>;
}

/**
 * Replace all source tables with the workbook's contents. App tables (tasks,
 * settings, conversations) are kept unless `resetApp` is true.
 */
export async function importWorkbook(file: string | Buffer, opts: { resetApp?: boolean; actor?: string } = {}): Promise<ImportSummary> {
  const wb = new ExcelJS.Workbook();
  if (typeof file === "string") await wb.xlsx.readFile(file);
  else await wb.xlsx.load(file as unknown as ArrayBuffer);

  const db = getDb();
  const parsed: Record<string, Record<string, string | number | null>[]> = {};
  for (const [sheet, table] of Object.entries(SHEETS)) {
    const ws = wb.getWorksheet(sheet);
    if (!ws) throw new Error(`Workbook is missing required sheet "${sheet}"`);
    const header = (ws.getRow(1).values as ExcelJS.CellValue[]).slice(1).map((h) => String(h ?? "").trim());
    const rows: Record<string, string | number | null>[] = [];
    ws.eachRow((row, i) => {
      if (i === 1) return;
      const vals = (row.values as ExcelJS.CellValue[]).slice(1);
      const rec: Record<string, string | number | null> = {};
      let any = false;
      header.forEach((h, j) => {
        if (!h) return;
        const c = toCell(h, vals[j]);
        rec[h] = c;
        if (c !== null) any = true;
      });
      if (any) rows.push(rec);
    });
    parsed[table] = rows;
  }

  // Keep app-managed campaign fields (status/budget/notes) across re-imports.
  const keep = new Map(
    (db.prepare("SELECT campaign_id, status, budget_inr, notes, origin FROM campaigns").all() as {
      campaign_id: string; status: string; budget_inr: number | null; notes: string | null; origin: string;
    }[]).map((r) => [r.campaign_id, r]),
  );
  const appCampaigns = db.prepare("SELECT * FROM campaigns WHERE origin = 'app'").all() as Record<string, unknown>[];
  const appDaily = db.prepare("SELECT * FROM campaign_daily WHERE origin = 'app'").all() as Record<string, unknown>[];

  const tx = db.transaction(() => {
    for (const table of Object.values(SHEETS)) db.prepare(`DELETE FROM ${table}`).run();
    for (const [table, rows] of Object.entries(parsed)) {
      if (!rows.length) continue;
      const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
      const srcCols = Object.keys(rows[0]).filter((c) => cols.includes(c));
      const stmt = db.prepare(`INSERT INTO ${table} (${srcCols.join(",")}) VALUES (${srcCols.map(() => "?").join(",")})`);
      for (const r of rows) stmt.run(...srcCols.map((c) => r[c] ?? null));
    }
    // team dictionary from every owner reference
    db.prepare("DELETE FROM team").run();
    db.prepare(`INSERT OR IGNORE INTO team(owner_id, owner_name)
      SELECT DISTINCT owner_id, owner_name FROM (
        SELECT owner_id, owner_name FROM campaigns UNION SELECT owner_id, owner_name FROM campaign_daily
        UNION SELECT owner_id, owner_name FROM people UNION SELECT owner_id, owner_name FROM checkins)
      WHERE owner_id IS NOT NULL`).run();

    if (opts.resetApp) {
      for (const t of ["tasks", "conversations", "proposals", "audit_log", "settings"]) db.prepare(`DELETE FROM ${t}`).run();
      const ins = db.prepare("INSERT INTO settings(key, value) VALUES (?, ?)");
      for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, v);
      keep.clear();
    } else {
      // re-add app-created campaigns and manual daily entries
      for (const c of appCampaigns) {
        const cols = Object.keys(c);
        db.prepare(`INSERT OR REPLACE INTO campaigns (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((k) => c[k]));
      }
      for (const d of appDaily) {
        const cols = Object.keys(d);
        db.prepare(`INSERT INTO campaign_daily (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((k) => d[k]));
      }
    }

    // App fields: restore, or initialise a simulated planned allocation that
    // splits the approved budget in proportion to each campaign's posted spend.
    const budget = (db.prepare("SELECT marketing_budget_inr AS b FROM targets ORDER BY effective_at DESC LIMIT 1").get() as { b: number } | undefined)?.b ?? 0;
    const spend = db.prepare("SELECT campaign_id, SUM(marketing_spend_inr) AS s FROM campaign_daily_v GROUP BY campaign_id").all() as { campaign_id: string; s: number }[];
    const totalSpend = spend.reduce((a, r) => a + Math.max(0, r.s), 0) || 1;
    const upd = db.prepare("UPDATE campaigns SET status=?, budget_inr=?, notes=?, updated_at=? WHERE campaign_id=?");
    for (const r of spend) {
      const k = keep.get(r.campaign_id);
      if (k) upd.run(k.status, k.budget_inr, k.notes, nowIso(), r.campaign_id);
      else upd.run("active", Math.round((Math.max(0, r.s) / totalSpend) * budget / 1000) * 1000, null, nowIso(), r.campaign_id);
    }
  });
  tx();

  if (opts.resetApp) seedSimulatedTasks();
  audit(opts.actor ?? "system", opts.resetApp ? "reset" : "import", "dataset", null, Object.fromEntries(Object.entries(parsed).map(([t, r]) => [t, r.length])));
  return { tables: Object.fromEntries(Object.entries(parsed).map(([t, r]) => [t, r.length])) };
}

/** A handful of clearly-labelled simulated tasks so the management view isn't empty. */
function seedSimulatedTasks() {
  const db = getDb();
  const t = nowIso();
  const tasks = [
    ["Review Paid Social creative and audience targeting", "Paid Social has the highest spend but a low show-up rate; audit targeting before more budget is committed.", "C02", "T04", "2025-03-20", "in_progress", "high"],
    ["Recruit 10 more college club partners", "College Partnerships converts registrants to visitors at the highest rate; expand the club roster.", "C04", "T03", "2025-03-25", "todo", "high"],
    ["Launch referral reward tier for 3+ friends", "Referrals have one of the lowest costs per visitor; test a tiered reward.", "C05", "T06", "2025-03-22", "todo", "medium"],
    ["Fix check-in denials at ambassador desk", "All denied/pending admissions came through Campus Ambassadors registrations; verify QR issuance.", "C01", "T03", "2025-04-11", "done", "high"],
    ["Pause creator posts with < 1% CTR", "Creator Partners has the highest cost per visitor.", "C03", "T05", "2025-03-18", "blocked", "medium"],
  ];
  const ins = db.prepare(`INSERT INTO tasks(title, description, campaign_id, owner_id, due_date, status, priority, source, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,'simulated',?,?)`);
  for (const r of tasks) ins.run(...r, t, t);
}
