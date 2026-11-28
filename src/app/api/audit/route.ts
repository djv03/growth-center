import { handler } from "@/lib/http";
import { getDb } from "@/lib/db";
export const dynamic = "force-dynamic";
export const GET = handler(() => getDb().prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT 200").all());
