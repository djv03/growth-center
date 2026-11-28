import { z } from "zod";
import { handler } from "@/lib/http";
import { simulateBudget } from "@/lib/metrics";
const Body = z.object({ asOf: z.string().nullable().optional(), changes: z.array(z.object({ campaign_id: z.string(), new_budget_inr: z.number().min(0) })) });
export const POST = handler(async (req: Request) => { const b = Body.parse(await req.json()); return simulateBudget(b.changes, b.asOf); });
