import { handler } from "@/lib/http";
import { getCampaignMetrics, getDiagnostics, getOverview, getTimeSeries } from "@/lib/metrics";
export const dynamic = "force-dynamic";
export const GET = handler((req: Request) => {
  const asOf = new URL(req.url).searchParams.get("asOf");
  return {
    overview: getOverview(asOf),
    campaigns: getCampaignMetrics(asOf),
    diagnostics: getDiagnostics(asOf),
    daily: getTimeSeries({ asOf, granularity: "day" }),
    weekly: getTimeSeries({ asOf, granularity: "week" }),
  };
});
