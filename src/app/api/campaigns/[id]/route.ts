import { handler } from "@/lib/http";
import { getDb } from "@/lib/db";
import { getTimeSeries } from "@/lib/metrics";
import { updateCampaign } from "@/lib/mutations";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };
export const GET = handler(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const asOf = new URL(req.url).searchParams.get("asOf");
  const c = getDb().prepare("SELECT * FROM campaigns WHERE campaign_id=?").get(id);
  if (!c) throw new Error(`Campaign ${id} not found`);
  const daily = getDb().prepare("SELECT * FROM campaign_daily_v WHERE campaign_id=? ORDER BY activity_date DESC").all(id);
  return { campaign: c, daily, series: getTimeSeries({ asOf, granularity: "day", campaignId: id }) };
});
export const PATCH = handler(async (req: Request, { params }: Ctx) => updateCampaign((await params).id, await req.json(), "user"));
