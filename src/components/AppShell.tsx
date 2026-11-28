"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import ChatPanel from "./ChatPanel";
import { api } from "./ui";

interface Ctx {
  asOf: string | null;
  setAsOf: (d: string) => void;
  version: number;           // bump to make every view refetch after a data change
  refresh: () => void;
  bounds: { start: string; end: string; eventStart: string } | null;
  askCopilot: (q: string) => void;
}
const AppCtx = createContext<Ctx | null>(null);
export const useApp = () => {
  const c = useContext(AppCtx);
  if (!c) throw new Error("useApp outside AppShell");
  return c;
};

const NAV = [
  { href: "/", label: "Overview", icon: "◎" },
  { href: "/campaigns", label: "Campaigns", icon: "▤" },
  { href: "/decisions", label: "Decisions", icon: "⚖" },
  { href: "/tasks", label: "Tasks", icon: "☑" },
  { href: "/data", label: "Data & Settings", icon: "⛁" },
];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [asOf, setAsOfState] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [bounds, setBounds] = useState<Ctx["bounds"]>(null);
  const [chatOpen, setChatOpen] = useState(true);
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);

  useEffect(() => {
    api<Record<string, string>>("/api/settings").then((s) => setAsOfState(s.as_of)).catch(() => setAsOfState("2025-04-20"));
    api<{ overview: { event: { history_start: string; history_end: string; event_starts_at: string } } }>("/api/dashboard")
      .then((d) => setBounds({ start: d.overview.event.history_start, end: d.overview.event.history_end, eventStart: d.overview.event.event_starts_at.slice(0, 10) }))
      .catch(() => {});
  }, [version]);

  const setAsOf = useCallback((d: string) => {
    setAsOfState(d);
    api("/api/settings", { method: "PATCH", json: { as_of: d } }).catch(() => {});
  }, []);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const askCopilot = useCallback((q: string) => { setChatOpen(true); setPendingQuestion(q); }, []);

  return (
    <AppCtx.Provider value={{ asOf, setAsOf, version, refresh, bounds, askCopilot }}>
      <div className="flex h-screen overflow-hidden">
        <aside className="hidden w-52 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
          <div className="px-4 py-4">
            <div className="text-sm font-bold tracking-tight text-slate-900">Growth Center</div>
            <div className="text-[11px] text-slate-500">CampusFest · Attendee growth</div>
          </div>
          <nav className="flex-1 space-y-0.5 px-2">
            {NAV.map((n) => {
              const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
              return (
                <Link key={n.href} href={n.href} className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm ${active ? "bg-indigo-50 font-medium text-indigo-700" : "text-slate-600 hover:bg-slate-50"}`}>
                  <span className="w-4 text-center text-slate-400">{n.icon}</span>
                  {n.label}
                </Link>
              );
            })}
          </nav>
          <div className="border-t border-slate-100 p-3 text-[11px] leading-snug text-slate-400">
            Source data is synthetic (fictional CampusFest 2025). Assumptions are labelled and editable under Data &amp; Settings.
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-2.5">
            <nav className="flex gap-1 md:hidden">
              {NAV.map((n) => (
                <Link key={n.href} href={n.href} className="rounded px-2 py-1 text-xs text-slate-600 hover:bg-slate-100">{n.label.split(" ")[0]}</Link>
              ))}
            </nav>
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <span className="font-medium">Snapshot as of</span>
              <input
                type="date"
                value={asOf ?? ""}
                min={bounds?.start}
                max={bounds?.end}
                onChange={(e) => e.target.value && setAsOf(e.target.value)}
                className="rounded-md border border-slate-300 px-2 py-1 text-xs"
              />
              {bounds && (
                <div className="hidden gap-1 lg:flex">
                  {[["Launch +4w", "2025-02-12"], ["Mid-campaign", "2025-03-10"], ["Pre-event", "2025-04-11"], ["Final", bounds.end]].map(([l, d]) => (
                    <button key={l} onClick={() => setAsOf(d)} className={`rounded px-2 py-1 ${asOf === d ? "bg-slate-800 text-white" : "bg-slate-100 hover:bg-slate-200"}`}>{l}</button>
                  ))}
                </div>
              )}
              {asOf && bounds && <span className="text-slate-400">· end of day IST · {asOf < bounds.eventStart ? "pre-event view (projections)" : "event/post-event view (actuals)"}</span>}
            </div>
            <div className="ml-auto">
              <button onClick={() => setChatOpen((o) => !o)} className={`rounded-md px-3 py-1.5 text-xs font-medium ${chatOpen ? "bg-indigo-600 text-white" : "bg-indigo-50 text-indigo-700 hover:bg-indigo-100"}`}>
                ✦ AI Copilot
              </button>
            </div>
          </header>
          <div className="flex min-h-0 flex-1">
            <main className="min-w-0 flex-1 overflow-y-auto p-4 lg:p-6">{asOf ? children : null}</main>
            {chatOpen && (
              <ChatPanel
                onClose={() => setChatOpen(false)}
                pendingQuestion={pendingQuestion}
                clearPending={() => setPendingQuestion(null)}
              />
            )}
          </div>
        </div>
      </div>
    </AppCtx.Provider>
  );
}
