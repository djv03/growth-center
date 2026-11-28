import { z } from "zod";
import { handler } from "@/lib/http";
import { resolveProposal } from "@/lib/mutations";
type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ action: z.enum(["confirm", "reject"]), edits: z.record(z.unknown()).optional() });
export const POST = handler(async (req: Request, { params }: Ctx) => {
  const b = Body.parse(await req.json());
  return resolveProposal((await params).id, b.action, b.edits);
});
