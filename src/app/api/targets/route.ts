import { handler } from "@/lib/http";
import { getDb } from "@/lib/db";
import { addTargetVersion } from "@/lib/mutations";
export const dynamic = "force-dynamic";
export const GET = handler(() => getDb().prepare("SELECT rowid AS id, * FROM targets ORDER BY effective_at").all());
export const POST = handler(async (req: Request) => addTargetVersion(await req.json(), "user"));
