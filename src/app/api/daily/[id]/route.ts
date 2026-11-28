import { handler } from "@/lib/http";
import { deleteDaily, upsertDaily } from "@/lib/mutations";
type Ctx = { params: Promise<{ id: string }> };
export const PUT = handler(async (req: Request, { params }: Ctx) => upsertDaily(await req.json(), "user", (await params).id));
export const DELETE = handler(async (_req: Request, { params }: Ctx) => deleteDaily((await params).id, "user"));
