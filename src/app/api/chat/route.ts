import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { z } from "zod";
import { handler } from "@/lib/http";
import { chat, loadConversation } from "@/lib/ai/agent";
import { getDb } from "@/lib/db";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const Body = z.object({ conversationId: z.string().uuid().nullable().optional(), message: z.string().trim().min(1).max(4000), asOf: z.string().nullable().optional() });
export const GET = handler((req: Request) => {
  const id = new URL(req.url).searchParams.get("id");
  const messages = id ? loadConversation(id)?.display ?? [] : [];
  // reflect confirm/reject decisions made after the message was stored
  const status = new Map((getDb().prepare("SELECT id, status FROM proposals WHERE conversation_id=?").all(id) as { id: string; status: string }[]).map((r) => [r.id, r.status]));
  return { messages: messages.map((m) => ({ ...m, proposals: m.proposals?.map((p) => ({ ...p, status: status.get(p.id) ?? "pending" })) })) };
});
export const POST = handler(async (req: Request) => {
  const body = Body.parse(await req.json());
  try {
    return await chat(body);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return NextResponse.json({ error: "Claude API authentication failed. Set ANTHROPIC_API_KEY in growth-center/.env.local and restart." }, { status: 503 });
    if (e instanceof Anthropic.RateLimitError) return NextResponse.json({ error: "Claude API rate limit hit. Wait a moment and retry." }, { status: 429 });
    if (e instanceof Anthropic.APIError) return NextResponse.json({ error: `Claude API error ${e.status}: ${e.message}` }, { status: 502 });
    if (e instanceof Error && /api key|apiKey|authToken|credentials/i.test(e.message)) return NextResponse.json({ error: "No Claude API credentials found. Set ANTHROPIC_API_KEY in growth-center/.env.local and restart the server." }, { status: 503 });
    throw e;
  }
});
