# Growth Center: CampusFest attendee growth command center

Analytics dashboard, campaign and task management, and an embedded AI growth copilot for **Challenge A: Attendee Growth**.

## Run it

```bash
# Node 20+ required
npm install
cp .env.local.example .env.local      # then paste your Gemini API key (GEMINI_API_KEY)
npm run dev                            # http://localhost:3000
```

On the first request the app builds `data/growth.db` (SQLite) from `data/source/Attendee Dataset.xlsx`.
To restore the original data at any time, use **Data & Settings → Reset to original dataset**, or run `npx tsx scripts/seed.ts`.

## What's inside

| Area | Where | What it does |
|---|---|---|
| Measure | Overview | Targets vs actuals (versioned targets), full funnel, pacing vs goal, weekly registrations vs spend, campaign scorecard, projections (pre-event) |
| Diagnose | Overview → Diagnosis, Campaigns | Rule-based findings: pacing gaps, funnel bottleneck, week-over-week trend breaks, budget overruns, data quality |
| Decide | Decisions | Efficiency × quality matrix, explicit scale / fix / stop thresholds, budget reallocation simulator |
| Execute | Campaigns, Tasks | Edit campaign status/owner/budget, log/edit daily activity, kanban tasks with owners & due dates; full audit log |
| AI copilot | Right-hand panel | Gemini with function calling over the same metrics engine + read-only SQL; proposes tasks/campaign changes that you confirm |

A snapshot date picker in the header controls every view. Everything is computed as of the end of that day (IST), so earlier snapshots never see later outcomes.

## Metric rules (from the dataset's source guidance)
- Duplicate import-retry rows are kept in the raw tables and removed by `*_v` views (the same stable ID counts once).
- Only `person_type = 'external'` counts toward targets; internal, staff and test people are excluded.
- Registration status = the latest `registration_history` version at or before the cutoff.
- A verified visitor is a distinct person with at least one `admitted` + `verified` check-in. Denied, pending and unverified check-ins never count, and multiple admissions count once.
- Visitors are attributed to their registration's campaign; walk-ins are unattributed.
- Spend is the net posted INR (credits are negative).

## AI copilot design
- Gemini via the official `@google/genai` SDK, with a manual function-calling loop (`src/lib/ai/agent.ts`; automatic function calling is off so every call is logged and writes stay gated). The model defaults to `gemini-3.8-flash`; set `GEMINI_MODEL` to change it. The tools are declared as JSON Schema `functionDeclarations` in `src/lib/ai/tools.ts`.
- The model's turns are stored exactly as returned, so Gemini's thought signatures go back with each request.
- The read tools call the same functions as the dashboard, so the copilot's numbers always match the UI and reflect edits immediately.
- `query_data` handles questions the other tools don't cover. It runs on a separate **read-only** SQLite connection and accepts only a single SELECT/WITH statement.
- The write tools (`propose_task` and `propose_campaign_update`) only create a *proposal*. The UI shows an editable confirmation card, and nothing is saved until the user clicks Confirm. The outcome is fed back into the conversation.
- The system prompt requires the copilot to ground every number in a tool call, label assumptions, and say when the data can't answer something (e.g. demographics, venue capacity, causal lift).
- Resilience: each Gemini call has a 40s timeout. On overload (503/504/429) it retries once, then falls back down `GEMINI_FALLBACK_MODELS` (default `gemini-3.7-flash,gemini-3.5-flash-lite`). A model that just failed is skipped for 5 minutes, and the reply reports which model answered.
- If Gemini blocks a reply (safety, recitation), the copilot says so instead of failing silently. Conversations are persisted in SQLite.
- The outcome of a confirmed or rejected proposal is passed to the copilot at the start of its next turn.

## Assumptions (editable in Data & Settings, labelled in the UI and by the copilot)
- Show-rate (0.75) and walk-in (100) assumptions for pre-event projections.
- Verdict thresholds and the budget elasticity (0.7).
- The initial planned budget per campaign is simulated: the approved budget is split by each campaign's share of posted spend.
- Seeded example tasks are tagged `simulated`.
