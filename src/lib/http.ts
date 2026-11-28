import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { ensureSeeded } from "./mutations";

/** Wrap a route handler: seed on first use, map validation errors to 400. */
export function handler<A extends unknown[]>(fn: (...args: A) => Promise<unknown> | unknown) {
  return async (...args: A) => {
    try {
      await ensureSeeded();
      const out = await fn(...args);
      return out instanceof Response ? out : NextResponse.json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof ZodError) return NextResponse.json({ error: "Invalid input", issues: e.issues }, { status: 400 });
      const msg = (e as Error).message ?? "Server error";
      const status = /not found/i.test(msg) ? 404 : /unknown|invalid|no fields|already/i.test(msg) ? 400 : 500;
      if (status === 500) console.error(e);
      return NextResponse.json({ error: msg }, { status });
    }
  };
}
