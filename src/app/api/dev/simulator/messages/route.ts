// GET /api/dev/simulator/messages?conversationId=<id>
// Returns messages in a conversation in chronological order.
// Used by the simulator to poll for new messages after sending.
// Gated to non-production only.

import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (process.env.NODE_ENV === "production") {
    return new Response("Not found", { status: 404 });
  }

  const { searchParams } = new URL(req.url);
  const conversationId = searchParams.get("conversationId");

  if (!conversationId) {
    return Response.json({ error: "conversationId required" }, { status: 400 });
  }

  const messages = await prisma.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      direction: true,
      status: true,
      body: true,
      createdAt: true,
      authorActorId: true,
      blooioMessageSid: true,
    },
  });

  return Response.json({ messages });
}
