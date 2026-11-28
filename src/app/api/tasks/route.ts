import { handler } from "@/lib/http";
import { getDb } from "@/lib/db";
import { createTask } from "@/lib/mutations";
export const dynamic = "force-dynamic";
export const GET = handler(() => getDb().prepare(`SELECT t.*, c.campaign_name, tm.owner_name FROM tasks t
  LEFT JOIN campaigns c ON c.campaign_id=t.campaign_id LEFT JOIN team tm ON tm.owner_id=t.owner_id
  ORDER BY CASE t.status WHEN 'done' THEN 1 ELSE 0 END, t.due_date IS NULL, t.due_date`).all());
export const POST = handler(async (req: Request) => createTask(await req.json(), "user"));
