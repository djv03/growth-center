"use client";
import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useApp } from "./AppShell";
import { api, Button, inputCls } from "./ui";

interface Trace { tool: string; input: unknown; ok: boolean; summary: string }
interface Proposal { id: string; kind: string; payload: Record<string, unknown>; rationale: string | null; status?: "pending" | "confirmed" | "rejected" }
interface Msg { role: "user" | "assistant"; text: string; trace?: Trace[]; proposals?: Proposal[]; error?: boolean }

const SUGGESTIONS = [
  "Are we on track for our visitor goal? Show the math.",
  "Which campaigns should we scale, fix or stop, and why?",
  "Where is the biggest bottleneck in the funnel?",
  "What happens if we move ₹30,000 from Paid Social to College Partnerships?",
  "What's the attendance rate by age group?",
  "Create a task for the owner of our worst campaign to fix it.",
];

const KEY = "gc.conversationId";

export default function ChatPanel({ onClose, pendingQuestion, clearPending }: { onClose: () => void; pendingQuestion: string | null; clearPending: () => void }) {
  const { asOf, refresh } = useApp();
  const [convId, setConvId] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [team, setTeam] = useState<{ owner_id: string; owner_name: string }[]>([]);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let id: string | null = null;
    try { id = localStorage.getItem(KEY); } catch {}
    if (id) {
      setConvId(id);
      api<{ messages: Msg[] }>(`/api/chat?id=${id}`).then((r) => setMsgs(r.messages)).catch(() => {});
    }
    api<{ owner_id: string; owner_name: string }[]>("/api/team").then(setTeam).catch(() => {});
  }, []);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs, busy]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput("");
    setMsgs((m) => [...m, { role: "user", text: q }]);
    setBusy(true);
    try {
      const r = await api<{ conversationId: string; reply: string; trace: Trace[]; proposals: Proposal[] }>("/api/chat", { method: "POST", json: { conversationId: convId, message: q, asOf } });
      setConvId(r.conversationId);
      try { localStorage.setItem(KEY, r.conversationId); } catch {}
      setMsgs((m) => [...m, { role: "assistant", text: r.reply, trace: r.trace, proposals: r.proposals.map((p) => ({ ...p, status: "pending" })) }]);
    } catch (e) {
      setMsgs((m) => [...m, { role: "assistant", text: (e as Error).message, error: true }]);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (pendingQuestion) { send(pendingQuestion); clearPending(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingQuestion]);

  function newChat() {
    setConvId(null);
    setMsgs([]);
    try { localStorage.removeItem(KEY); } catch {}
  }

  async function resolve(p: Proposal, action: "confirm" | "reject", edits?: Record<string, unknown>) {
    try {
      await api(`/api/proposals/${p.id}`, { method: "POST", json: { action, edits } });
      setMsgs((m) => m.map((x) => ({ ...x, proposals: x.proposals?.map((y) => (y.id === p.id ? { ...y, status: action === "confirm" ? "confirmed" : "rejected" } : y)) })));
      if (action === "confirm") refresh();
    } catch (e) {
      alertInline(p.id, (e as Error).message);
    }
  }
  const [inlineErr, setInlineErr] = useState<Record<string, string>>({});
  const alertInline = (id: string, msg: string) => setInlineErr((s) => ({ ...s, [id]: msg }));

  return (
    <aside className="flex w-full max-w-[440px] shrink-0 flex-col border-l border-slate-200 bg-white max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:shadow-2xl">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
        <div>
          <div className="text-sm font-semibold">AI Growth Copilot</div>
          <div className="text-[11px] text-slate-500">Answers from live app data · snapshot {asOf}</div>
        </div>
        <div className="flex gap-1">
          <Button variant="ghost" onClick={newChat} title="Start a new conversation">New</Button>
          <Button variant="ghost" onClick={onClose} aria-label="Close copilot">✕</Button>
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {msgs.length === 0 && (
          <div className="space-y-2">
            <p className="text-xs text-slate-500">Ask about performance, diagnose a drop, test a budget move, or turn a decision into a task. Write actions always need your confirmation.</p>
            {SUGGESTIONS.map((s) => (
              <button key={s} onClick={() => send(s)} className="block w-full rounded-lg border border-slate-200 px-3 py-2 text-left text-xs text-slate-700 hover:border-indigo-300 hover:bg-indigo-50">
                {s}
              </button>
            ))}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={m.role === "user" ? "flex justify-end" : ""}>
            {m.role === "user" ? (
              <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-indigo-600 px-3 py-2 text-sm text-white">{m.text}</div>
            ) : (
              <div className="space-y-2">
                {m.trace && m.trace.length > 0 && (
                  <details className="rounded-md bg-slate-50 px-2 py-1 text-[11px] text-slate-500">
                    <summary className="cursor-pointer select-none">Evidence: {m.trace.length} data call{m.trace.length > 1 ? "s" : ""} ({[...new Set(m.trace.map((t) => t.tool))].join(", ")})</summary>
                    <ul className="mt-1 space-y-1">
                      {m.trace.map((t, j) => (
                        <li key={j} className="font-mono">
                          <span className={t.ok ? "text-emerald-600" : "text-rose-600"}>{t.ok ? "✓" : "✗"}</span> {t.tool}({JSON.stringify(t.input).slice(0, 160)}) → {t.summary}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className={`prose-chat text-sm leading-relaxed ${m.error ? "rounded-md bg-rose-50 p-2 text-rose-700" : "text-slate-800"}`}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.text || "_(no text)_"}</ReactMarkdown>
                </div>
                {m.proposals?.map((p) => (
                  <ProposalCard key={p.id} p={p} team={team} onResolve={resolve} error={inlineErr[p.id]} />
                ))}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="animate-pulse text-xs text-slate-400">Analysing live data…</div>}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(e) => { e.preventDefault(); send(input); }}
        className="border-t border-slate-100 p-3"
      >
        <div className="flex gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }}
            rows={2}
            placeholder="Ask the copilot… (Enter to send)"
            className={`${inputCls} resize-none`}
          />
          <Button type="submit" disabled={busy || !input.trim()}>Send</Button>
        </div>
      </form>
    </aside>
  );
}

function ProposalCard({ p, team, onResolve, error }: { p: Proposal; team: { owner_id: string; owner_name: string }[]; onResolve: (p: Proposal, a: "confirm" | "reject", edits?: Record<string, unknown>) => void; error?: string }) {
  const [edit, setEdit] = useState<Record<string, unknown>>({});
  const v = { ...p.payload, ...edit } as Record<string, string | number | null | Record<string, unknown>>;
  const done = p.status && p.status !== "pending";
  return (
    <div className={`rounded-lg border p-3 text-xs ${done ? "border-slate-200 bg-slate-50" : "border-indigo-200 bg-indigo-50/50"}`}>
      <div className="mb-2 flex items-center justify-between">
        <span className="font-semibold text-indigo-800">{p.kind === "task" ? "Proposed task" : "Proposed campaign change"}</span>
        {done && <span className={p.status === "confirmed" ? "font-semibold text-emerald-700" : "text-slate-500"}>{p.status === "confirmed" ? "✓ Saved" : "Rejected"}</span>}
      </div>
      {p.kind === "task" ? (
        <div className="space-y-1.5">
          <input disabled={!!done} className={inputCls} value={String(v.title ?? "")} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
          {v.description ? <p className="text-slate-600">{String(v.description)}</p> : null}
          <div className="grid grid-cols-3 gap-1.5">
            <select disabled={!!done} className={inputCls} value={String(v.owner_id ?? "")} onChange={(e) => setEdit({ ...edit, owner_id: e.target.value || null })}>
              <option value="">Unassigned</option>
              {team.map((t) => <option key={t.owner_id} value={t.owner_id}>{t.owner_name}</option>)}
            </select>
            <input disabled={!!done} type="date" className={inputCls} value={String(v.due_date ?? "")} onChange={(e) => setEdit({ ...edit, due_date: e.target.value || null })} />
            <select disabled={!!done} className={inputCls} value={String(v.priority ?? "medium")} onChange={(e) => setEdit({ ...edit, priority: e.target.value })}>
              {["high", "medium", "low"].map((x) => <option key={x}>{x}</option>)}
            </select>
          </div>
          {v.campaign_id ? <div className="text-slate-500">Campaign: {String(v.campaign_id)}</div> : null}
        </div>
      ) : (
        <div className="space-y-1 text-slate-700">
          <div><b>{String((v.current as Record<string, unknown>)?.campaign_name ?? v.campaign_id)}</b></div>
          {v.status !== undefined && <div>Status: {String((v.current as Record<string, unknown>)?.status)} → <b>{String(v.status)}</b></div>}
          {v.budget_inr !== undefined && <div>Planned budget: ₹{Number((v.current as Record<string, unknown>)?.budget_inr ?? 0).toLocaleString("en-IN")} → <b>₹{Number(v.budget_inr).toLocaleString("en-IN")}</b></div>}
          {v.owner_id !== undefined && <div>Owner → <b>{team.find((t) => t.owner_id === v.owner_id)?.owner_name ?? String(v.owner_id)}</b></div>}
          {p.rationale && <p className="text-slate-500">{p.rationale}</p>}
        </div>
      )}
      {error && <div className="mt-2 text-rose-700">{error}</div>}
      {!done && (
        <div className="mt-2 flex gap-2">
          <Button onClick={() => onResolve(p, "confirm", Object.keys(edit).length ? edit : undefined)}>Confirm &amp; save</Button>
          <Button variant="secondary" onClick={() => onResolve(p, "reject")}>Reject</Button>
        </div>
      )}
    </div>
  );
}
