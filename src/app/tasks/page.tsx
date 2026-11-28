"use client";
import { useEffect, useMemo, useState } from "react";
import { useApp } from "@/components/AppShell";
import { api, Button, Card, Empty, ErrorBox, Field, inputCls, Loading, Modal, Pill } from "@/components/ui";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Task { task_id: number; title: string; description: string | null; campaign_id: string | null; campaign_name: string | null; owner_id: string | null; owner_name: string | null; due_date: string | null; status: string; priority: string; source: string; updated_at: string }
const STATUSES = ["todo", "in_progress", "blocked", "done"] as const;

export default function TasksPage() {
  const { asOf, version, refresh, askCopilot } = useApp();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [team, setTeam] = useState<{ owner_id: string; owner_name: string }[]>([]);
  const [camps, setCamps] = useState<{ campaign_id: string; campaign_name: string }[]>([]);
  const [filter, setFilter] = useState({ owner: "", campaign: "", source: "" });
  const [edit, setEdit] = useState<Partial<Task> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<Task[]>("/api/tasks").then(setTasks).catch((e) => setErr(e.message));
    api<any[]>("/api/team").then(setTeam);
    api<{ rows: any[] }>(`/api/campaigns?asOf=${asOf}`).then((r) => setCamps(r.rows));
  }, [version, asOf]);

  const shown = useMemo(() => (tasks ?? []).filter((t) => (!filter.owner || t.owner_id === filter.owner) && (!filter.campaign || t.campaign_id === filter.campaign) && (!filter.source || t.source === filter.source)), [tasks, filter]);

  async function setStatus(t: Task, status: string) {
    try { await api(`/api/tasks/${t.task_id}`, { method: "PATCH", json: { status } }); refresh(); } catch (e) { setErr((e as Error).message); }
  }

  if (!tasks) return err ? <ErrorBox error={err} /> : <Loading />;
  const overdue = (t: Task) => t.status !== "done" && t.due_date && asOf && t.due_date < asOf;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">Tasks &amp; action items</h1>
          <p className="text-xs text-slate-500">Overdue is judged against the snapshot date ({asOf}). Tasks from the copilot are tagged <Pill value="ai_copilot" />; seeded examples are tagged <Pill value="simulated" />.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => askCopilot("Review our open and overdue tasks against current campaign performance. Are we working on the right things? What's missing?")}>✦ Review with copilot</Button>
          <Button onClick={() => setEdit({ status: "todo", priority: "medium" })}>+ New task</Button>
        </div>
      </div>
      <ErrorBox error={err} />
      <div className="flex flex-wrap gap-2 text-xs">
        <select className={`${inputCls} w-auto`} value={filter.owner} onChange={(e) => setFilter({ ...filter, owner: e.target.value })}>
          <option value="">All owners</option>{team.map((t) => <option key={t.owner_id} value={t.owner_id}>{t.owner_name}</option>)}
        </select>
        <select className={`${inputCls} w-auto`} value={filter.campaign} onChange={(e) => setFilter({ ...filter, campaign: e.target.value })}>
          <option value="">All campaigns</option>{camps.map((c) => <option key={c.campaign_id} value={c.campaign_id}>{c.campaign_name}</option>)}
        </select>
        <select className={`${inputCls} w-auto`} value={filter.source} onChange={(e) => setFilter({ ...filter, source: e.target.value })}>
          <option value="">All sources</option>{["manual", "ai_copilot", "simulated"].map((s) => <option key={s}>{s}</option>)}
        </select>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {STATUSES.map((s) => {
          const col = shown.filter((t) => t.status === s);
          return (
            <Card key={s} title={<span className="flex items-center gap-2"><Pill value={s} /> <span className="text-slate-400">{col.length}</span></span>} className="bg-slate-50/50">
              <div className="space-y-2">
                {col.length === 0 && <Empty>No tasks</Empty>}
                {col.map((t) => (
                  <div key={t.task_id} className={`rounded-lg border bg-white p-2.5 text-xs shadow-sm ${overdue(t) ? "border-rose-300" : "border-slate-200"}`}>
                    <button onClick={() => setEdit(t)} className="text-left font-medium text-slate-800 hover:text-indigo-600">{t.title}</button>
                    <div className="mt-1 flex flex-wrap gap-1"><Pill value={t.priority} />{t.source !== "manual" && <Pill value={t.source} />}</div>
                    <div className="mt-1.5 text-[11px] text-slate-500">
                      {t.owner_name ?? "Unassigned"} · {t.campaign_name ?? "No campaign"}
                      <div className={overdue(t) ? "font-medium text-rose-600" : ""}>{t.due_date ? `Due ${t.due_date}${overdue(t) ? " · overdue" : ""}` : "No due date"}</div>
                    </div>
                    <select className="mt-2 w-full rounded border border-slate-200 px-1 py-0.5 text-[11px]" value={t.status} onChange={(e) => setStatus(t, e.target.value)}>
                      {STATUSES.map((x) => <option key={x} value={x}>{x.replace("_", " ")}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            </Card>
          );
        })}
      </div>
      <TaskModal value={edit} team={team} camps={camps} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh(); }} />
    </div>
  );
}

function TaskModal({ value, team, camps, onClose, onSaved }: { value: Partial<Task> | null; team: any[]; camps: any[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Partial<Task>>({});
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setF(value ?? {}); setErr(null); }, [value]);
  if (!value) return null;
  async function save() {
    const body = { title: f.title, description: f.description || null, campaign_id: f.campaign_id || null, owner_id: f.owner_id || null, due_date: f.due_date || null, status: f.status, priority: f.priority };
    try {
      if (f.task_id) await api(`/api/tasks/${f.task_id}`, { method: "PATCH", json: body });
      else await api("/api/tasks", { method: "POST", json: body });
      onSaved();
    } catch (e) { setErr((e as Error).message); }
  }
  async function del() {
    try { await api(`/api/tasks/${f.task_id}`, { method: "DELETE" }); onSaved(); } catch (e) { setErr((e as Error).message); }
  }
  return (
    <Modal open title={f.task_id ? `Task #${f.task_id}` : "New task"} onClose={onClose}>
      <div className="space-y-2">
        <Field label="Title"><input className={inputCls} value={f.title ?? ""} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Description"><textarea rows={3} className={inputCls} value={f.description ?? ""} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Owner"><select className={inputCls} value={f.owner_id ?? ""} onChange={(e) => setF({ ...f, owner_id: e.target.value })}><option value="">Unassigned</option>{team.map((t) => <option key={t.owner_id} value={t.owner_id}>{t.owner_name}</option>)}</select></Field>
          <Field label="Campaign"><select className={inputCls} value={f.campaign_id ?? ""} onChange={(e) => setF({ ...f, campaign_id: e.target.value })}><option value="">None</option>{camps.map((c) => <option key={c.campaign_id} value={c.campaign_id}>{c.campaign_name}</option>)}</select></Field>
          <Field label="Due date"><input type="date" className={inputCls} value={f.due_date ?? ""} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
          <Field label="Priority"><select className={inputCls} value={f.priority ?? "medium"} onChange={(e) => setF({ ...f, priority: e.target.value })}>{["high", "medium", "low"].map((p) => <option key={p}>{p}</option>)}</select></Field>
          <Field label="Status"><select className={inputCls} value={f.status ?? "todo"} onChange={(e) => setF({ ...f, status: e.target.value })}>{STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</select></Field>
        </div>
        <ErrorBox error={err} />
        <div className="flex justify-between pt-1">
          {f.task_id ? <Button variant="danger" onClick={del}>Delete</Button> : <span />}
          <div className="flex gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Save</Button></div>
        </div>
      </div>
    </Modal>
  );
}
