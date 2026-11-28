import { handler } from "@/lib/http";
import { upsertDaily } from "@/lib/mutations";
export const POST = handler(async (req: Request) => upsertDaily(await req.json(), "user"));
