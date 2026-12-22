// Sets a provider up when they complete onboarding: provider actor,
// preferences, then a personalised welcome email (via Opus), welcome text and
// contact card. Triggered by the onboarding flow emitting
// `comms/provider.onboarded`.
//
// New providers get no inbox of their own. Email goes through
// Resend from the shared Village sender, and replies come back through the
// shared replies@ inbox with a routing code. Providers who got an
// AgentMail inbox before then keep it.

import { Prisma } from "@prisma/client";

import { ensureTenantProviderActor } from "@/lib/identity/ensure-provider-actor";
import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { callClaude, CLAUDE_OPUS } from "@/lib/claude";
import { formatPhoneDisplay } from "@/lib/inbox/format-display-name";
import { normalizeEmail, tryNormalizePhone } from "@/lib/identity/normalize";
import { isPlaceholderEmail } from "@/lib/identity/placeholder-email";
import {
  PROVIDER_READY_EVENT,
  type ProviderReadyEventData,
} from "@/lib/provider/provider-ready-event";
import { sendProviderOnboardingWelcome } from "@/lib/provider/send-onboarding-welcome";

// ─── Welcome email system prompt ─────────────────────────────────────────────

const WELCOME_SYSTEM_PROMPT = `You write the welcome email that a new provider receives when they join Village, a home services platform. This is the single most important email Village sends.

Rules:
- Address the provider by first name.
- Be warm, professional, and concise (200-300 words for the body).
- No emojis. No em dashes. Use commas, periods, and parentheses.
- Mention their business name naturally.
- If service categories are provided, reference them specifically. If the list is empty, do NOT guess or name any services; talk about what the agent can do generically instead.
- Never invent or assume specifics that are not present in the input JSON: no specific services, hours, service area/location, certifications, pricing, or years in business. Only state facts that are explicitly given (businessName, ownerFirstName, inboxEmail, ownerPhone, smsNumber, serviceCategories). When in doubt, omit the claim rather than fabricate it.
- The agent is called Vinny. Introduce Vinny as their assistant in Village.
- List what Vinny can do, organized by daily workflow:
  Morning: daily briefing with schedule, pending quotes, overdue invoices
  During work: mark jobs on-the-way or complete, record notes and expenses
  After quoting: create and email professional PDF quotes and invoices
  Scheduling: calendar invites sent to customers automatically
  Growth: weekly and monthly performance digests
- Quote follow-ups, payment reminders and seasonal outreach to past customers start OFF for every new account. Describe them as things Vinny can do once the provider turns them on, in the Village app under Settings, then Customer communications, or by asking Vinny. Never say they happen automatically.
- Tell them about the Village app: it is where they see their schedule, quotes and invoices, chat with Vinny, and find Needs You, the list of items waiting on them that Vinny can take off their hands.
- End with 2-3 specific example requests they can try by replying, by text, or in the app.
- If smsNumber and ownerPhone are both provided, include a clear sentence that they can also reach the Village agent by text. They should send a text message to smsNumber from the phone number they signed up with. Give smsNumber explicitly; do not repeat ownerPhone as a second phone number in the sentence.
- If only smsNumber is provided, mention they can text that number but do not reference a signup phone.
- If inboxEmail is set, the email comes FROM their Village inbox, so "reply to this email" is the call to action.
- If inboxEmail is null, they have no dedicated inbox yet. Do not mention one. Replying to this email still reaches their Village agent, so "reply to this email" is still the call to action, alongside texting and the Village app.

Return a JSON object with exactly two keys:
- "subject": a direct subject line (e.g. "Village is ready to help {businessName}")
- "body": the email body as plain text (will be formatted to HTML automatically)

Do not wrap in markdown code fences. Return raw JSON only.`;

function buildWelcomeFallbackBody(input: {
  ownerFirstName: string;
  businessName: string;
  inboxEmail: string | null;
  ownerPhone: string | null;
  smsNumber: string | null;
}): string {
  const lines = [
    `Hi ${input.ownerFirstName},`,
    "",
    input.inboxEmail
      ? `Welcome to Village! Your dedicated inbox is ready at ${input.inboxEmail}. Reply to this email any time to manage your schedule, send quotes, or check on payments.`
      : "Welcome to Village! Reply to this email any time to manage your schedule, send quotes, or check on payments.",
  ];

  if (input.smsNumber && input.ownerPhone) {
    lines.push(
      "",
      `You can also reach Vinny, your Village assistant, by text. Send a message to ${formatPhoneDisplay(input.smsNumber)} from the phone number you signed up with.`,
    );
  }

  lines.push(
    "",
    "Everything also lives in the Village app: your schedule, quotes and invoices, a chat with Vinny, and Needs You, the list of items waiting on you that Vinny can take off your hands.",
    "",
    `We are excited to have ${input.businessName} on board.`,
  );

  return lines.join("\n");
}

// ─── Inngest function ─────────────────────────────────────────────────────────

export const provisionProviderInbox = inngest.createFunction(
  {
    id: "provision-provider-inbox",
    retries: 3,
  },
  { event: "comms/provider.onboarded" },
  async ({ event, step }) => {
    const {
      providerProfileId,
      businessName,
      ownerUserId,
      ownerFirstName,
      ownerLastName,
      ownerPhone,
      smsNumber,
    } = event.data;
    // Always store Actor.email lowercase so inbound normalizeEmail lookups match.
    const ownerEmail = normalizeEmail(event.data.ownerEmail);

    // Provider phone is a hard requirement for group-first SMS.
    // Fail loudly rather than creating a phoneless provider actor that can
    // never join a customer coordination group.
    const normalizedOwnerPhone = await step.run(
      "require-owner-phone",
      async () => {
        if (!ownerPhone || typeof ownerPhone !== "string") {
          logger.error("provision.owner_phone_missing", {
            tenantId: providerProfileId,
            reason: "ownerPhone missing from onboarding event",
          });
          throw new Error("provision_failed: ownerPhone_required");
        }
        const normalized = tryNormalizePhone(ownerPhone);
        if (!normalized) {
          logger.error("provision.owner_phone_invalid", {
            tenantId: providerProfileId,
            reason: "ownerPhone failed E.164 normalization",
          });
          throw new Error("provision_failed: ownerPhone_invalid");
        }
        return normalized;
      },
    );

    // ── Ensure a provider-kind Actor exists (before any outside call) ──────
    // The provider agent, in-app Vinny sessions, digests and needs-you all key
    // off an actor with kind='provider' for the tenant. This runs first, ahead
    // of AgentMail: when inbox creation failed, the actor was never made and
    // Vinny answered "No provider actor found" for that provider forever.
    // A phone or email the provider registered with is the provider, so an
    // existing actor holding either (say they texted Village before signing
    // up) is promoted in place; see ensureTenantProviderActor.
    const providerActorId = await step.run("ensure-provider-actor", () =>
      ensureTenantProviderActor({
        tenantId: providerProfileId,
        ownerEmail,
        ownerPhone: normalizedOwnerPhone,
        ownerFirstName,
        ownerLastName: ownerLastName ?? "",
        ownerUserId: ownerUserId ?? null,
      }),
    );

    // ── Step 2b: Upsert SMS ChannelEndpoint ─────────────────────────────────
    // Without an active SMS endpoint for the provider's Village number, the
    // inbound resolver (findEndpoint, matched by `address`) returns null and
    // every inbound text is dropped as `dropped_no_context`. Email-only
    // provisioning left SMS structurally dead in production.
    //
    // NOTE: channel_endpoints has a unique (channel, address) constraint, so a
    // single phone number can map to exactly one tenant. Each provider therefore
    // needs a DISTINCT `smsNumber`; the shared BLOOIO_DEFAULT_NUMBER can only be
    // claimed by one tenant. We only create the endpoint when the onboarding
    // event supplies an smsNumber, and we skip (rather than collide) otherwise.
    if (smsNumber) {
      await step.run("upsert-sms-channel-endpoint", async () => {
        await prisma.channelEndpoint.upsert({
          where: { channel_address: { channel: "sms", address: smsNumber } },
          update: {
            tenantId: providerProfileId,
            active: true,
          },
          create: {
            tenantId: providerProfileId,
            channel: "sms",
            address: smsNumber,
            purpose: "primary",
            active: true,
          },
        });

        logger.info("provision.sms_endpoint_created", {
          tenantId: providerProfileId,
          address: smsNumber,
        });
      });
    } else {
      // No dedicated Blooio number: outbound SMS uses the shared switchboard
      // endpoint (sender-based routing via getSmsSenderAddress fallback).
      logger.info("provision.sms_endpoint_skipped_no_number", {
        tenantId: providerProfileId,
        reason: "served_by_shared_switchboard",
      });
    }

    // ── Step 4: Upsert ProviderPreferences ──────────────────────────────────
    await step.run("upsert-provider-preferences", async () => {
      await prisma.providerPreferences.upsert({
        where: { tenantId: providerProfileId },
        update: {},
        create: {
          tenantId: providerProfileId,
          proactiveEnabled: true,
          channelPolicy: {
            email: {
              outboundEnabled: true,
              quoteDelivery: true,
              invoiceDelivery: true,
              receiptDelivery: true,
              jobCompletionReport: true,
              dailyDigest: true,
              weeklyDigest: true,
              monthlyDigest: true,
              quoteFollowUps: false,
              paymentReminders: false,
              seasonalOutreach: false,
            },
            // Daily Needs You SMS digest is opt-in. Email digest is the brief.
            sms: {
              needsYouNudges: false,
            },
            customerCommunication: {
              calendarInvites: true,
              appointmentConfirmations24h: true,
              appointmentReminders30m: true,
              statusUpdates: true,
              reviewRequests: true,
              receiptDelivery: true,
              quoteFollowUps: false,
              paymentReminders: false,
            },
          },
        },
      });
    });

    // Actor, SMS route and preferences exist now: wake anything that was
    // waiting on this provider (an owner alert for a lead that landed while
    // provisioning was still running), ahead of the slow welcome email.
    await step.sendEvent("announce-provider-ready", {
      name: PROVIDER_READY_EVENT,
      data: { tenantId: providerProfileId } satisfies ProviderReadyEventData,
    });

    // Each channel has its own marker so a partial retry cannot duplicate a
    // successful email, text, or contact-card send.
    const welcomeState = await step.run("check-welcome-sent", async () => {
      const prefs = await prisma.providerPreferences.findUnique({
        where: { tenantId: providerProfileId },
        select: {
          welcomeSentAt: true,
        },
      });
      return {
        welcomeSentAt: prefs?.welcomeSentAt ?? null,
      };
    });

    // ── Step 6: Load service categories and generate welcome email ──────────
    // Owners who signed up with only a phone have a placeholder address that
    // never receives mail, so there is no welcome email to write or send.
    const welcomeEmail =
      welcomeState.welcomeSentAt || isPlaceholderEmail(ownerEmail)
      ? null
      : await step.run("generate-welcome-email", async () => {
          const categories = await prisma.$queryRaw<Array<{ name: string }>>(
            Prisma.sql`
              SELECT DISTINCT sc.name
              FROM public.service_offerings so
              JOIN public.service_categories sc ON sc.id = so.service_category_id
              WHERE so.provider_profile_id = ${providerProfileId}::uuid
              ORDER BY sc.name
              LIMIT 10
            `,
          );

          const result = await callClaude({
            model: CLAUDE_OPUS,
            system: WELCOME_SYSTEM_PROMPT,
            messages: [
              {
                role: "user",
                content: JSON.stringify({
                  businessName,
                  ownerFirstName,
                  inboxEmail: null,
                  ownerPhone: normalizedOwnerPhone,
                  smsNumber: smsNumber ?? null,
                  serviceCategories: categories.map((c) => c.name),
                }),
              },
            ],
            ctx: {
              tenantId: providerProfileId,
              conversationId: "onboarding",
              mode: "provider_dm" as const,
              channel: "email" as const,
              actorId: "system",
              role: "ai" as const,
              participants: [],
              scopedToProviderProfileId: null,
            },
            purpose: "main_agent",
            // Opus 5.5 always thinks, and thinking tokens count against this cap.
            maxTokens: 4096,
          });

          let parsed: { subject: string; body: string };
          try {
            parsed = JSON.parse(result.content ?? "{}");
          } catch {
            parsed = {
              subject: `Village is ready to help ${businessName}`,
              body: buildWelcomeFallbackBody({
                ownerFirstName,
                businessName,
                inboxEmail: null,
                ownerPhone: normalizedOwnerPhone,
                smsNumber: smsNumber ?? null,
              }),
            };
          }

          return parsed;
        });

    // ── Step 7: Send welcome email ──────────────────────────────────────────
    if (welcomeEmail) {
      // Through Resend from the shared Village sender.
      const sent = await step.run("send-welcome-email", async () => {
        const result = await sendOutboundEmail({
          tenantId: providerProfileId,
          toEmail: ownerEmail,
          toName: ownerFirstName,
          subject: welcomeEmail.subject,
          bodyText: welcomeEmail.body,
          trigger: "welcome",
          idempotencyKey: `welcome:${providerProfileId}`,
        });
        if (result.status !== "sent" && result.status !== "queued") {
          logger.warn("provision.welcome_email_not_sent", {
            tenantId: providerProfileId,
            status: result.status,
            reason: result.reason,
          });
        }
        return result.status === "sent" || result.status === "queued";
      });

      // ── Step 8: Mark welcome as sent ──────────────────────────────────────
      // Only when it went out: an unsent welcome is retried by the hourly
      // reconcile (say, once RESEND_API_KEY is set).
      if (sent) {
        await step.run("mark-welcome-sent", async () => {
          await prisma.providerPreferences.update({
            where: { tenantId: providerProfileId },
            data: { welcomeSentAt: new Date() },
          });
        });
      }
    }

    // The provider initiated this account transaction, so deliver immediately.
    // The Blooio adapter still enforces global STOP suppression.
    await step.run("send-welcome-sms-and-contact-card", async () => {
      await sendProviderOnboardingWelcome({
        tenantId: providerProfileId,
        providerActorId,
        providerPhoneE164: normalizedOwnerPhone,
        ownerFirstName,
      });
    });

    logger.info("provision.complete", {
      tenantId: providerProfileId,
    });

    return { status: "provisioned" };
  },
);
