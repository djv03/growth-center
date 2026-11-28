import { handler } from "@/lib/http";
import { getSettings } from "@/lib/db";
import { updateSettings } from "@/lib/mutations";
export const dynamic = "force-dynamic";
export const GET = handler(() => getSettings());
export const PATCH = handler(async (req: Request) => { updateSettings(await req.json(), "user"); return getSettings(); });
