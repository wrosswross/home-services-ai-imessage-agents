// Idempotent inbox dev seed: extends seed-dev with conversation fixtures for
// Manual testing.
//
// Run after seed:dev:
//   pnpm seed:dev && pnpm seed:inbox
//
// curl examples:
//   curl -s -H "X-Village-Tenant-Id: <tenant-uuid>" \
//     http://localhost:3000/api/inbox/needs-you | jq
//   curl -s -H "X-Village-Tenant-Id: <tenant-uuid>" \
//     "http://localhost:3000/api/inbox/threads?tab=customers" | jq

import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient({ log: ["error"] });

async function ensureConversation(
  blooioSid: string,
  data: {
    tenantId: string;
    mode: "homeowner_dm" | "crew_dm" | "provider_dm";
    primaryChannel: "sms" | "email";
    subject?: string;
    lastInboundAt?: Date;
    lastOutboundAt?: Date;
  },
) {
  const existing = await prisma.conversation.findFirst({ where: { blooioSid } });
  if (existing) return existing;

  return prisma.conversation.create({
    data: {
      tenantId: data.tenantId,
      mode: data.mode,
      channels: [data.primaryChannel],
      primaryChannel: data.primaryChannel,
      blooioSid,
      subject: data.subject ?? null,
      lastInboundAt: data.lastInboundAt ?? null,
      lastOutboundAt: data.lastOutboundAt ?? null,
      active: true,
    },
  });
}

async function ensureParticipant(
  conversationId: string,
  actorId: string,
  role: "provider" | "homeowner" | "crew" | "ai",
  contact?: { phoneE164?: string; email?: string },
) {
  const existing = await prisma.conversationParticipant.findFirst({
    where: { conversationId, actorId, removedAt: null },
  });
  if (existing) return existing;

  return prisma.conversationParticipant.create({
    data: {
      conversationId,
      actorId,
      role,
      phoneE164: contact?.phoneE164 ?? null,
      email: contact?.email ?? null,
    },
  });
}

async function ensureActor(data: {
  kind: "homeowner" | "crew" | "ai";
  phoneE164?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  tenantId?: string;
}) {
  if (data.phoneE164) {
    const byPhone = await prisma.actor.findUnique({
      where: { phoneE164: data.phoneE164 },
    });
    if (byPhone) return byPhone;
  }

  if (data.email) {
    const byEmail = await prisma.actor.findUnique({ where: { email: data.email } });
    if (byEmail) return byEmail;
  }

  return prisma.actor.create({
    data: {
      kind: data.kind,
      tenantId: data.tenantId ?? null,
      phoneE164: data.phoneE164 ?? null,
      email: data.email ?? null,
      firstName: data.firstName ?? null,
      lastName: data.lastName ?? null,
    },
  });
}

async function main() {
  console.log("Inbox dev seed\n");

  const provider = await prisma.$queryRaw<
    Array<{ id: string; user_id: string }>
  >`SELECT id, user_id FROM public.provider_profiles LIMIT 1`;

  if (provider.length === 0) {
    console.error("No provider_profiles row. Run seed:dev prerequisites first.");
    process.exit(1);
  }

  const tenantId = provider[0]!.id;
  const providerActor = await prisma.actor.findFirst({
    where: { tenantId, kind: "provider" },
  });

  if (!providerActor) {
    console.error("No provider actor. Run pnpm seed:dev first.");
    process.exit(1);
  }

  const aiActor =
    (await prisma.actor.findFirst({ where: { kind: "ai" } })) ??
    (await ensureActor({ kind: "ai", email: "village-ai@internal.example.com" }));

  const sarah = await ensureActor({
    kind: "homeowner",
    firstName: "Sarah",
    lastName: "Chen",
    phoneE164: "+14045550101",
    email: "sarah.chen@example.com",
  });

  const mike = await ensureActor({
    kind: "homeowner",
    firstName: "Mike",
    lastName: null,
    phoneE164: "+14045550102",
  });

  const phoneOnly = await ensureActor({
    kind: "homeowner",
    phoneE164: "+14045550103",
  });

  const jake = await ensureActor({
    kind: "crew",
    tenantId,
    firstName: "Jake",
    lastName: "Rivera",
    phoneE164: "+14045550104",
  });

  const now = Date.now();
  const hoursAgo = (h: number) => new Date(now - h * 60 * 60 * 1000);

  const smsThread = await ensureConversation("inbox-dev-sarah-sms", {
    tenantId,
    mode: "homeowner_dm",
    primaryChannel: "sms",
    lastInboundAt: hoursAgo(2),
    lastOutboundAt: hoursAgo(1),
  });

  const emailThread = await ensureConversation("inbox-dev-sarah-email", {
    tenantId,
    mode: "homeowner_dm",
    primaryChannel: "email",
    subject: "Re: Gutter cleaning quote",
    lastInboundAt: hoursAgo(5),
    lastOutboundAt: hoursAgo(4),
  });

  const phoneThread = await ensureConversation("inbox-dev-phone-only", {
    tenantId,
    mode: "homeowner_dm",
    primaryChannel: "sms",
    lastInboundAt: hoursAgo(8),
    lastOutboundAt: hoursAgo(7),
  });

  const crewThread = await ensureConversation("inbox-dev-crew-jake", {
    tenantId,
    mode: "crew_dm",
    primaryChannel: "sms",
    lastInboundAt: hoursAgo(3),
    lastOutboundAt: hoursAgo(2),
  });

  const providerDm = await ensureConversation("inbox-dev-provider-dm", {
    tenantId,
    mode: "provider_dm",
    primaryChannel: "sms",
    lastInboundAt: hoursAgo(1),
    lastOutboundAt: hoursAgo(0.5),
  });

  for (const [conv, homeowner] of [
    [smsThread, sarah],
    [emailThread, sarah],
    [phoneThread, phoneOnly],
  ] as const) {
    await ensureParticipant(conv.id, homeowner.id, "homeowner", {
      phoneE164: homeowner.phoneE164 ?? undefined,
      email: homeowner.email ?? undefined,
    });
    await ensureParticipant(conv.id, aiActor.id, "ai");
  }

  await ensureParticipant(crewThread.id, providerActor.id, "provider", {
    phoneE164: providerActor.phoneE164 ?? undefined,
  });
  await ensureParticipant(crewThread.id, jake.id, "crew", {
    phoneE164: jake.phoneE164 ?? undefined,
  });
  await ensureParticipant(crewThread.id, aiActor.id, "ai");

  await ensureParticipant(providerDm.id, providerActor.id, "provider", {
    phoneE164: providerActor.phoneE164 ?? undefined,
  });
  await ensureParticipant(providerDm.id, aiActor.id, "ai");

  async function ensureMessage(
    conversationId: string,
    data: {
      direction: "inbound" | "outbound";
      body: string;
      bodyText?: string;
      authorActorId: string | null;
      channel: "sms" | "email";
      subject?: string;
      createdAt: Date;
    },
  ) {
    const existing = await prisma.message.findFirst({
      where: { conversationId, body: data.body },
    });
    if (existing) return existing;

    return prisma.message.create({
      data: {
        conversationId,
        channel: data.channel,
        direction: data.direction,
        authorActorId: data.authorActorId,
        status: data.direction === "inbound" ? "received" : "sent",
        body: data.body,
        bodyText: data.bodyText ?? null,
        subject: data.subject ?? null,
        createdAt: data.createdAt,
      },
    });
  }

  await ensureMessage(smsThread.id, {
    direction: "inbound",
    body: "Thursday afternoon works if that is still open.",
    authorActorId: sarah.id,
    channel: "sms",
    createdAt: hoursAgo(2),
  });

  await ensureMessage(smsThread.id, {
    direction: "outbound",
    body: "Got it, I will confirm with the team.",
    authorActorId: null,
    channel: "sms",
    createdAt: hoursAgo(1),
  });

  await ensureMessage(emailThread.id, {
    direction: "inbound",
    body: "Can you send the updated quote?",
    bodyText: "Can you send the updated quote?",
    authorActorId: sarah.id,
    channel: "email",
    subject: "Re: Gutter cleaning quote",
    createdAt: hoursAgo(5),
  });

  await ensureMessage(emailThread.id, {
    direction: "outbound",
    body: "Working on it now.",
    authorActorId: null,
    channel: "email",
    subject: "Re: Gutter cleaning quote",
    createdAt: hoursAgo(4),
  });

  await ensureMessage(phoneThread.id, {
    direction: "inbound",
    body: "Need a quote for driveway pressure washing",
    authorActorId: phoneOnly.id,
    channel: "sms",
    createdAt: hoursAgo(8),
  });

  await ensureMessage(crewThread.id, {
    direction: "inbound",
    body: "Running 15 min late to the Johnson job",
    authorActorId: jake.id,
    channel: "sms",
    createdAt: hoursAgo(3),
  });

  await ensureMessage(providerDm.id, {
    direction: "inbound",
    body: "Yes, send the quote",
    authorActorId: providerActor.id,
    channel: "sms",
    createdAt: hoursAgo(1),
  });

  await ensureMessage(providerDm.id, {
    direction: "outbound",
    body: "Quote for Sarah Chen is ready. Send it?",
    authorActorId: null,
    channel: "sms",
    createdAt: hoursAgo(0.5),
  });

  const { createInboxTask } = await import("../src/lib/inbox/create-inbox-task");
  await createInboxTask({
    tenantId,
    kind: "confirm_send",
    title: "Send Sarah Chen a quote",
    preview: "Quote for Sarah Chen is ready. Send it?",
    referencedConversationId: emailThread.id,
    subjectActorId: sarah.id,
    alsoWriteConversationEvent: false,
  });

  // Mike thread for name-matching heuristic (first name only contact)
  const mikeThread = await ensureConversation("inbox-dev-mike-sms", {
    tenantId,
    mode: "homeowner_dm",
    primaryChannel: "sms",
    lastInboundAt: hoursAgo(6),
    lastOutboundAt: hoursAgo(5),
  });
  await ensureParticipant(mikeThread.id, mike.id, "homeowner", {
    phoneE164: mike.phoneE164 ?? undefined,
  });
  await ensureParticipant(mikeThread.id, aiActor.id, "ai");
  await ensureMessage(mikeThread.id, {
    direction: "inbound",
    body: "When can you come by?",
    authorActorId: mike.id,
    channel: "sms",
    createdAt: hoursAgo(6),
  });

  console.log(`Tenant id : ${tenantId}`);
  console.log("Inbox seed complete.");
  console.log("\nTry:");
  console.log(
    `  curl -s -H "X-Village-Tenant-Id: ${tenantId}" http://localhost:3000/api/inbox/needs-you`,
  );
}

main()
  .catch((e) => {
    console.error("Inbox seed failed:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
