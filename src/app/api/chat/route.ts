import { ApiError } from "@google/genai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { handler } from "@/lib/http";
import { chat, loadConversation, MissingApiKeyError, MODEL } from "@/lib/ai/agent";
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
    if (e instanceof MissingApiKeyError) return NextResponse.json({ error: e.message }, { status: 503 });
    if (e instanceof ApiError) {
      const hint =
        e.status === 400 && /api key/i.test(e.message) ? "The Gemini API key was rejected. Check GEMINI_API_KEY in growth-center/.env.local." :
        e.status === 401 || e.status === 403 ? "The Gemini API key was rejected or lacks access. Check GEMINI_API_KEY in growth-center/.env.local." :
        e.status === 404 ? `Model "${MODEL}" isn't available for this key. Set GEMINI_MODEL in growth-center/.env.local to a model your key can use.` :
        e.status === 429 ? "Gemini rate limit or free-tier quota reached. Wait a minute and retry." :
        e.status === 503 || e.status === 500 ? "Gemini is overloaded right now (retried, including a fallback model). Please try again in a minute." :
        `Gemini API error ${e.status}: ${e.message}`;
      return NextResponse.json({ error: hint }, { status: e.status === 429 ? 429 : 502 });
    }
    throw e;
  }
});
