import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { verifyAgentmailSignature } from "@/lib/channels/agentmail/verify-signature";
import { findUnsubscribeRoute } from "@/lib/email/reply-routes";

export const runtime = "nodejs";

// AgentMail webhook fields like from_, to, cc can be a string or string[].
// Normalize to string[] so downstream code handles both shapes.
function toStringArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.filter((v): v is string => typeof v === "string");
  if (typeof val === "string" && val.length > 0) return [val];
  return [];
}

// Extract bare email from "Display Name <email@example.com>" format.
function extractEmail(raw: string): string {
  const match = raw.match(/<([^>]+)>/);
  return match ? match[1] : raw;
}

export async function POST(req: Request) {
  const rawBody = await req.text();

  const headers = {
    "svix-id": req.headers.get("svix-id") ?? "",
    "svix-timestamp": req.headers.get("svix-timestamp") ?? "",
    "svix-signature": req.headers.get("svix-signature") ?? "",
  };

  const payload = verifyAgentmailSignature(rawBody, headers);
  if (!payload) {
    return new Response("invalid signature", { status: 401 });
  }

  const event = payload as { event_type?: string; event_id?: string; [key: string]: unknown };
  const eventType = event.event_type ?? "";
  const eventId = event.event_id ?? "";

  if (eventType === "message.received") {
    const msg = event.message as Record<string, unknown> | undefined;
    if (!msg) {
      logger.warn("agentmail.missing_message_field", { eventId });
      return new Response("missing message", { status: 400 });
    }

    // Self-send guard: messages we sent come back with "sent" label.
    const labels = msg.labels as string[] | undefined;
    if (Array.isArray(labels) && labels.includes("sent")) {
      return new Response("ok", { status: 200 });
    }

    // One-click unsubscribe: intercept emails to unsubscribe+{tenant}+{email}@...
    // before hitting the agent loop. The work is a single upsert so inline is fine.
    const toAddresses = toStringArray(msg.to);
    const unsubAddr = toAddresses
      .map(extractEmail)
      .find((e) => e.startsWith("unsubscribe+") && e.endsWith("@mail.village.example.com"));

    if (unsubAddr) {
      const localPart = unsubAddr.split("@")[0]!;
      const parts = localPart.split("+");
      if (parts.length >= 3) {
        const tenantId = parts[1]!;
        const recipientEmail = decodeURIComponent(parts.slice(2).join("+"));

        await prisma.suppression.upsert({
          where: {
            tenantId_channel_address: {
              tenantId,
              channel: "email",
              address: recipientEmail.toLowerCase(),
            },
          },
          create: {
            tenantId,
            channel: "email",
            address: recipientEmail.toLowerCase(),
            reason: "unsubscribed",
          },
          update: { reason: "unsubscribed", allowedAt: null },
        });

        logger.info("unsubscribe.processed", { tenantId, address: recipientEmail });
        return new Response("ok", { status: 200 });
      }
    }

    // List-Unsubscribe now points at replies+{code}@; an unsubscribe code
    // carries the tenant and recipient, so this is the same single upsert.
    const unsubRoute = await findUnsubscribeRoute(toAddresses.map(extractEmail));
    if (unsubRoute?.recipientEmail) {
      await prisma.suppression.upsert({
        where: {
          tenantId_channel_address: {
            tenantId: unsubRoute.tenantId,
            channel: "email",
            address: unsubRoute.recipientEmail,
          },
        },
        create: {
          tenantId: unsubRoute.tenantId,
          channel: "email",
          address: unsubRoute.recipientEmail,
          reason: "unsubscribed",
        },
        update: { reason: "unsubscribed", allowedAt: null },
      });
      logger.info("unsubscribe.processed", {
        tenantId: unsubRoute.tenantId,
        address: unsubRoute.recipientEmail,
      });
      return new Response("ok", { status: 200 });
    }

    const attachmentsRaw = (msg.attachments ?? []) as Array<Record<string, unknown>>;

    const fromRaw = toStringArray(msg.from_ ?? msg.from)[0] ?? "";
    const fromEmail = extractEmail(fromRaw);

    await inngest.send({
      name: "comms/inbound.email",
      data: {
        agentmailMessageId: msg.message_id as string,
        agentmailThreadId: msg.thread_id as string,
        inboxId: msg.inbox_id as string,
        from: fromEmail,
        fromDisplayName: fromRaw !== fromEmail ? fromRaw.replace(/<[^>]+>/, "").trim() : null,
        to: toStringArray(msg.to).map(extractEmail),
        cc: toStringArray(msg.cc).map(extractEmail),
        subject: (msg.subject as string) ?? "",
        bodyText: (msg.text as string) ?? "",
        bodyHtml: (msg.html as string) ?? null,
        inReplyTo: (msg.in_reply_to as string) ?? null,
        references: (msg.references as string[]) ?? [],
        attachments: attachmentsRaw.map((a) => ({
          attachmentId: a.attachment_id as string,
          filename: a.filename as string,
          contentType: a.content_type as string,
          sizeBytes: a.size as number,
          inline: (a.inline as boolean) ?? false,
        })),
        receivedAt: (msg.timestamp as string) ?? new Date().toISOString(),
        eventId,
      },
    });

    return new Response("ok", { status: 200 });
  }

  if (eventType === "message.bounced" || eventType === "message.complained") {
    await inngest.send({
      name: "comms/email.delivery_event",
      data: {
        eventType,
        eventId,
        payload: event,
      },
    });

    return new Response("ok", { status: 200 });
  }

  // All other event types: acknowledge without action.
  return new Response("ok", { status: 200 });
}
