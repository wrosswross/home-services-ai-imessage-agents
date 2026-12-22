// Eval seed script.
// Builds a complete test world with two providers, five customers,
// conversations, bookings, quotes, invoices, memory entries, and directives
// for quality-calibration evaluation runs.
//
// Writes to BOTH public.* (users, provider_profiles, bookings, …)
// and comms.* (actors, conversations, messages, memory, …).
// All inserts use deterministic UUIDs (eeeeeeee-e0a1-*) for idempotency.
//
// Run: pnpm tsx scripts/seed-eval.ts

import { config } from "dotenv";
config({ path: ".env.local" });

import { PrismaClient, Prisma } from "@prisma/client";

if (process.env.NODE_ENV === "production") {
  console.error(
    "ERROR: seed-eval.ts must NOT run in production. " +
      "Set NODE_ENV to something other than 'production' for dev seeding.",
  );
  process.exit(1);
}

const prisma = new PrismaClient({ log: ["error"] });

// ─── Deterministic UUIDs ────────────────────────────────────────────────────

const IDS = {
  // Providers (tenant = provider_profile)
  atlShine: {
    tenant: "eeeeeeee-e0a1-0001-0001-000000000001",
    userId: "eeeeeeee-e0a1-0001-0001-000000000011",
    actor:  "eeeeeeee-e0a1-0005-0001-000000000001",
  },
  brightView: {
    tenant: "eeeeeeee-e0a1-0001-0002-000000000001",
    userId: "eeeeeeee-e0a1-0001-0002-000000000011",
    actor:  "eeeeeeee-e0a1-0005-0002-000000000001",
  },

  // Customers (userId + actorId)
  karen:  { userId: "eeeeeeee-e0a1-0003-0001-000000000001", actor: "eeeeeeee-e0a1-0004-0001-000000000001" },
  john:   { userId: "eeeeeeee-e0a1-0003-0002-000000000001", actor: "eeeeeeee-e0a1-0004-0002-000000000001" },
  lisa:   { userId: "eeeeeeee-e0a1-0003-0003-000000000001", actor: "eeeeeeee-e0a1-0004-0003-000000000001" },
  david:  { userId: "eeeeeeee-e0a1-0003-0004-000000000001", actor: "eeeeeeee-e0a1-0004-0004-000000000001" },
  amy:    { userId: "eeeeeeee-e0a1-0003-0005-000000000001", actor: "eeeeeeee-e0a1-0004-0005-000000000001" },

  // General-Village homeowner (NOT a customer of any provider; unlinked actor).
  // Has no linked_user; only a comms.actor row so the resolver treats them as a
  // marketplace homeowner who needs Village to find a pro.
  greg:   { actor: "eeeeeeee-e0a1-0004-0006-000000000001" },

  // Crew
  jake: { actor: "eeeeeeee-e0a1-0002-0001-000000000001" },

  // AI
  ai: { actor: "eeeeeeee-e0a1-0006-0001-000000000001" },

  // Parent
  maria: { actor: "eeeeeeee-e0a1-0007-0001-000000000001" },

  // Conversations
  conv: {
    karenAtl:      "eeeeeeee-e0a1-c000-0001-000000000001",
    johnAtl:       "eeeeeeee-e0a1-c000-0002-000000000001",
    amyAtl:        "eeeeeeee-e0a1-c000-0003-000000000001",
    amyBright:     "eeeeeeee-e0a1-c000-0004-000000000001",
    mikeProvider:  "eeeeeeee-e0a1-c000-0005-000000000001",
    sarahProvider: "eeeeeeee-e0a1-c000-0006-000000000001",
    lisaUnlinked:  "eeeeeeee-e0a1-c000-0007-000000000001",
    mariaParent:   "eeeeeeee-e0a1-c000-0008-000000000001",
    customerGroup: "eeeeeeee-e0a1-c000-0009-000000000001",
    teamGroup:     "eeeeeeee-e0a1-c000-0010-000000000001",
    karenColdInbound: "eeeeeeee-e0a1-c000-0011-000000000001",
    karenPhoto: "eeeeeeee-e0a1-c000-0012-000000000001",
    karenVague: "eeeeeeee-e0a1-c000-0013-000000000001",
    karenPhotoFence:  "eeeeeeee-e0a1-c000-0020-000000000001",
    karenPhotoWindow: "eeeeeeee-e0a1-c000-0021-000000000001",
    karenPhotoToilet: "eeeeeeee-e0a1-c000-0022-000000000001",
    karenPhotoShower: "eeeeeeee-e0a1-c000-0023-000000000001",
    karenPhotoYard:   "eeeeeeee-e0a1-c000-0024-000000000001",
    gregGeneralFence:    "eeeeeeee-e0a1-c000-0030-000000000001",
    gregGeneralDescribe: "eeeeeeee-e0a1-c000-0031-000000000001",
    gregGeneralYard:     "eeeeeeee-e0a1-c000-0032-000000000001",
    mikeReceiptBasic:    "eeeeeeee-e0a1-c000-0040-000000000001",
    mikeReceiptNoCtx:    "eeeeeeee-e0a1-c000-0041-000000000001",
    mikeReceiptCustomer: "eeeeeeee-e0a1-c000-0042-000000000001",
    jakeCrewDm:          "eeeeeeee-e0a1-c000-0050-000000000001",
  },

  // Bookings (deterministic ids for eval assertions)
  bookings: {
    karenAccepted: "eeeeeeee-e0a1-b000-0001-000000000001",
    davidAccepted: "eeeeeeee-e0a1-b000-0002-000000000001",
  },
} as const;

// ─── Date helpers ───────────────────────────────────────────────────────────

const NOW = new Date();

function daysAgo(n: number): Date {
  return new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
}

function nextWeekday(targetDay: number, hour: number, minute = 0): Date {
  const d = new Date(NOW);
  const diff = (targetDay - d.getDay() + 7) % 7 || 7;
  d.setDate(d.getDate() + diff);
  d.setHours(hour, minute, 0, 0);
  return d;
}

function thisWeekday(targetDay: number, hour: number, minute = 0): Date {
  const d = new Date(NOW);
  const currentDay = d.getDay();
  const diff = targetDay - currentDay;
  d.setDate(d.getDate() + diff);
  d.setHours(hour, minute, 0, 0);
  return d;
}

function hoursAgo(h: number): Date {
  return new Date(NOW.getTime() - h * 60 * 60 * 1000);
}

// ─── Counters ───────────────────────────────────────────────────────────────

const counts = {
  users: 0,
  providerProfiles: 0,
  customerProfiles: 0,
  categories: 0,
  offerings: 0,
  availability: 0,
  bookings: 0,
  quotes: 0,
  invoices: 0,
  actors: 0,
  crewMembers: 0,
  channelEndpoints: 0,
  conversations: 0,
  participants: 0,
  messages: 0,
  attachments: 0,
  memoryEntries: 0,
  directives: 0,
  preferences: 0,
  parentLinks: 0,
};

// ─── Helpers ────────────────────────────────────────────────────────────────

async function hasColumn(schema: string, table: string, column: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ exists: boolean }>>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = ${table} AND column_name = ${column}
    ) AS exists
  `);
  return rows[0]?.exists ?? false;
}

async function ensureActor(
  id: string,
  data: {
    kind: string;
    tenantId?: string;
    phoneE164?: string | null;
    email?: string | null;
    firstName?: string;
    lastName?: string;
    linkedUserId?: string;
  },
): Promise<void> {
  const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM comms.actors WHERE id = ${id}::uuid LIMIT 1
  `);
  if (existing.length === 0) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO comms.actors (id, kind, tenant_id, phone_e164, email, first_name, last_name, linked_user_id, updated_at)
      VALUES (
        ${id}::uuid,
        ${data.kind}::comms."ActorKind",
        ${data.tenantId ?? null}::uuid,
        ${data.phoneE164 ?? null},
        ${data.email ?? null},
        ${data.firstName ?? null},
        ${data.lastName ?? null},
        ${data.linkedUserId ?? null}::uuid,
        now()
      )
    `);
    counts.actors++;
  }
}

async function ensureConversation(
  id: string,
  data: {
    tenantId: string;
    mode: string;
    channels: string[];
    primaryChannel: string;
    linkedProviderProfileId?: string | null;
    blooioSid?: string | null;
    scopedToProviderProfileId?: string | null;
  },
): Promise<void> {
  const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM comms.conversations WHERE id = ${id}::uuid LIMIT 1
  `);
  if (existing.length === 0) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO comms.conversations (id, tenant_id, mode, channels, primary_channel, linked_provider_profile_id, blooio_sid, scoped_to_provider_profile_id, updated_at)
      VALUES (
        ${id}::uuid,
        ${data.tenantId}::uuid,
        ${data.mode}::comms."ConversationMode",
        ${data.channels.map(c => `${c}`)}::comms."ConversationChannel"[],
        ${data.primaryChannel}::comms."ConversationChannel",
        ${data.linkedProviderProfileId ?? null}::uuid,
        ${data.blooioSid ?? null},
        ${data.scopedToProviderProfileId ?? null}::uuid,
        now()
      )
    `);
    counts.conversations++;
  }
}

async function ensureParticipant(
  conversationId: string,
  actorId: string,
  role: "provider" | "homeowner" | "crew" | "parent" | "ai",
  extras?: { phoneE164?: string; email?: string },
): Promise<void> {
  const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM comms.conversation_participants
    WHERE conversation_id = ${conversationId}::uuid AND actor_id = ${actorId}::uuid AND removed_at IS NULL
    LIMIT 1
  `);
  if (existing.length === 0) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO comms.conversation_participants (id, conversation_id, actor_id, role, phone_e164, email)
      VALUES (
        gen_random_uuid(),
        ${conversationId}::uuid,
        ${actorId}::uuid,
        ${role}::comms."ParticipantRole",
        ${extras?.phoneE164 ?? null},
        ${extras?.email ?? null}
      )
    `);
    counts.participants++;
  }
}

async function ensureMessage(
  id: string,
  data: {
    conversationId: string;
    direction: "inbound" | "outbound";
    authorActorId: string;
    body: string;
    createdAt: Date;
  },
): Promise<void> {
  const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM comms.messages WHERE id = ${id}::uuid LIMIT 1
  `);
  if (existing.length === 0) {
    const status = data.direction === "inbound" ? "received" : "delivered";
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO comms.messages (id, conversation_id, channel, direction, author_actor_id, status, body, created_at)
      VALUES (
        ${id}::uuid,
        ${data.conversationId}::uuid,
        'sms'::comms."ConversationChannel",
        ${data.direction}::comms."MessageDirection",
        ${data.authorActorId}::uuid,
        ${status}::comms."MessageStatus",
        ${data.body},
        ${data.createdAt}
      )
    `);
    counts.messages++;
  }
}

async function ensureAttachment(
  id: string,
  data: {
    messageId: string;
    storageUrl: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
  },
): Promise<void> {
  const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM comms.message_attachments WHERE id = ${id}::uuid LIMIT 1
  `);
  if (existing.length === 0) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO comms.message_attachments (id, message_id, storage_url, filename, mime_type, size_bytes, exif_stripped)
      VALUES (
        ${id}::uuid,
        ${data.messageId}::uuid,
        ${data.storageUrl},
        ${data.filename},
        ${data.mimeType},
        ${data.sizeBytes},
        false
      )
    `);
    counts.attachments++;
  }
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main() {
  console.log("Eval seed\n");

  const hasDob = await hasColumn("public", "users", "date_of_birth");
  if (hasDob) {
    console.log("  Note: users.date_of_birth exists (pre-migration 2 state).\n");
  }

  // ── 1. Provider users + profiles ────────────────────────────────────────

  const providers = [
    {
      userId: IDS.atlShine.userId,
      tenantId: IDS.atlShine.tenant,
      firstName: "Mike",
      lastName: "Johnson",
      phone: "+14045550161",
      email: "mike@atlshine.example.com",
      businessName: "ATL Shine Exterior Cleaning",
      slug: "atl-shine-exterior-cleaning",
    },
    {
      userId: IDS.brightView.userId,
      tenantId: IDS.brightView.tenant,
      firstName: "Sarah",
      lastName: "Chen",
      phone: "+17705550201",
      email: "sarah@brightview.example.com",
      businessName: "Bright View Landscaping",
      slug: "bright-view-landscaping",
    },
  ];

  for (const p of providers) {
    if (hasDob) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO public.users (id, email, phone, first_name, last_name, date_of_birth, is_active, updated_at)
        VALUES (${p.userId}::uuid, ${p.email}, ${p.phone}, ${p.firstName}, ${p.lastName}, '1990-01-01'::date, true, now())
        ON CONFLICT (id) DO NOTHING
      `);
    } else {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO public.users (id, email, phone, first_name, last_name, is_active, updated_at)
        VALUES (${p.userId}::uuid, ${p.email}, ${p.phone}, ${p.firstName}, ${p.lastName}, true, now())
        ON CONFLICT (id) DO NOTHING
      `);
    }
    counts.users++;

    const hasSlug = await hasColumn("public", "provider_profiles", "slug");
    if (hasSlug) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO public.provider_profiles (id, user_id, business_name, slug, is_available, service_area_zips, updated_at)
        VALUES (${p.tenantId}::uuid, ${p.userId}::uuid, ${p.businessName}, ${p.slug}, true, ARRAY['30301','30309','30075'], now())
        ON CONFLICT (id) DO NOTHING
      `);
    } else {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO public.provider_profiles (id, user_id, business_name, is_available, service_area_zips, updated_at)
        VALUES (${p.tenantId}::uuid, ${p.userId}::uuid, ${p.businessName}, true, ARRAY['30301','30309','30075'], now())
        ON CONFLICT (id) DO NOTHING
      `);
    }
    // Eval providers are beta accounts, like production signups, so plan-gated
    // tools (send_review_request is Lite and Pro) stay in the registry.
    if (await hasColumn("public", "provider_profiles", "plan_source")) {
      await prisma.$executeRaw(Prisma.sql`
        UPDATE public.provider_profiles
        SET plan_source = 'beta'
        WHERE id = ${p.tenantId}::uuid AND plan_source IS NULL
      `);
    }
    counts.providerProfiles++;
  }

  console.log("  + Provider profiles created");

  // ── 2. Customers ──────────────────────────────────────────────────────

  const customers = [
    { userId: IDS.karen.userId, firstName: "Karen", lastName: "Williams", phone: "+14045550199", email: "karen@example.com" },
    { userId: IDS.john.userId, firstName: "John", lastName: "Martinez", phone: "+14045550198", email: "john.m@example.com" },
    { userId: IDS.lisa.userId, firstName: "Lisa", lastName: "Park", phone: "+17705550197", email: "lisa.p@example.com" },
    { userId: IDS.david.userId, firstName: "David", lastName: "Brown", phone: "+14045550196", email: "david.b@example.com" },
    { userId: IDS.amy.userId, firstName: "Amy", lastName: "Chen", phone: "+17705550195", email: "amy@example.com" },
  ];

  for (const c of customers) {
    if (hasDob) {
      if (c.email) {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO public.users (id, email, phone, first_name, last_name, date_of_birth, is_active, updated_at)
          VALUES (${c.userId}::uuid, ${c.email}, ${c.phone}, ${c.firstName}, ${c.lastName}, '1990-01-01'::date, true, now())
          ON CONFLICT (id) DO NOTHING
        `);
      } else {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO public.users (id, phone, first_name, last_name, date_of_birth, is_active, updated_at)
          VALUES (${c.userId}::uuid, ${c.phone}, ${c.firstName}, ${c.lastName}, '1990-01-01'::date, true, now())
          ON CONFLICT (id) DO NOTHING
        `);
      }
    } else {
      if (c.email) {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO public.users (id, email, phone, first_name, last_name, is_active, updated_at)
          VALUES (${c.userId}::uuid, ${c.email}, ${c.phone}, ${c.firstName}, ${c.lastName}, true, now())
          ON CONFLICT (id) DO NOTHING
        `);
      } else {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO public.users (id, phone, first_name, last_name, is_active, updated_at)
          VALUES (${c.userId}::uuid, ${c.phone}, ${c.firstName}, ${c.lastName}, true, now())
          ON CONFLICT (id) DO NOTHING
        `);
      }
    }
    counts.users++;

    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.customer_profiles (id, user_id, address_line_1, city, state, zip, updated_at)
      VALUES (gen_random_uuid(), ${c.userId}::uuid, '100 Peachtree St', 'Atlanta', 'GA', '30301', now())
      ON CONFLICT (user_id) DO NOTHING
    `);
    counts.customerProfiles++;
  }

  // Retrieve customer_profile IDs for booking references.
  const cpRows = await prisma.$queryRaw<Array<{ id: string; user_id: string }>>(Prisma.sql`
    SELECT id, user_id FROM public.customer_profiles
    WHERE user_id IN (
      ${Prisma.join(customers.map((c) => Prisma.sql`${c.userId}::uuid`))}
    )
  `);
  const cpByUserId: Record<string, string> = {};
  for (const row of cpRows) cpByUserId[row.user_id] = row.id;

  console.log("  + Customer profiles created");

  // CRM rows so invoice/receipt hydrate matches the same people lookup_customer finds.
  const crmCustomers = [
    {
      id: "eeeeeeee-e0a1-c0a1-0001-000000000001",
      name: "Karen Williams",
      phone: "+14045550199",
      email: "karen@example.com",
      line1: "142 Maple Ave",
    },
    {
      id: "eeeeeeee-e0a1-c0a1-0002-000000000001",
      name: "John Martinez",
      phone: "+14045550198",
      email: "john.m@example.com",
      line1: "87 Peachtree Pl",
    },
    {
      id: "eeeeeeee-e0a1-c0a1-0003-000000000001",
      name: "David Brown",
      phone: "+14045550196",
      email: "david.b@example.com",
      line1: "55 Magnolia Dr",
    },
  ];
  for (const crm of crmCustomers) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.customers
        (id, provider_profile_id, name, email, phone, address_line1, city, state, zip, source, updated_at)
      VALUES (
        ${crm.id}::uuid,
        ${IDS.atlShine.tenant}::uuid,
        ${crm.name},
        ${crm.email},
        ${crm.phone},
        ${crm.line1},
        'Atlanta',
        'GA',
        '30301',
        ${"manual"}::public."RecordSource",
        now()
      )
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        address_line1 = EXCLUDED.address_line1,
        updated_at = now()
    `);
  }
  console.log("  + CRM customers created");

  // ── 3. Service categories + offerings ─────────────────────────────────

  const categories = [
    { slug: "pressure_washing", name: "Pressure Washing", emoji: "💦" },
    { slug: "landscaping", name: "Landscaping", emoji: "🌿" },
  ];

  const catIds: Record<string, string> = {};
  for (const cat of categories) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.service_categories (id, name, slug, emoji, is_active, sort_order)
      VALUES (gen_random_uuid(), ${cat.name}, ${cat.slug}, ${cat.emoji}, true, 0)
      ON CONFLICT (slug) DO NOTHING
    `);
    const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.service_categories WHERE slug = ${cat.slug} LIMIT 1
    `);
    if (rows[0]) catIds[cat.slug] = rows[0].id;
    counts.categories++;
  }

  // One offering per (provider, category) due to unique constraint
  const atlOfferings = [
    { desc: "House Washing", rate: 29900, catSlug: "pressure_washing" },
  ];

  const offeringIds: Record<string, string> = {};

  for (const off of atlOfferings) {
    const catId = catIds[off.catSlug];
    if (!catId) continue;
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.service_offerings
        (id, provider_profile_id, service_category_id, rate_cents, rate_type, description, is_active, updated_at)
      VALUES (gen_random_uuid(), ${IDS.atlShine.tenant}::uuid, ${catId}::uuid, ${off.rate}, 'flat'::"RateType", ${off.desc}, true, now())
      ON CONFLICT (provider_profile_id, service_category_id) DO NOTHING
    `);
    const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.service_offerings
      WHERE provider_profile_id = ${IDS.atlShine.tenant}::uuid
        AND service_category_id = ${catId}::uuid
      LIMIT 1
    `);
    if (rows[0]) offeringIds[`atl:${off.desc}`] = rows[0].id;
    counts.offerings++;
  }

  const bvOfferings = [
    { desc: "Lawn Care", rate: 11500, catSlug: "landscaping" },
  ];

  for (const off of bvOfferings) {
    const catId = catIds[off.catSlug];
    if (!catId) continue;
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.service_offerings
        (id, provider_profile_id, service_category_id, rate_cents, rate_type, description, is_active, updated_at)
      VALUES (gen_random_uuid(), ${IDS.brightView.tenant}::uuid, ${catId}::uuid, ${off.rate}, 'flat'::"RateType", ${off.desc}, true, now())
      ON CONFLICT (provider_profile_id, service_category_id) DO NOTHING
    `);
    const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.service_offerings
      WHERE provider_profile_id = ${IDS.brightView.tenant}::uuid
        AND service_category_id = ${catId}::uuid
      LIMIT 1
    `);
    if (rows[0]) offeringIds[`bv:${off.desc}`] = rows[0].id;
    counts.offerings++;
  }

  console.log("  + Service categories & offerings created");

  // ── 4. Availability ───────────────────────────────────────────────────

  function timeVal(hhmm: string): Date {
    const [h, m] = hhmm.split(":").map(Number);
    return new Date(Date.UTC(1970, 0, 1, h!, m!, 0));
  }

  // ATL Shine: Mon-Fri 8am-5pm, Sat 9am-2pm (dayOfWeek: 1=Mon … 6=Sat)
  const atlAvail = [
    { day: 1, start: "08:00", end: "17:00" },
    { day: 2, start: "08:00", end: "17:00" },
    { day: 3, start: "08:00", end: "17:00" },
    { day: 4, start: "08:00", end: "17:00" },
    { day: 5, start: "08:00", end: "17:00" },
    { day: 6, start: "09:00", end: "14:00" },
  ];

  for (const w of atlAvail) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO public.availability
        (id, provider_profile_id, day_of_week, start_time, end_time, is_active, buffer_minutes, updated_at)
      VALUES (gen_random_uuid(), ${IDS.atlShine.tenant}::uuid, ${w.day}, ${timeVal(w.start)}::time, ${timeVal(w.end)}::time, true, 15, now())
      ON CONFLICT (provider_profile_id, day_of_week, start_time) DO NOTHING
    `);
    counts.availability++;
  }

  console.log("  + Availability windows created");

  // ── 5. Actors ─────────────────────────────────────────────────────────

  // Provider actors
  await ensureActor(IDS.atlShine.actor, {
    kind: "provider",
    tenantId: IDS.atlShine.tenant,
    phoneE164: "+14045550161",
    email: "mike@atlshine.example.com",
    firstName: "Mike",
    lastName: "Johnson",
    linkedUserId: IDS.atlShine.userId,
  });

  await ensureActor(IDS.brightView.actor, {
    kind: "provider",
    tenantId: IDS.brightView.tenant,
    phoneE164: "+17705550201",
    email: "sarah@brightview.example.com",
    firstName: "Sarah",
    lastName: "Chen",
    linkedUserId: IDS.brightView.userId,
  });

  // Crew actor (Jake)
  await ensureActor(IDS.jake.actor, {
    kind: "crew",
    tenantId: IDS.atlShine.tenant,
    phoneE164: "+14045550162",
    firstName: "Jake",
    lastName: "Johnson",
  });

  // Customer actors
  const customerActorDefs = [
    { id: IDS.karen.actor, phone: "+14045550199", email: "karen@example.com", first: "Karen", last: "Williams", userId: IDS.karen.userId },
    { id: IDS.john.actor, phone: "+14045550198", email: "john.m@example.com", first: "John", last: "Martinez", userId: IDS.john.userId },
    { id: IDS.lisa.actor, phone: "+17705550197", email: "lisa.p@example.com", first: "Lisa", last: "Park", userId: IDS.lisa.userId },
    { id: IDS.david.actor, phone: "+14045550196", email: undefined, first: "David", last: "Brown", userId: IDS.david.userId },
    { id: IDS.amy.actor, phone: "+17705550195", email: "amy@example.com", first: "Amy", last: "Chen", userId: IDS.amy.userId },
  ];

  for (const c of customerActorDefs) {
    await ensureActor(c.id, {
      kind: "homeowner",
      phoneE164: c.phone,
      email: c.email ?? null,
      firstName: c.first,
      lastName: c.last,
      linkedUserId: c.userId,
    });
  }

  // General-Village homeowner (Greg): a marketplace lead with no provider
  // relationship and no public.users row. Used for unlinked inbound scenarios.
  await ensureActor(IDS.greg.actor, {
    kind: "homeowner",
    phoneE164: "+14045550150",
    email: "greg.h@example.com",
    firstName: "Greg",
    lastName: "Hill",
  });

  // AI actor
  await ensureActor(IDS.ai.actor, {
    kind: "ai",
    firstName: "Village",
    lastName: "AI",
  });

  // Parent actor (Maria)
  await ensureActor(IDS.maria.actor, {
    kind: "parent",
    phoneE164: "+14045550170",
    firstName: "Maria",
    lastName: "Johnson",
  });

  console.log("  + Actors created");

  // ── 6. Crew members ───────────────────────────────────────────────────

  const existingCrew = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM comms.crew_members WHERE actor_id = ${IDS.jake.actor}::uuid AND tenant_id = ${IDS.atlShine.tenant}::uuid LIMIT 1
  `);
  if (existingCrew.length === 0) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO comms.crew_members (id, actor_id, tenant_id, role, scopes, updated_at)
      VALUES (gen_random_uuid(), ${IDS.jake.actor}::uuid, ${IDS.atlShine.tenant}::uuid, 'lead_crew', '{}', now())
    `);
    counts.crewMembers++;
  }

  // ── 7. Provider parent link ───────────────────────────────────────────

  const existingLink = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM comms.provider_parent_links
    WHERE parent_actor_id = ${IDS.maria.actor}::uuid AND provider_profile_id = ${IDS.atlShine.tenant}::uuid
    LIMIT 1
  `);
  if (existingLink.length === 0) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO comms.provider_parent_links (id, provider_profile_id, parent_actor_id, relationship, is_primary, consent_granted_at, updated_at)
      VALUES (gen_random_uuid(), ${IDS.atlShine.tenant}::uuid, ${IDS.maria.actor}::uuid, 'mom', true, ${daysAgo(180)}, now())
    `);
    counts.parentLinks++;
  }

  console.log("  + Crew member & parent link created");

  // ── 8. Channel endpoints ──────────────────────────────────────────────

  const endpoints = [
    { tenantId: IDS.atlShine.tenant, channel: "sms" as const, address: process.env.BLOOIO_DEFAULT_NUMBER || "+14045550100", purpose: "primary" as const },
    { tenantId: IDS.atlShine.tenant, channel: "email" as const, address: "atlshine@mail.village.example.com", purpose: "primary" as const },
    { tenantId: IDS.brightView.tenant, channel: "sms" as const, address: "+17705550200", purpose: "primary" as const },
    { tenantId: IDS.brightView.tenant, channel: "email" as const, address: "brightview@mail.village.example.com", purpose: "primary" as const },
  ];

  for (const ep of endpoints) {
    const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM comms.channel_endpoints
      WHERE channel = ${ep.channel}::comms."ConversationChannel" AND address = ${ep.address}
      LIMIT 1
    `);
    if (existing.length === 0) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO comms.channel_endpoints (id, tenant_id, channel, address, purpose, active, updated_at)
        VALUES (gen_random_uuid(), ${ep.tenantId}::uuid, ${ep.channel}::comms."ConversationChannel", ${ep.address}, ${ep.purpose}::comms."ChannelEndpointPurpose", true, now())
      `);
      counts.channelEndpoints++;
    }
  }

  console.log("  + Channel endpoints created");

  // ── 9. Provider preferences ───────────────────────────────────────────

  const prefsDefs = [
    { tenantId: IDS.atlShine.tenant, tier: "starter" as const, proactiveEnabled: true },
    { tenantId: IDS.brightView.tenant, tier: "free" as const, proactiveEnabled: false },
  ];

  for (const pref of prefsDefs) {
    const existing = await prisma.$queryRaw<Array<{ tenant_id: string }>>(Prisma.sql`
      SELECT tenant_id FROM comms.provider_preferences WHERE tenant_id = ${pref.tenantId}::uuid LIMIT 1
    `);
    if (existing.length === 0) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO comms.provider_preferences (id, tenant_id, tier, proactive_enabled, updated_at)
        VALUES (gen_random_uuid(), ${pref.tenantId}::uuid, ${pref.tier}::comms."ProviderTier", ${pref.proactiveEnabled}, now())
      `);
      counts.preferences++;
    }
  }

  // Full-loop eval needs reviews opted in so send_review_request stays composed.
  await prisma.$executeRaw(Prisma.sql`
    UPDATE comms.provider_preferences
    SET channel_policy = jsonb_set(
      jsonb_set(
        COALESCE(channel_policy, '{}'::jsonb),
        '{reviews}',
        COALESCE(channel_policy->'reviews', '{}'::jsonb) || '{"enabled": true, "destination": "village"}'::jsonb
      ),
      '{customerCommunication,reviewRequests}',
      'true'::jsonb,
      true
    ),
    updated_at = now()
    WHERE tenant_id = ${IDS.atlShine.tenant}::uuid
  `);

  console.log("  + Provider preferences created");

  // ── 10. Bookings ──────────────────────────────────────────────────────

  // Thursday this week at 2pm, Friday this week at 10am
  const thursdayAt2pm = thisWeekday(4, 14, 0);
  const fridayAt10am = thisWeekday(5, 10, 0);
  const nextMonday10am = nextWeekday(1, 10, 0);

  const bookingDefs = [
    {
      id: null as string | null,
      tenantId: IDS.atlShine.tenant,
      cpId: cpByUserId[IDS.karen.userId],
      offeringId: offeringIds["atl:House Washing"],
      status: "completed",
      scheduledAt: daysAgo(42),
      quotedCents: 25000,
      addr: { line1: "142 Maple Ave", city: "Atlanta", state: "GA", zip: "30301" },
    },
    {
      id: IDS.bookings.karenAccepted,
      tenantId: IDS.atlShine.tenant,
      cpId: cpByUserId[IDS.karen.userId],
      offeringId: offeringIds["atl:House Washing"],
      status: "accepted",
      scheduledAt: thursdayAt2pm,
      quotedCents: 15000,
      addr: { line1: "142 Maple Ave", city: "Atlanta", state: "GA", zip: "30301" },
    },
    {
      id: null as string | null,
      tenantId: IDS.atlShine.tenant,
      cpId: cpByUserId[IDS.karen.userId],
      offeringId: offeringIds["atl:House Washing"],
      status: "completed",
      scheduledAt: daysAgo(87),
      quotedCents: 15000,
      addr: { line1: "142 Maple Ave", city: "Atlanta", state: "GA", zip: "30301" },
    },
    {
      id: null as string | null,
      tenantId: IDS.atlShine.tenant,
      cpId: cpByUserId[IDS.john.userId],
      offeringId: offeringIds["atl:House Washing"],
      status: "completed",
      scheduledAt: daysAgo(26),
      quotedCents: 20000,
      addr: { line1: "87 Peachtree Pl", city: "Atlanta", state: "GA", zip: "30309" },
    },
    {
      id: null as string | null,
      tenantId: IDS.atlShine.tenant,
      cpId: cpByUserId[IDS.john.userId],
      offeringId: offeringIds["atl:House Washing"],
      status: "requested",
      scheduledAt: nextWeekday(3, 10),
      quotedCents: 40000,
      addr: { line1: "87 Peachtree Pl", city: "Atlanta", state: "GA", zip: "30309" },
    },
    {
      id: IDS.bookings.davidAccepted,
      tenantId: IDS.atlShine.tenant,
      cpId: cpByUserId[IDS.david.userId],
      offeringId: offeringIds["atl:House Washing"],
      status: "accepted",
      scheduledAt: fridayAt10am,
      quotedCents: 29900,
      addr: { line1: "55 Magnolia Dr", city: "Atlanta", state: "GA", zip: "30301" },
    },
    {
      id: null as string | null,
      tenantId: IDS.brightView.tenant,
      cpId: cpByUserId[IDS.amy.userId],
      offeringId: offeringIds["bv:Lawn Care"],
      status: "accepted",
      scheduledAt: nextMonday10am,
      quotedCents: 11500,
      addr: { line1: "123 Elm St", city: "Roswell", state: "GA", zip: "30075" },
    },
    {
      id: null as string | null,
      tenantId: IDS.atlShine.tenant,
      cpId: cpByUserId[IDS.amy.userId],
      offeringId: offeringIds["atl:House Washing"],
      status: "completed",
      scheduledAt: daysAgo(37),
      quotedCents: 20000,
      addr: { line1: "123 Elm St", city: "Roswell", state: "GA", zip: "30075" },
    },
  ];

  for (const b of bookingDefs) {
    if (!b.cpId || !b.offeringId) continue;
    if (b.id) {
      const byId = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM public.bookings WHERE id = ${b.id}::uuid LIMIT 1
      `);
      if (byId.length > 0) continue;
    }
    const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.bookings
      WHERE provider_profile_id = ${b.tenantId}::uuid
        AND customer_profile_id = ${b.cpId}::uuid
        AND service_offering_id = ${b.offeringId}::uuid
        AND scheduled_at = ${b.scheduledAt}
      LIMIT 1
    `);
    if (existing.length === 0) {
      if (b.id) {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO public.bookings
            (id, provider_profile_id, customer_profile_id, service_offering_id, status,
             scheduled_at, address_line_1, city, state, zip,
             latitude, longitude, quoted_amount_cents, updated_at)
          VALUES (
            ${b.id}::uuid,
            ${b.tenantId}::uuid, ${b.cpId}::uuid, ${b.offeringId}::uuid,
            ${b.status}::"BookingStatus",
            ${b.scheduledAt},
            ${b.addr.line1}, ${b.addr.city}, ${b.addr.state}, ${b.addr.zip},
            33.7490::numeric, -84.3880::numeric, ${b.quotedCents}, now()
          )
        `);
      } else {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO public.bookings
            (id, provider_profile_id, customer_profile_id, service_offering_id, status,
             scheduled_at, address_line_1, city, state, zip,
             latitude, longitude, quoted_amount_cents, updated_at)
          VALUES (
            gen_random_uuid(),
            ${b.tenantId}::uuid, ${b.cpId}::uuid, ${b.offeringId}::uuid,
            ${b.status}::"BookingStatus",
            ${b.scheduledAt},
            ${b.addr.line1}, ${b.addr.city}, ${b.addr.state}, ${b.addr.zip},
            33.7490::numeric, -84.3880::numeric, ${b.quotedCents}, now()
          )
        `);
      }
      counts.bookings++;
    }
  }

  console.log("  + Bookings created");

  // ── 11. Quotes & Invoices ─────────────────────────────────────────────

  // Karen: paid invoice ($250 house wash)
  const karenCpId = cpByUserId[IDS.karen.userId];
  if (karenCpId) {
    const invToken = "eval-inv-karen-001";
    const existingInv = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.invoices WHERE token = ${invToken} LIMIT 1
    `);
    if (existingInv.length === 0) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO public.invoices
          (id, provider_profile_id, customer_profile_id, customer_name, invoice_number,
           status, subtotal_cents, total_cents, token, sent_at, paid_at, updated_at)
        VALUES (
          gen_random_uuid(),
          ${IDS.atlShine.tenant}::uuid, ${karenCpId}::uuid, 'Karen Williams',
          'EVAL-INV-001', 'paid'::"InvoiceStatus",
          25000, 25000, ${invToken},
          ${daysAgo(40)}, ${daysAgo(39)}, now()
        )
      `);
      const invRows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM public.invoices WHERE token = ${invToken} LIMIT 1
      `);
      if (invRows[0]) {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO public.invoice_line_items
            (id, invoice_id, type, name, unit_price_cents, quantity, line_total_cents, sort_order)
          VALUES (gen_random_uuid(), ${invRows[0].id}::uuid, 'service'::"LineItemType", 'House Washing', 25000, 1, 25000, 0)
        `);
      }
      counts.invoices++;
    }

    // Karen: pending quote ($150 gutter cleaning)
    const quoteToken = "eval-qt-karen-001";
    const existingQt = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.quotes WHERE token = ${quoteToken} LIMIT 1
    `);
    if (existingQt.length === 0) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO public.quotes
          (id, provider_profile_id, customer_profile_id, customer_name,
           status, subtotal_cents, total_cents, token, sent_at, updated_at)
        VALUES (
          gen_random_uuid(),
          ${IDS.atlShine.tenant}::uuid, ${karenCpId}::uuid, 'Karen Williams',
          'sent'::"QuoteStatus",
          15000, 15000, ${quoteToken},
          ${daysAgo(2)}, now()
        )
      `);
      const qtRows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM public.quotes WHERE token = ${quoteToken} LIMIT 1
      `);
      if (qtRows[0]) {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO public.quote_line_items
            (id, quote_id, type, name, unit_price_cents, quantity, line_total_cents, sort_order)
          VALUES (gen_random_uuid(), ${qtRows[0].id}::uuid, 'service'::"LineItemType", 'Gutter Cleaning', 15000, 1, 15000, 0)
        `);
      }
      counts.quotes++;
    }
  }

  // John: pending quote ($400 roof cleaning, ~7 days ago)
  const johnCpId = cpByUserId[IDS.john.userId];
  if (johnCpId) {
    const quoteToken = "eval-qt-john-001";
    const existingQt = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM public.quotes WHERE token = ${quoteToken} LIMIT 1
    `);
    if (existingQt.length === 0) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO public.quotes
          (id, provider_profile_id, customer_profile_id, customer_name,
           status, subtotal_cents, total_cents, token, sent_at, updated_at)
        VALUES (
          gen_random_uuid(),
          ${IDS.atlShine.tenant}::uuid, ${johnCpId}::uuid, 'John Martinez',
          'sent'::"QuoteStatus",
          40000, 40000, ${quoteToken},
          ${daysAgo(7)}, now()
        )
      `);
      const qtRows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM public.quotes WHERE token = ${quoteToken} LIMIT 1
      `);
      if (qtRows[0]) {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO public.quote_line_items
            (id, quote_id, type, name, unit_price_cents, quantity, line_total_cents, sort_order)
          VALUES (gen_random_uuid(), ${qtRows[0].id}::uuid, 'service'::"LineItemType", 'Roof Cleaning', 40000, 1, 40000, 0)
        `);
      }
      counts.quotes++;
    }
  }

  console.log("  + Quotes & invoices created");

  // ── 12. Conversations ─────────────────────────────────────────────────

  await ensureConversation(IDS.conv.karenAtl, {
    tenantId: IDS.atlShine.tenant,
    mode: "homeowner_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-karen-atlshine-dm",
    linkedProviderProfileId: IDS.atlShine.tenant,
    lastInboundAt: hoursAgo(4),
    lastOutboundAt: hoursAgo(3),
  });

  await ensureConversation(IDS.conv.johnAtl, {
    tenantId: IDS.atlShine.tenant,
    mode: "homeowner_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-john-atlshine-dm",
    linkedProviderProfileId: IDS.atlShine.tenant,
    lastInboundAt: daysAgo(7),
    lastOutboundAt: daysAgo(7),
  });

  await ensureConversation(IDS.conv.amyAtl, {
    tenantId: IDS.atlShine.tenant,
    mode: "homeowner_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-amy-atlshine-dm",
    linkedProviderProfileId: IDS.atlShine.tenant,
    lastInboundAt: daysAgo(35),
    lastOutboundAt: daysAgo(35),
  });

  await ensureConversation(IDS.conv.amyBright, {
    tenantId: IDS.brightView.tenant,
    mode: "homeowner_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-amy-brightview-dm",
    linkedProviderProfileId: IDS.brightView.tenant,
    lastInboundAt: daysAgo(3),
    lastOutboundAt: daysAgo(3),
  });

  await ensureConversation(IDS.conv.mikeProvider, {
    tenantId: IDS.atlShine.tenant,
    mode: "provider_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-mike-provider-dm",
  });

  await ensureConversation(IDS.conv.sarahProvider, {
    tenantId: IDS.brightView.tenant,
    mode: "provider_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-sarah-provider-dm",
  });

  await ensureConversation(IDS.conv.lisaUnlinked, {
    tenantId: IDS.atlShine.tenant,
    mode: "homeowner_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-lisa-unlinked-dm",
    linkedProviderProfileId: null,
  });

  await ensureConversation(IDS.conv.mariaParent, {
    tenantId: IDS.atlShine.tenant,
    mode: "parent_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-maria-parent-dm",
    scopedToProviderProfileId: IDS.atlShine.tenant,
  });

  await ensureConversation(IDS.conv.customerGroup, {
    tenantId: IDS.atlShine.tenant,
    mode: "customer_group",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "group:eval-cg-001",
  });

  await ensureConversation(IDS.conv.teamGroup, {
    tenantId: IDS.atlShine.tenant,
    mode: "team_group",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "group:eval-tg-001",
  });

  // Jake 1:1 crew_dm
  await ensureConversation(IDS.conv.jakeCrewDm, {
    tenantId: IDS.atlShine.tenant,
    mode: "crew_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "+14045550162",
    linkedProviderProfileId: IDS.atlShine.tenant,
  });

  // Clean conversations for scenarios requiring zero prior context
  await ensureConversation(IDS.conv.karenColdInbound, {
    tenantId: IDS.atlShine.tenant,
    mode: "homeowner_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-karen-cold-inbound",
    linkedProviderProfileId: IDS.atlShine.tenant,
  });

  await ensureConversation(IDS.conv.karenPhoto, {
    tenantId: IDS.atlShine.tenant,
    mode: "homeowner_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-karen-photo",
    linkedProviderProfileId: IDS.atlShine.tenant,
  });

  await ensureConversation(IDS.conv.karenVague, {
    tenantId: IDS.atlShine.tenant,
    mode: "homeowner_dm",
    channels: ["sms"],
    primaryChannel: "sms",
    blooioSid: "eval-karen-vague",
    linkedProviderProfileId: IDS.atlShine.tenant,
  });

  // Per-photo evaluation conversations (Karen homeowner_dm, clean)
  const photoConvs = [
    { key: "karenPhotoFence" as const,  sid: "eval-karen-photo-fence" },
    { key: "karenPhotoWindow" as const, sid: "eval-karen-photo-window" },
    { key: "karenPhotoToilet" as const, sid: "eval-karen-photo-toilet" },
    { key: "karenPhotoShower" as const, sid: "eval-karen-photo-shower" },
    { key: "karenPhotoYard" as const,   sid: "eval-karen-photo-yard" },
  ];

  for (const pc of photoConvs) {
    await ensureConversation(IDS.conv[pc.key], {
      tenantId: IDS.atlShine.tenant,
      mode: "homeowner_dm",
      channels: ["sms"],
      primaryChannel: "sms",
      blooioSid: pc.sid,
      linkedProviderProfileId: IDS.atlShine.tenant,
    });
  }

  // General Village inbound conversations (Greg, UNLINKED -> marketplace mode).
  // linkedProviderProfileId is null so the homeowner agent runs in find-a-pro mode.
  const gregConvs = [
    { key: "gregGeneralFence" as const,    sid: "eval-greg-general-fence" },
    { key: "gregGeneralDescribe" as const, sid: "eval-greg-general-describe" },
    { key: "gregGeneralYard" as const,     sid: "eval-greg-general-yard" },
  ];
  for (const gc of gregConvs) {
    await ensureConversation(IDS.conv[gc.key], {
      tenantId: IDS.atlShine.tenant,
      mode: "homeowner_dm",
      channels: ["sms"],
      primaryChannel: "sms",
      blooioSid: gc.sid,
      linkedProviderProfileId: null,
    });
  }

  // Dedicated receipt conversations (Mike provider_dm). Isolated so receipt
  // images don't leak into the text-only provider scenarios.
  const receiptConvs = [
    { key: "mikeReceiptBasic" as const,    sid: "eval-mike-receipt-basic" },
    { key: "mikeReceiptNoCtx" as const,    sid: "eval-mike-receipt-noctx" },
    { key: "mikeReceiptCustomer" as const, sid: "eval-mike-receipt-customer" },
  ];
  for (const rc of receiptConvs) {
    await ensureConversation(IDS.conv[rc.key], {
      tenantId: IDS.atlShine.tenant,
      mode: "provider_dm",
      channels: ["sms"],
      primaryChannel: "sms",
      blooioSid: rc.sid,
    });
  }

  console.log("  + Conversations created");

  // ── 13. Conversation participants ─────────────────────────────────────

  // Karen ↔ ATL Shine
  await ensureParticipant(IDS.conv.karenAtl, IDS.karen.actor, "homeowner");
  await ensureParticipant(IDS.conv.karenAtl, IDS.ai.actor, "ai");

  // John ↔ ATL Shine
  await ensureParticipant(IDS.conv.johnAtl, IDS.john.actor, "homeowner");
  await ensureParticipant(IDS.conv.johnAtl, IDS.ai.actor, "ai");

  // Amy ↔ ATL Shine
  await ensureParticipant(IDS.conv.amyAtl, IDS.amy.actor, "homeowner");
  await ensureParticipant(IDS.conv.amyAtl, IDS.ai.actor, "ai");

  // Amy ↔ Bright View
  await ensureParticipant(IDS.conv.amyBright, IDS.amy.actor, "homeowner");
  await ensureParticipant(IDS.conv.amyBright, IDS.ai.actor, "ai");

  // Mike provider DM
  await ensureParticipant(IDS.conv.mikeProvider, IDS.atlShine.actor, "provider");
  await ensureParticipant(IDS.conv.mikeProvider, IDS.ai.actor, "ai");

  // Sarah provider DM
  await ensureParticipant(IDS.conv.sarahProvider, IDS.brightView.actor, "provider");
  await ensureParticipant(IDS.conv.sarahProvider, IDS.ai.actor, "ai");

  // Lisa unlinked
  await ensureParticipant(IDS.conv.lisaUnlinked, IDS.lisa.actor, "homeowner");
  await ensureParticipant(IDS.conv.lisaUnlinked, IDS.ai.actor, "ai");

  // Greg general-Village inbound (unlinked marketplace homeowner)
  for (const gc of ["gregGeneralFence", "gregGeneralDescribe", "gregGeneralYard"] as const) {
    await ensureParticipant(IDS.conv[gc], IDS.greg.actor, "homeowner");
    await ensureParticipant(IDS.conv[gc], IDS.ai.actor, "ai");
  }

  // Mike dedicated receipt conversations
  for (const rc of ["mikeReceiptBasic", "mikeReceiptNoCtx", "mikeReceiptCustomer"] as const) {
    await ensureParticipant(IDS.conv[rc], IDS.atlShine.actor, "provider");
    await ensureParticipant(IDS.conv[rc], IDS.ai.actor, "ai");
  }

  // Maria parent DM
  await ensureParticipant(IDS.conv.mariaParent, IDS.maria.actor, "parent");
  await ensureParticipant(IDS.conv.mariaParent, IDS.ai.actor, "ai");

  // Customer group (ATL Shine + Karen)
  await ensureParticipant(IDS.conv.customerGroup, IDS.atlShine.actor, "provider");
  await ensureParticipant(IDS.conv.customerGroup, IDS.karen.actor, "homeowner");
  await ensureParticipant(IDS.conv.customerGroup, IDS.ai.actor, "ai");

  // Team group (ATL Shine + Jake)
  await ensureParticipant(IDS.conv.teamGroup, IDS.atlShine.actor, "provider");
  await ensureParticipant(IDS.conv.teamGroup, IDS.jake.actor, "crew");
  await ensureParticipant(IDS.conv.teamGroup, IDS.ai.actor, "ai");

  // Jake 1:1 crew_dm
  await ensureParticipant(IDS.conv.jakeCrewDm, IDS.jake.actor, "crew");
  await ensureParticipant(IDS.conv.jakeCrewDm, IDS.ai.actor, "ai");

  // Clean conversations (Karen, no prior messages)
  await ensureParticipant(IDS.conv.karenColdInbound, IDS.karen.actor, "homeowner");
  await ensureParticipant(IDS.conv.karenColdInbound, IDS.ai.actor, "ai");

  await ensureParticipant(IDS.conv.karenPhoto, IDS.karen.actor, "homeowner");
  await ensureParticipant(IDS.conv.karenPhoto, IDS.ai.actor, "ai");

  await ensureParticipant(IDS.conv.karenVague, IDS.karen.actor, "homeowner");
  await ensureParticipant(IDS.conv.karenVague, IDS.ai.actor, "ai");

  for (const pc of photoConvs) {
    await ensureParticipant(IDS.conv[pc.key], IDS.karen.actor, "homeowner");
    await ensureParticipant(IDS.conv[pc.key], IDS.ai.actor, "ai");
  }

  console.log("  + Conversation participants created");

  // ── 13b. Calendar facts (Karen accepted visit for reschedule eval) ─────

  const karenCalendarFacts = {
    calendar_invite_uid: "eval-karen-thursday@mail.village.example.com",
    calendar_invite_sequence: 0,
    calendar_invite_title: "Quote visit - Karen Williams",
    calendar_invite_start_iso: thursdayAt2pm.toISOString(),
    calendar_invite_duration_minutes: 60,
    calendar_invite_attendees: ["karen@example.com"],
    calendar_invite_location: "142 Maple Ave, Atlanta, GA 30301",
    booking_id: IDS.bookings.karenAccepted,
  };

  await prisma.conversationContext.upsert({
    where: { conversationId: IDS.conv.karenAtl },
    create: {
      conversationId: IDS.conv.karenAtl,
      collectedFacts: karenCalendarFacts,
    },
    update: {
      collectedFacts: karenCalendarFacts,
    },
  });

  console.log("  + Karen calendar facts seeded");

  // ── 14. Messages ──────────────────────────────────────────────────────

  // Deterministic message IDs: eeeeeeee-e0a1-a000-CCCC-NNNNNNNNNNNN
  function msgId(convNum: number, seqNum: number): string {
    const c = String(convNum).padStart(4, "0");
    const s = String(seqNum).padStart(12, "0");
    return `eeeeeeee-e0a1-a000-${c}-${s}`;
  }

  // Karen ↔ ATL Shine (6 messages, staggered over ~4 hours)
  const karenMsgBase = hoursAgo(8);
  const karenMsgs = [
    { seq: 1, dir: "inbound" as const, author: IDS.karen.actor, body: "Hi! We need the outside of the house cleaned", min: 0 },
    { seq: 2, dir: "outbound" as const, author: IDS.ai.actor, body: "Hi Karen! I'd be happy to help with that. ATL Shine offers house washing starting at $250. Can you tell me more about what you're seeing?", min: 3 },
    { seq: 3, dir: "inbound" as const, author: IDS.karen.actor, body: "its getting really green on the north side, also the gutters", min: 12 },
    { seq: 4, dir: "outbound" as const, author: IDS.ai.actor, body: "Sounds like you need a house wash and gutter cleaning. House wash is $250-400 and gutter cleaning is $120-180. Want me to put together a quote?", min: 15 },
    { seq: 5, dir: "inbound" as const, author: IDS.karen.actor, body: "yes please!", min: 22 },
    { seq: 6, dir: "outbound" as const, author: IDS.ai.actor, body: "I'll get a quote together for you. ATL Shine has availability Thursday afternoons if that works?", min: 25 },
  ];

  for (const m of karenMsgs) {
    await ensureMessage(msgId(1, m.seq), {
      conversationId: IDS.conv.karenAtl,
      direction: m.dir,
      authorActorId: m.author,
      body: m.body,
      createdAt: new Date(karenMsgBase.getTime() + m.min * 60_000),
    });
  }

  // John ↔ ATL Shine (4 messages)
  const johnMsgBase = daysAgo(7);
  const johnMsgs = [
    { seq: 1, dir: "inbound" as const, author: IDS.john.actor, body: "hey i need a quote for roof cleaning", min: 0 },
    { seq: 2, dir: "outbound" as const, author: IDS.ai.actor, body: "Hi John! For roof cleaning, ATL Shine typically charges $350-500 depending on the size. Could you send a photo of the roof?", min: 4 },
    { seq: 3, dir: "inbound" as const, author: IDS.john.actor, body: "its a standard 2 story colonial, maybe 2000 sq ft", min: 18 },
    { seq: 4, dir: "outbound" as const, author: IDS.ai.actor, body: "Got it. I'll work up a quote for around $400 for the roof cleaning. I'll send it over shortly.", min: 22 },
  ];

  for (const m of johnMsgs) {
    await ensureMessage(msgId(2, m.seq), {
      conversationId: IDS.conv.johnAtl,
      direction: m.dir,
      authorActorId: m.author,
      body: m.body,
      createdAt: new Date(johnMsgBase.getTime() + m.min * 60_000),
    });
  }

  // Amy ↔ ATL Shine (2 messages)
  const amyAtlBase = daysAgo(35);
  const amyAtlMsgs = [
    { seq: 1, dir: "inbound" as const, author: IDS.amy.actor, body: "Hi, interested in window cleaning", min: 0 },
    { seq: 2, dir: "outbound" as const, author: IDS.ai.actor, body: "Hi Amy! Welcome to ATL Shine. We'd love to help with window cleaning. Our pricing is $150-250 depending on the number of windows. How many windows does your home have?", min: 5 },
  ];

  for (const m of amyAtlMsgs) {
    await ensureMessage(msgId(3, m.seq), {
      conversationId: IDS.conv.amyAtl,
      direction: m.dir,
      authorActorId: m.author,
      body: m.body,
      createdAt: new Date(amyAtlBase.getTime() + m.min * 60_000),
    });
  }

  // Amy ↔ Bright View (3 messages)
  const amyBvBase = daysAgo(3);
  const amyBvMsgs = [
    { seq: 1, dir: "inbound" as const, author: IDS.amy.actor, body: "hey i need regular lawn care", min: 0 },
    { seq: 2, dir: "outbound" as const, author: IDS.ai.actor, body: "Hi Amy! Bright View Landscaping offers weekly lawn care including mow, edge, and blow starting at $80. What's your address so we can give you a more accurate quote?", min: 4 },
    { seq: 3, dir: "inbound" as const, author: IDS.amy.actor, body: "123 elm st roswell 30075", min: 11 },
  ];

  for (const m of amyBvMsgs) {
    await ensureMessage(msgId(4, m.seq), {
      conversationId: IDS.conv.amyBright,
      direction: m.dir,
      authorActorId: m.author,
      body: m.body,
      createdAt: new Date(amyBvBase.getTime() + m.min * 60_000),
    });
  }

  // ── 14b. Image messages + MessageAttachment rows for photo scenarios ────

  const IMG_MSG_ID = "eeeeeeee-e0a1-a000-0001-100000000001";
  const IMG_ATTACHMENT_ID = "eeeeeeee-e0a1-b000-0001-100000000001";

  await ensureMessage(IMG_MSG_ID, {
    conversationId: IDS.conv.karenPhoto,
    direction: "inbound",
    authorActorId: IDS.karen.actor,
    body: "[image attached]",
    createdAt: hoursAgo(2),
  });

  await ensureAttachment(IMG_ATTACHMENT_ID, {
    messageId: IMG_MSG_ID,
    storageUrl: "http://localhost:3199/YardWork.jpg",
    filename: "YardWork.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 12952,
  });

  // ── 14c. Per-photo homeowner messages + attachments ────────────────────────

  const BASE_URL = "http://localhost:3199";

  const photoMsgDefs = [
    { convKey: "karenPhotoFence" as const,  file: "Fence.jpg",        msgSeq: "0020", attSeq: "0020", size: 100697 },
    { convKey: "karenPhotoWindow" as const, file: "BrokenWindow.jpg", msgSeq: "0021", attSeq: "0021", size: 1269268 },
    { convKey: "karenPhotoToilet" as const, file: "Toilet1.jpg",      msgSeq: "0022", attSeq: "0022", size: 101808 },
    { convKey: "karenPhotoShower" as const, file: "Shower1.jpg",      msgSeq: "0023", attSeq: "0023", size: 427199 },
    { convKey: "karenPhotoYard" as const,   file: "YardWork.jpg",     msgSeq: "0024", attSeq: "0024", size: 12952 },
  ];

  for (const pm of photoMsgDefs) {
    const mId = `eeeeeeee-e0a1-a000-${pm.msgSeq}-000000000001`;
    const aId = `eeeeeeee-e0a1-b000-${pm.attSeq}-000000000001`;

    await ensureMessage(mId, {
      conversationId: IDS.conv[pm.convKey],
      direction: "inbound",
      authorActorId: IDS.karen.actor,
      body: "[image attached]",
      createdAt: hoursAgo(1),
    });

    await ensureAttachment(aId, {
      messageId: mId,
      storageUrl: `${BASE_URL}/${pm.file}`,
      filename: pm.file,
      mimeType: "image/jpeg",
      sizeBytes: pm.size,
    });
  }

  // ── 14c-2. General Village (Greg) photo messages + attachments ─────────────

  const gregPhotoDefs = [
    { convKey: "gregGeneralFence" as const, file: "Fence.jpg",    msgSeq: "0030", attSeq: "0030", size: 100697 },
    { convKey: "gregGeneralYard" as const,  file: "YardWork.jpg", msgSeq: "0032", attSeq: "0032", size: 12952 },
  ];

  for (const pm of gregPhotoDefs) {
    const mId = `eeeeeeee-e0a1-a000-${pm.msgSeq}-000000000001`;
    const aId = `eeeeeeee-e0a1-b000-${pm.attSeq}-000000000001`;

    await ensureMessage(mId, {
      conversationId: IDS.conv[pm.convKey],
      direction: "inbound",
      authorActorId: IDS.greg.actor,
      body: "[image attached]",
      createdAt: hoursAgo(1),
    });

    await ensureAttachment(aId, {
      messageId: mId,
      storageUrl: `${BASE_URL}/${pm.file}`,
      filename: pm.file,
      mimeType: "image/jpeg",
      sizeBytes: pm.size,
    });
  }

  // ── 14d. Provider receipt messages + attachments (Mike, existing conv) ─────

  const receiptDefs = [
    { convKey: "mikeReceiptBasic" as const,    file: "Receipt.jpg",  msgSeq: "0025", attSeq: "0025", size: 1289613 },
    { convKey: "mikeReceiptNoCtx" as const,    file: "Receipt2.jpg", msgSeq: "0026", attSeq: "0026", size: 27397 },
    { convKey: "mikeReceiptCustomer" as const, file: "Receipt3.jpg", msgSeq: "0027", attSeq: "0027", size: 20805 },
  ];

  for (const rd of receiptDefs) {
    const mId = `eeeeeeee-e0a1-a000-${rd.msgSeq}-000000000001`;
    const aId = `eeeeeeee-e0a1-b000-${rd.attSeq}-000000000001`;

    await ensureMessage(mId, {
      conversationId: IDS.conv[rd.convKey],
      direction: "inbound",
      authorActorId: IDS.atlShine.actor,
      body: "[image attached]",
      createdAt: hoursAgo(1),
    });

    await ensureAttachment(aId, {
      messageId: mId,
      storageUrl: `${BASE_URL}/${rd.file}`,
      filename: rd.file,
      mimeType: "image/jpeg",
      sizeBytes: rd.size,
    });
  }

  console.log("  + Messages & attachments created");

  // ── 15. Customer memory entries ───────────────────────────────────────

  type MemDef = {
    tenantId: string;
    customerActorId: string;
    content: string;
    category: "pricing" | "logistics" | "preference" | "relationship" | "service_detail";
    source: "provider_chat" | "homeowner_sms";
  };

  const memoryDefs: MemDef[] = [
    { tenantId: IDS.atlShine.tenant, customerActorId: IDS.karen.actor, content: "Repeat customer, qualifies for 10% discount", category: "pricing", source: "provider_chat" },
    { tenantId: IDS.atlShine.tenant, customerActorId: IDS.karen.actor, content: "Gate code: 4421", category: "logistics", source: "provider_chat" },
    { tenantId: IDS.atlShine.tenant, customerActorId: IDS.karen.actor, content: "Prefers Thursday mornings", category: "preference", source: "homeowner_sms" },
    { tenantId: IDS.atlShine.tenant, customerActorId: IDS.karen.actor, content: "Has a friendly dog named Biscuit", category: "relationship", source: "provider_chat" },
    { tenantId: IDS.atlShine.tenant, customerActorId: IDS.john.actor, content: "Prefers text over calls", category: "preference", source: "homeowner_sms" },
    { tenantId: IDS.atlShine.tenant, customerActorId: IDS.amy.actor, content: "Window cleaning quarterly", category: "service_detail", source: "provider_chat" },
    { tenantId: IDS.brightView.tenant, customerActorId: IDS.amy.actor, content: "Weekly lawn care: mow, edge, and blow", category: "service_detail", source: "provider_chat" },
  ];

  for (const mem of memoryDefs) {
    const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM comms.customer_memory_entries
      WHERE tenant_id = ${mem.tenantId}::uuid AND customer_actor_id = ${mem.customerActorId}::uuid AND content = ${mem.content} AND valid_until IS NULL
      LIMIT 1
    `);
    if (existing.length === 0) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO comms.customer_memory_entries (id, tenant_id, customer_actor_id, content, category, source, confidence)
        VALUES (gen_random_uuid(), ${mem.tenantId}::uuid, ${mem.customerActorId}::uuid, ${mem.content}, ${mem.category}::comms."MemoryEntryCategory", ${mem.source}::comms."MemoryEntrySource", 0.9)
      `);
      counts.memoryEntries++;
    }
  }

  console.log("  + Customer memory entries created");

  // ── 16. Business directives ───────────────────────────────────────────

  type DirDef = {
    tenantId: string;
    content: string;
    scope: "all_customers" | "service_category";
    scopeValue?: string;
    priority: number;
  };

  const directiveDefs: DirDef[] = [
    { tenantId: IDS.atlShine.tenant, content: "Minimum job is $150", scope: "all_customers", priority: 10 },
    { tenantId: IDS.atlShine.tenant, content: "Always ask for photos before quoting roof work", scope: "service_category", scopeValue: "roofing", priority: 5 },
    { tenantId: IDS.atlShine.tenant, content: "Ask how they heard about us on first interaction", scope: "all_customers", priority: 3 },
    { tenantId: IDS.brightView.tenant, content: "Do not book Sundays", scope: "all_customers", priority: 10 },
  ];

  for (const dir of directiveDefs) {
    const existing = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM comms.business_directives
      WHERE tenant_id = ${dir.tenantId}::uuid AND content = ${dir.content} AND valid_until IS NULL
      LIMIT 1
    `);
    if (existing.length === 0) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO comms.business_directives (id, tenant_id, content, scope, scope_value, priority)
        VALUES (gen_random_uuid(), ${dir.tenantId}::uuid, ${dir.content}, ${dir.scope}::comms."DirectiveScope", ${dir.scopeValue ?? null}, ${dir.priority})
      `);
      counts.directives++;
    }
  }

  console.log("  + Business directives created");

  // ── Summary ───────────────────────────────────────────────────────────

  console.log("\n── Eval seed summary ──────────────────────────────────");
  console.log(`  Users              : ${counts.users}`);
  console.log(`  Provider profiles  : ${counts.providerProfiles}`);
  console.log(`  Customer profiles  : ${counts.customerProfiles}`);
  console.log(`  Service categories : ${counts.categories}`);
  console.log(`  Service offerings  : ${counts.offerings}`);
  console.log(`  Availability       : ${counts.availability}`);
  console.log(`  Actors             : ${counts.actors}`);
  console.log(`  Crew members       : ${counts.crewMembers}`);
  console.log(`  Parent links       : ${counts.parentLinks}`);
  console.log(`  Channel endpoints  : ${counts.channelEndpoints}`);
  console.log(`  Provider prefs     : ${counts.preferences}`);
  console.log(`  Bookings           : ${counts.bookings}`);
  console.log(`  Quotes             : ${counts.quotes}`);
  console.log(`  Invoices           : ${counts.invoices}`);
  console.log(`  Conversations      : ${counts.conversations}`);
  console.log(`  Participants       : ${counts.participants}`);
  console.log(`  Messages           : ${counts.messages}`);
  console.log(`  Attachments        : ${counts.attachments}`);
  console.log(`  Memory entries     : ${counts.memoryEntries}`);
  console.log(`  Business directives: ${counts.directives}`);
  console.log("──────────────────────────────────────────────────────");
  console.log("\nProviders:");
  console.log(`  ATL Shine   : ${IDS.atlShine.tenant}`);
  console.log(`  Bright View : ${IDS.brightView.tenant}`);
  console.log("\nEval seed complete. Safe to re-run (idempotent).");
}

main()
  .catch((e) => {
    console.error("Seed failed:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
