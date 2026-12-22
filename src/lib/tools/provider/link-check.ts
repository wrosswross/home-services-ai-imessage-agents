// Link check over text: has the owner claimed the page an admin built for them,
// is it getting traffic, and what to tell them. Owner-only tools in provider_dm.
// Village decides the stage and the facts; Vinny words the reply.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";
import { textFounder } from "@/lib/provider/text-founder";
import { isVillageCallError } from "@/lib/village/booking-page-client";
import { fetchLinkCheck, requestClaimLink } from "@/lib/village/link-check-client";

import { villageErrorText } from "./booking-page/village-error-text";

const ownerOnly = (ctx: Ctx): string | null =>
  ctx.mode === "provider_dm" && ctx.role === "provider"
    ? null
    : "FAILED: only the business owner can use this, from their own chat with Vinny.";

async function ownerPhone(ctx: Ctx): Promise<string | null> {
  const owner = await prisma.actor.findFirst({
    where: { id: ctx.actorId, tenantId: ctx.tenantId, kind: "provider" },
    select: { phoneE164: true },
  });
  return owner?.phoneE164 ? tryNormalizePhone(owner.phoneE164) : null;
}

const dollars = (cents: number) =>
  cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;

export const getLinkCheck = createTool({
  name: "get_link_check",
  description:
    "Has the owner claimed the booking page Village built for them, and is it getting visitors? Returns the stage, " +
    "their page link, QR image, views, the claim FAQ, and the talking points to cover in order (claim link, QR code, " +
    "door hangers, Facebook website field, existing website). Call when they ask about their link, claiming their page, " +
    "whether anyone sees their page, or how to get it in front of people.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const denied = ownerOnly(ctx);
    if (denied) return denied;

    const check = await fetchLinkCheck(ctx.tenantId);
    if (isVillageCallError(check)) {
      return `${villageErrorText("check their page", check, "changed")} Do not guess whether it is claimed or getting visitors.`;
    }

    const offer = check.doorHangerOffer;
    return [
      `Stage: ${check.stage}`,
      `Claim: ${check.claim.state}${check.claim.canSendLink ? " (send_claim_link can send a fresh link)" : ""}`,
      `Booking page: ${check.bookingPage.url ?? "no address yet"}${check.bookingPage.live ? "" : " (not live)"}`,
      ...(check.bookingPage.qrImageUrl ? [`QR image: ${check.bookingPage.qrImageUrl}`] : []),
      `Visitors: ${check.traffic.pageViews14d} views in 14 days, ${check.traffic.newBookings30d} bookings and ${check.traffic.newLeads30d} leads in 30 days.`,
      `Door hanger offer: ${offer.quantity.toLocaleString("en-US")} for ${dollars(offer.priceCents)}.`,
      "",
      "Cover these in order, one or two per text:",
      ...check.talkingPoints.map((p) => `- ${p.key}: ${p.text}`),
      ...(check.claimFaq.length > 0
        ? ["", "Claim FAQ:", ...check.claimFaq.map((f) => `- ${f.question} ${f.answer}`)]
        : []),
    ].join("\n");
  },
});

export const sendClaimLink = createTool({
  name: "send_claim_link",
  description:
    "Get a fresh claim link for the booking page Village built for the owner, to put in your reply. Older links stop " +
    "working, so if you already sent one in this chat, point them to it instead unless they say it doesn't work or ask " +
    "for a new one. Only for an owner who has not claimed yet (get_link_check says so). Never paste a claim link " +
    "anywhere but this owner's own chat.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const denied = ownerOnly(ctx);
    if (denied) return denied;

    // The link sets the account password, so it only goes by text to the number on file.
    if (ctx.channel !== "sms") {
      return "FAILED: claim links only go by text. Tell them to text Vinny from the number on their account and ask for it there.";
    }
    const phone = await ownerPhone(ctx);
    if (!phone) return "FAILED: could not find the owner's number for this thread. No link was made.";

    const link = await requestClaimLink(ctx.tenantId, phone);
    if (isVillageCallError(link)) {
      if (link.status === 409) {
        return "FAILED: their page is already claimed. Tell them to log in to the Village app with their phone number.";
      }
      if (link.status === 429) return `FAILED: ${link.error} Tell them that in one line.`;
      if (link.status === 422) {
        return "FAILED: this number is not the one on the account, so no link was made. Tell them Avery can send it.";
      }
      if (link.status === 404) {
        return "FAILED: this account was not set up by Village, so there is nothing to claim. They log in with their phone number.";
      }
      return villageErrorText("make a claim link", link, "changed");
    }
    // A claim link sets the account password, so it only goes to the owner on file.
    if (tryNormalizePhone(link.phoneE164) !== phone) {
      return "FAILED: this number is not the one on the account, so no link can go here. Tell them Avery can send it.";
    }
    return [
      `OK: claim link (works once, until ${link.expiresAt.slice(0, 10)}): ${link.claimUrl}`,
      "Put it on its own line at the end of your reply. Tapping it lets them pick a password and takes over the page.",
    ].join("\n");
  },
});

export const textFounderTool = createTool({
  name: "text_founder",
  description:
    "Text Avery Hollis, Village's founder, for the owner. Use for three things only: (1) door_hangers, after they say " +
    "they are interested in print with their QR code (door hangers, flyers, whatever they need); (2) existing_website, " +
    "after they tell you the address of a website they already have and want Village on it; (3) payments_setup, after " +
    "they say yes to a time with Avery to set up card payments. Pass their words in details. Avery gets their business " +
    "name and number with it, and follows up with them himself.",
  parameters: z.object({
    kind: z.enum(["door_hangers", "existing_website", "payments_setup"]),
    details: z
      .string()
      .min(2)
      .max(500)
      .describe(
        "door_hangers: what print they want and anything they said about it, in their words. " +
          "existing_website: the site address. payments_setup: what they said, in their words.",
      ),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const denied = ownerOnly(ctx);
    if (denied) return denied;

    const phone = await ownerPhone(ctx);
    if (!phone) return "FAILED: could not find the owner's number for this thread. Avery was not texted.";

    const result = await textFounder({
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      ownerPhoneE164: phone,
      kind: input.kind,
      details: input.details.trim(),
    });
    const next = {
      door_hangers: "Tell them in one line that Avery has it and will be in touch.",
      existing_website: "Tell them in one line that Avery has it and will text them to set it up.",
      payments_setup: "Tell them in one line that Avery is going to reach out to set up a time.",
    }[input.kind];
    switch (result.status) {
      case "sent":
        return `OK: texted Avery. ${next}`;
      case "already_sent":
        return `OK: Avery already got this from their last message. Nothing new was sent. ${next}`;
      case "emailed":
        return `OK: the text to Avery didn't go through, so Avery got it by email. ${next}`;
      case "failed":
        return "FAILED: Avery could not be reached just now. Tell them you'll make sure Avery gets it, and do not say it was sent.";
    }
  },
});
