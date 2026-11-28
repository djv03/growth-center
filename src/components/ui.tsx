"use client";
import React from "react";

export const inr = (v: number | null | undefined, opts: { compact?: boolean } = {}) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (opts.compact && Math.abs(v) >= 100000) return `₹${(v / 100000).toFixed(2)}L`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
};
export const n = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : Math.round(v).toLocaleString("en-IN"));
export const pct = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(d)}%`);

export function Card({ title, subtitle, right, children, className = "" }: { title?: React.ReactNode; subtitle?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white p-4 shadow-sm ${className}`}>
      {(title || right) && (
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            {title && <h2 className="text-sm font-semibold text-slate-800">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function Progress({ value, tone = "indigo" }: { value: number | null; tone?: "indigo" | "emerald" | "amber" | "rose" }) {
  const v = Math.max(0, Math.min(1, value ?? 0));
  const c = { indigo: "bg-indigo-500", emerald: "bg-emerald-500", amber: "bg-amber-500", rose: "bg-rose-500" }[tone];
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
      <div className={`h-full ${c}`} style={{ width: `${v * 100}%` }} />
    </div>
  );
}

const verdictStyle: Record<string, string> = {
  scale: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  keep: "bg-sky-50 text-sky-700 ring-sky-200",
  fix: "bg-amber-50 text-amber-800 ring-amber-200",
  stop: "bg-rose-50 text-rose-700 ring-rose-200",
  insufficient_data: "bg-slate-50 text-slate-600 ring-slate-200",
};
export function VerdictBadge({ verdict, title }: { verdict: string; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ring-1 ${verdictStyle[verdict] ?? verdictStyle.keep}`}>
      {verdict === "insufficient_data" ? "need data" : verdict}
    </span>
  );
}

const statusStyle: Record<string, string> = {
  active: "bg-emerald-50 text-emerald-700",
  planned: "bg-violet-50 text-violet-700",
  paused: "bg-amber-50 text-amber-800",
  stopped: "bg-slate-100 text-slate-600",
  todo: "bg-slate-100 text-slate-700",
  in_progress: "bg-sky-50 text-sky-700",
  blocked: "bg-rose-50 text-rose-700",
  done: "bg-emerald-50 text-emerald-700",
  high: "bg-rose-50 text-rose-700",
  medium: "bg-amber-50 text-amber-800",
  low: "bg-slate-100 text-slate-600",
};
export function Pill({ value }: { value: string }) {
  return <span className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium ${statusStyle[value] ?? "bg-slate-100 text-slate-700"}`}>{value.replace("_", " ")}</span>;
}

export function Button({ variant = "primary", className = "", ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  const v = {
    primary: "bg-indigo-600 text-white hover:bg-indigo-700 disabled:bg-indigo-300",
    secondary: "bg-white text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50",
    danger: "bg-white text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50",
    ghost: "text-slate-600 hover:bg-slate-100",
  }[variant];
  return <button {...props} className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed ${v} ${className}`} />;
}

export const inputCls = "w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500";

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
      {children}
      {hint && <span className="mt-0.5 block text-[11px] text-slate-400">{hint}</span>}
    </label>
  );
}

export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700" aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export async function api<T = unknown>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { "Content-Type": "application/json", ...(init?.headers ?? {}) } : init?.headers,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const issues = (data as { issues?: { path: (string | number)[]; message: string }[] }).issues;
    throw new Error(issues ? issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : (data as { error?: string }).error ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500">{children}</div>;
}

export function Loading() {
  return <div className="p-8 text-center text-sm text-slate-400">Loading…</div>;
}

export function ErrorBox({ error }: { error: string | null }) {
  if (!error) return null;
  return <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>;
}
