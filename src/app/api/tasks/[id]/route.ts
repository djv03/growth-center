import { handler } from "@/lib/http";
import { deleteTask, updateTask } from "@/lib/mutations";
type Ctx = { params: Promise<{ id: string }> };
export const PATCH = handler(async (req: Request, { params }: Ctx) => updateTask(Number((await params).id), await req.json(), "user"));
export const DELETE = handler(async (_req: Request, { params }: Ctx) => deleteTask(Number((await params).id), "user"));
