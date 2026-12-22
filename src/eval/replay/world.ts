// The rows that make up a scenario's world (world-db.ts writes
// them). Ids are derived from the scenario id, so a rerun builds the same world.

import { createHash } from "node:crypto";

import { dmConversationSid, groupConversationSid } from "@/lib/channels/conversation-sid";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { DEFAULT_CUSTOMER_COMMUNICATION_POLICY } from "@/lib/provider/customer-communication-policy";

import { EVAL_VILLAGE_NUMBER } from "./constants";
import type { Scenario } from "./scenario";
import { localToInstant, localToWallClock } from "./time";

export type Row = { table: string; values: Record<string, unknown> };

/** Stable uuid per scenario and name, so a rerun builds the same world. */
export function evalId(scenarioId: string, name: string): string {
  const h = createHash("sha256").update(`${scenarioId}:${name}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

type Plan = Scenario["seed"]["provider"]["plan"];
/** public."ProviderTier" (Village's plan names: Lite was Growth, Pro was Scale). */
const VILLAGE_TIER: Record<Plan, string> = { free: "FREE", lite: "GROWTH", pro: "SCALE" };
/** comms."ProviderTier" on provider_preferences. */
const COMMS_TIER: Record<Plan, string> = { free: "free", lite: "starter", pro: "growth" };

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const digitsOf = (s: string) => s.replace(/\D/g, "");

export type WorldIds = {
  tenantId: string;
  userId: string;
  ownerActorId: string;
  aiActorId: string;
  customerIds: Record<string, string>;
  customerActorIds: Record<string, string>;
  jobIds: Record<string, string>;
  invoiceIds: Record<string, string>;
  threadIds: Record<string, string>;
  /** Blooio group id for group threads. */
  groupIds: Record<string, string>;
};

export function worldIds(s: Scenario): WorldIds {
  const id = (n: string) => evalId(s.id, n);
  const map = (prefix: string, keys: string[]) => Object.fromEntries(keys.map((k) => [k, id(`${prefix}:${k}`)]));
  return {
    tenantId: id("tenant"),
    userId: id("user"),
    ownerActorId: id("actor:owner"),
    aiActorId: id("actor:ai"),
    customerIds: map("customer", s.seed.customers.map((c) => c.key)),
    customerActorIds: map("actor:customer", s.seed.customers.map((c) => c.key)),
    jobIds: map("job", s.seed.jobs.map((j) => j.key)),
    invoiceIds: map("invoice", s.seed.invoices.map((i) => i.key)),
    threadIds: map("thread", s.seed.threads.map((t) => t.key)),
    groupIds: Object.fromEntries(
      s.seed.threads.filter((t) => t.mode === "customer_group").map((t) => [t.key, `eval-${s.id.toLowerCase()}-${t.key}`]),
    ),
  };
}

/** Every row the scenario's world needs, in insert order. */
export function buildWorldRows(s: Scenario): Row[] {
  const { tz, seed } = s;
  const p = seed.provider;
  const ids = worldIds(s);
  const id = (n: string) => evalId(s.id, n);
  const at = (local: string) => localToInstant(local, tz).toISOString();
  const now = at(s.clock);
  const stamp = { created_at: now, updated_at: now };
  const rows: Row[] = [];
  const add = (table: string, values: Record<string, unknown>) => rows.push({ table, values });

  add("public.users", {
    id: ids.userId,
    email: p.owner.email,
    phone: p.owner.phone,
    first_name: p.owner.firstName,
    last_name: p.owner.lastName,
    is_active: true,
    auth_provider: "email",
    ...stamp,
  });
  add("public.provider_profiles", {
    id: ids.tenantId,
    user_id: ids.userId,
    business_name: p.businessName,
    slug: slugify(`${p.businessName}-${s.id}`),
    timezone: tz,
    tier: VILLAGE_TIER[p.plan],
    selected_plan: VILLAGE_TIER[p.plan],
    payouts_ready_at: p.cardPayments ? now : null,
    stripe_connect_id: p.cardPayments ? `acct_eval_${digitsOf(ids.tenantId).slice(0, 10)}` : null,
    off_platform_payment_note: p.paymentNote,
    next_invoice_number: p.nextInvoiceNumber,
    storefront_enabled: true,
    is_available: true,
    is_publicly_visible: true,
    external_phone: p.owner.phone,
    usage_cycle_start: now,
    ...stamp,
  });
  for (const day of p.hours.days) {
    add("public.availability", {
      id: id(`availability:${day}`),
      provider_profile_id: ids.tenantId,
      day_of_week: day,
      start_time: `${p.hours.start}:00`,
      end_time: `${p.hours.end}:00`,
      is_active: true,
      ...stamp,
    });
  }

  const serviceIds: Record<string, { service: string; offering: string; durationMin: number; priceCents: number }> = {};
  p.services.forEach((svc, i) => {
    const service = id(`service:${svc.name}`);
    const offering = id(`offering:${svc.name}`);
    // An offering is unique per provider and category, so each service gets one.
    const categoryId = id(`category:${svc.name}`);
    add("public.service_categories", {
      id: categoryId,
      name: svc.name,
      slug: slugify(`eval-${s.id}-${svc.name}`),
      emoji: "🧰",
      is_active: true,
    });
    serviceIds[svc.name] = { service, offering, durationMin: svc.durationMin, priceCents: svc.priceCents };
    add("public.service_offerings", {
      id: offering,
      provider_profile_id: ids.tenantId,
      service_category_id: categoryId,
      rate_cents: svc.priceCents,
      rate_type: "flat",
      description: svc.name,
      is_active: true,
      ...stamp,
    });
    add("public.provider_services", {
      id: service,
      provider_profile_id: ids.tenantId,
      service_category_id: categoryId,
      name: svc.name,
      pricing_type: "flat",
      base_price_cents: svc.priceCents,
      estimated_duration_min: svc.durationMin,
      is_active: true,
      sort_order: i,
      ...stamp,
    });
  });

  const customerByKey = new Map(seed.customers.map((c) => [c.key, c]));
  for (const c of seed.customers) {
    add("public.customers", {
      id: ids.customerIds[c.key],
      provider_profile_id: ids.tenantId,
      name: c.name,
      phone: c.phone ?? null,
      email: c.email ?? null,
      address_line1: c.address ?? null,
      ...stamp,
    });
  }

  for (const j of seed.jobs) {
    const c = customerByKey.get(j.customer)!;
    const svc = serviceIds[j.service];
    const start = localToWallClock(j.start);
    const minutes = Math.round((localToWallClock(j.end).getTime() - start.getTime()) / 60_000);
    const created = j.createdAt ? at(j.createdAt) : now;
    add("public.bookings", {
      id: ids.jobIds[j.key],
      provider_profile_id: ids.tenantId,
      // A service the owner named that isn't on the menu still needs an offering row.
      service_offering_id: (svc ?? Object.values(serviceIds)[0]!).offering,
      provider_service_id: svc?.service ?? null,
      custom_service_name: svc ? null : j.service,
      status: j.status,
      scheduled_at: start.toISOString(),
      estimated_duration_min: minutes,
      customer_id: ids.customerIds[j.customer],
      customer_name: c.name,
      customer_phone: c.phone ?? null,
      customer_email: c.email ?? null,
      quoted_amount_cents: j.priceCents ?? svc?.priceCents ?? null,
      address_line_1: c.address ?? "100 Test St",
      city: "Atlanta",
      state: "GA",
      zip: "30301",
      latitude: 33.749,
      longitude: -84.388,
      confirmed_at: j.status === "cancelled" ? null : created,
      cancelled_at: j.status === "cancelled" ? created : null,
      created_at: created,
      updated_at: created,
    });
    add("public.job_days", {
      id: id(`job-day:${j.key}`),
      booking_id: ids.jobIds[j.key],
      provider_profile_id: ids.tenantId,
      starts_at: start.toISOString(),
      estimated_duration_min: minutes,
      sort_order: 0,
      created_at: created,
      updated_at: created,
    });
  }

  for (const inv of seed.invoices) {
    const c = customerByKey.get(inv.customer)!;
    const subtotal = inv.lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0);
    add("public.invoices", {
      id: ids.invoiceIds[inv.key],
      provider_profile_id: ids.tenantId,
      customer_id: ids.customerIds[inv.customer],
      customer_name: c.name,
      customer_email: c.email ?? null,
      customer_phone: c.phone ?? null,
      invoice_number: inv.number,
      status: inv.status,
      subtotal_cents: subtotal,
      total_cents: subtotal,
      tip_cents: inv.tipCents,
      booking_id: inv.job ? ids.jobIds[inv.job] : null,
      token: `eval-${s.id.toLowerCase()}-${inv.key}`,
      sent_at: inv.sentAt ? at(inv.sentAt) : null,
      paid_at: inv.paidAt ? at(inv.paidAt) : null,
      created_at: at(inv.createdAt),
      updated_at: at(inv.createdAt),
    });
    inv.lines.forEach((l, i) => {
      add("public.invoice_line_items", {
        id: id(`invoice-line:${inv.key}:${i}`),
        invoice_id: ids.invoiceIds[inv.key],
        type: "custom",
        name: l.name,
        unit_price_cents: l.unitPriceCents,
        quantity: l.quantity,
        line_total_cents: l.unitPriceCents * l.quantity,
        sort_order: i,
      });
    });
  }

  // ── comms ────────────────────────────────────────────────────────────────
  add("comms.channel_endpoints", {
    id: id("endpoint:shared"),
    tenant_id: VILLAGE_HOUSE_TENANT_ID,
    channel: "sms",
    address: EVAL_VILLAGE_NUMBER,
    purpose: "primary",
    is_shared: true,
    active: true,
    ...stamp,
  });
  add("comms.actors", {
    id: ids.ownerActorId,
    kind: "provider",
    tenant_id: ids.tenantId,
    phone_e164: p.owner.phone,
    email: p.owner.email,
    first_name: p.owner.firstName,
    last_name: p.owner.lastName,
    linked_user_id: ids.userId,
    ...stamp,
  });
  add("comms.actors", {
    id: ids.aiActorId,
    kind: "ai",
    tenant_id: ids.tenantId,
    first_name: "Village",
    last_name: "AI",
    ...stamp,
  });
  for (const c of seed.customers) {
    const [first, ...rest] = c.name.split(" ");
    add("comms.actors", {
      id: ids.customerActorIds[c.key],
      kind: "homeowner",
      tenant_id: ids.tenantId,
      phone_e164: c.phone ?? null,
      email: c.email ?? null,
      first_name: first,
      last_name: rest.join(" ") || null,
      ...stamp,
    });
  }

  const autoSend = p.autoSendDocuments === null ? {} : { autoSendDocuments: p.autoSendDocuments };
  add("comms.provider_preferences", {
    id: id("preferences"),
    tenant_id: ids.tenantId,
    tier: COMMS_TIER[p.plan],
    proactive_enabled: true,
    quiet_hours_timezone: tz,
    preferred_language: p.language,
    channel_policy: {
      email: { outboundEnabled: true },
      customerCommunication: { ...DEFAULT_CUSTOMER_COMMUNICATION_POLICY, ...p.customerMessages },
    },
    tool_policy: autoSend,
    notification_routing: {},
    // Onboarding is long done for these owners; nothing first-session fires.
    welcome_sent_at: now,
    welcome_sms_sent_at: now,
    contact_card_sent_at: now,
    onboarding_carousel_sent_at: now,
    ...stamp,
  });
  for (const change of p.settingsChanges) {
    add("comms.settings_change_log", {
      tenant_id: ids.tenantId,
      actor: "provider",
      summary: change.summary,
      patch: change.patch,
      created_at: at(change.at),
    });
  }

  for (const t of seed.threads) {
    const threadId = ids.threadIds[t.key]!;
    const customers = t.customers.map((k) => customerByKey.get(k)!);
    const sid =
      t.mode === "customer_group"
        ? groupConversationSid(ids.groupIds[t.key]!)
        : t.mode === "provider_dm"
          ? dmConversationSid(p.owner.phone, EVAL_VILLAGE_NUMBER)
          : dmConversationSid(customers[0]!.phone!, EVAL_VILLAGE_NUMBER);
    const firstAt = t.history[0] ? at(t.history[0].at) : now;
    add("comms.conversations", {
      id: threadId,
      tenant_id: ids.tenantId,
      mode: t.mode,
      channels: ["sms"],
      primary_channel: "sms",
      blooio_sid: sid,
      active: true,
      agent_muted_at: t.muted ? now : null,
      created_at: firstAt,
      updated_at: firstAt,
    });
    const members: Array<{ actor: string; role: string; phone: string | null }> = [];
    if (t.mode !== "homeowner_dm") members.push({ actor: ids.ownerActorId, role: "provider", phone: p.owner.phone });
    for (const c of t.customers) {
      members.push({ actor: ids.customerActorIds[c]!, role: "homeowner", phone: customerByKey.get(c)!.phone ?? null });
    }
    members.push({ actor: ids.aiActorId, role: "ai", phone: null });
    for (const m of members) {
      add("comms.conversation_participants", {
        id: id(`participant:${t.key}:${m.actor}`),
        conversation_id: threadId,
        actor_id: m.actor,
        role: m.role,
        phone_e164: m.phone,
        added_at: firstAt,
      });
    }
    t.history.forEach((m, i) => {
      const fromVinny = m.from === "vinny";
      const author =
        m.from === "owner" ? ids.ownerActorId : fromVinny ? ids.aiActorId : ids.customerActorIds[m.from]!;
      add("comms.messages", {
        id: id(`message:${t.key}:${i}`),
        conversation_id: threadId,
        channel: "sms",
        direction: fromVinny ? "outbound" : "inbound",
        author_actor_id: author,
        status: fromVinny ? "delivered" : "received",
        body: m.text,
        blooio_message_sid: `eval-history-${s.id}-${t.key}-${i}`,
        created_at: at(m.at),
      });
    });
  }
  return rows;
}
