import { handler } from "@/lib/http";
import { getDb } from "@/lib/db";
export const dynamic = "force-dynamic";
export const GET = handler(() => getDb().prepare("SELECT * FROM team ORDER BY owner_id").all());
