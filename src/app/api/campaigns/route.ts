import { handler } from "@/lib/http";
import { getCampaignMetrics } from "@/lib/metrics";
import { createCampaign } from "@/lib/mutations";
export const dynamic = "force-dynamic";
export const GET = handler((req: Request) => getCampaignMetrics(new URL(req.url).searchParams.get("asOf")));
export const POST = handler(async (req: Request) => createCampaign(await req.json(), "user"));
