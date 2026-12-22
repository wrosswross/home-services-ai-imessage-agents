// Idempotent dev seed script.
// Reads an existing public.provider_profiles row (the "tenant"), then creates
// or updates the comms.* rows needed for testing:
//   - ChannelEndpoint  (maps BLOOIO_DEFAULT_NUMBER to the tenant)
//   - Actor            (provider actor linked to the provider_profiles row)
//
// This script does NOT write to public.*; those tables are owned by the app
// team. If no provider_profile exists, it prints instructions and exits.
//
// Run: pnpm seed:dev

import "dotenv/config"; // loads .env.local via dotenv if present
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient({ log: ["error"] });

async function main() {
  console.log("Dev seed\n");

  // ── 1. Read BLOOIO_DEFAULT_NUMBER ─────────────────────────────────────────
  const defaultNumber = process.env.BLOOIO_DEFAULT_NUMBER;
  if (!defaultNumber) {
    console.error("BLOOIO_DEFAULT_NUMBER is not set. Add it to .env.local and retry.");
    process.exit(1);
  }
  console.log(`Blooio number : ${defaultNumber}`);

  // ── 2. Look up a public.provider_profiles row ────────────────────────────
  // tenantId = provider_profiles.id in this codebase (no separate tenants table).
  const provider = await prisma.$queryRaw<
    Array<{ id: string; user_id: string; business_name: string | null }>
  >`SELECT id, user_id, business_name FROM public.provider_profiles LIMIT 1`;

  if (provider.length === 0) {
    console.error(
      "\nNo rows in public.provider_profiles found.\n" +
        "Create a provider account in the Village app (or insert directly into\n" +
        "public.users + public.provider_profiles), then re-run this script.",
    );
    process.exit(1);
  }

  const { id: tenantId, user_id: userId, business_name } = provider[0]!;
  console.log(`Tenant (provider_profiles.id) : ${tenantId}`);
  console.log(`Business name                 : ${business_name ?? "(none)"}`);
  console.log(`User id                       : ${userId}`);

  // Also read phone from public.users if available.
  const userRow = await prisma.$queryRaw<
    Array<{ phone: string | null }>
  >`SELECT phone FROM public.users WHERE id = ${userId}::uuid LIMIT 1`;

  const providerPhone: string | null = userRow[0]?.phone ?? null;
  console.log(`Provider phone                : ${providerPhone ?? "(not set)"}`);

  // ── 3. Upsert ChannelEndpoint ──────────────────────────────────────────────
  const existingEndpoint = await prisma.channelEndpoint.findFirst({
    where: { channel: "sms", address: defaultNumber },
  });

  if (existingEndpoint) {
    console.log(`\nChannelEndpoint already exists: ${existingEndpoint.id}`);
  } else {
    const ep = await prisma.channelEndpoint.create({
      data: {
        tenantId,
        channel: "sms",
        address: defaultNumber,
        purpose: "primary",
        active: true,
      },
    });
    console.log(`\nCreated ChannelEndpoint       : ${ep.id}`);
    console.log(`  address                     : ${ep.address}`);
    console.log(`  tenantId                    : ${ep.tenantId}`);
  }

  // ── 4. Upsert email ChannelEndpoint ────────────────────────────────────────
  const testInboxEmail = "test-provider@mail.village.example.com";
  const existingEmailEndpoint = await prisma.channelEndpoint.findFirst({
    where: { channel: "email", address: testInboxEmail },
  });

  const devInboxExternalId =
    process.env.AGENTMAIL_DEV_INBOX_ID?.trim() || "dev-inbox-id";

  if (existingEmailEndpoint) {
    console.log(`\nEmail ChannelEndpoint exists  : ${existingEmailEndpoint.id}`);
    // AgentMail may use the inbox email as inboxId (e.g. test-provider@...). Only
    // fill external_id when missing, never overwrite a working value.
    if (!existingEmailEndpoint.externalId) {
      await prisma.channelEndpoint.update({
        where: { id: existingEmailEndpoint.id },
        data: { externalId: devInboxExternalId },
      });
      console.log(`  Set externalId              : ${devInboxExternalId}`);
    }
  } else {
    const emailEp = await prisma.channelEndpoint.create({
      data: {
        tenantId,
        channel: "email",
        address: testInboxEmail,
        externalId: devInboxExternalId,
        purpose: "primary",
        active: true,
      },
    });
    console.log(`\nCreated email ChannelEndpoint : ${emailEp.id}`);
    console.log(`  address                     : ${emailEp.address}`);
    console.log(`  tenantId                    : ${emailEp.tenantId}`);
  }

  // ── 5. Upsert ProviderPreferences (transactional email on by default) ─────
  await prisma.providerPreferences.upsert({
    where: { tenantId },
    create: {
      tenantId,
      proactiveEnabled: true,
      channelPolicy: {
        email: {
          outboundEnabled: true,
          quoteDelivery: true,
          invoiceDelivery: true,
          jobCompletionReport: true,
          dailyDigest: true,
          weeklyDigest: true,
          monthlyDigest: true,
          quoteFollowUps: false,
          paymentReminders: false,
          seasonalOutreach: false,
        },
      },
    },
    update: {},
  });
  console.log("\nProviderPreferences upserted (proactive + outbound email enabled)");

  // ── 6. Upsert provider Actor ───────────────────────────────────────────────
  const existingActor =
    providerPhone
      ? await prisma.actor.findUnique({ where: { phoneE164: providerPhone } })
      : await prisma.actor.findFirst({ where: { tenantId, kind: "provider" } });

  if (existingActor) {
    console.log(`Provider Actor already exists : ${existingActor.id}`);
    // Ensure email is set for email channel testing
    if (!existingActor.email) {
      await prisma.actor.update({
        where: { id: existingActor.id },
        data: { email: testInboxEmail },
      });
      console.log(`  Updated actor email         : ${testInboxEmail}`);
    }
  } else {
    const actor = await prisma.actor.create({
      data: {
        kind: "provider",
        tenantId,
        phoneE164: providerPhone ?? null,
        email: testInboxEmail,
        linkedUserId: userId,
      },
    });
    console.log(`Created provider Actor        : ${actor.id}`);
    console.log(`  phone                       : ${actor.phoneE164 ?? "(none)"}`);
    console.log(`  email                       : ${actor.email ?? "(none)"}`);
    console.log(`  tenantId                    : ${actor.tenantId}`);
  }

  console.log("\nSeed complete.");
}

main()
  .catch((e) => {
    console.error("Seed failed:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
