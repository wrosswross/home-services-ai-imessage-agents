import { z } from "zod";
import { serviceAreaSchema } from "@/records/lib/booking-page/area-change";
import {
  applyBookingPageChange,
  planBookingPageChange,
  type BookingPageChangeKind,
} from "@/records/lib/booking-page/changes";
import { weeklyHoursSchema } from "@/records/lib/booking-page/hours-change";
import { serviceChangesSchema } from "@/records/lib/booking-page/services-change";
import { getBookingPageStatus } from "@/records/lib/booking-page/status";
import { formatPhone } from "@/records/lib/format/phone";
import type { McpContext } from "@/records/lib/mcp/auth";
import {
  issuePageChangeToken,
  pageChangeDigest,
  verifyPageChangeToken,
} from "@/records/lib/mcp/page-change-confirmation";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import { absoluteUrl, requireWriteScope, withIdempotency } from "@/records/lib/mcp/write-support";

// Booking page setup and edits from Claude. Reads answer "what's missing";
// every edit is two steps like prepare_send / confirm_send: an update_* tool
// previews and returns a token, confirm_page_update saves it.

export const BOOKING_PAGE_EDIT_PATH = "/profile/basic-info";

const KIND_LABEL: Record<BookingPageChangeKind, string> = {
  services: "services",
  hours: "weekly hours",
  area: "service area",
  text: "page text",
};

/** Claude can't hand Village image bytes, so the logo goes through the app or a text to Vinny. */
export function logoHowTo(): string {
  const vinny = process.env.BLOOIO_PHONE_NUMBER?.trim();
  const text = vinny
    ? ` or text the photo to Vinny at ${formatPhone(vinny)} and say it's your logo`
    : "";
  return `Claude can't upload a logo to Village. Add it in Village at ${absoluteUrl(BOOKING_PAGE_EDIT_PATH)}${text}.`;
}

/* ------------------------------------------------------ get_booking_page_status */

export async function getBookingPageStatusTool(ctx: McpContext) {
  const status = await getBookingPageStatus(ctx.providerProfileId);
  if (!status) return mcpError("Village could not find your business profile.");
  const missingLabels = status.items.filter((i) => !i.done).map((i) => i.label.toLowerCase());
  return mcpSuccess({
    summary:
      missingLabels.length === 0
        ? "Everything on the booking page is set: logo, services with prices, service area, hours, headline and description."
        : `Missing from the booking page: ${missingLabels.join(", ")}. Walk the provider through these one at a time.`,
    bookingPageUrl: status.bookingPageUrl,
    published: status.published,
    items: status.items,
    missing: status.missing,
    ...(status.missing.includes("logo") ? { logo: logoHowTo() } : {}),
    howToFix: {
      services: "update_services",
      hours: "update_hours",
      area: "update_service_area",
      headline: "update_page_text",
      description: "update_page_text",
      logo: logoHowTo(),
    },
  });
}

/* ------------------------------------------------------------- update_* tools */

export const updateServicesInputSchema = {
  changes: serviceChangesSchema.describe(
    "What to change. add: a new service with its price. update: rename or reprice an existing one (name it by id from list_services or its current name). remove: take it off the menu.",
  ),
};

export const updateHoursInputSchema = {
  weeklyHours: weeklyHoursSchema.describe(
    "The full weekly schedule. It replaces the saved one, so include every day they work. Days left out are off.",
  ),
};

export const updateServiceAreaInputSchema = serviceAreaSchema.shape;

export const updatePageTextInputSchema = {
  headline: z
    .string()
    .max(200)
    .optional()
    .describe("Short line under the business name, up to 200 characters. Empty string clears it."),
  description: z
    .string()
    .max(1000)
    .optional()
    .describe("A few sentences about the business, up to 1000 characters. Empty string clears it."),
};

export async function preparePageChange(
  ctx: McpContext,
  kind: BookingPageChangeKind,
  input: unknown,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;

  const outcome = await planBookingPageChange(ctx.providerProfileId, { kind, input });
  if (!outcome.ok) return mcpError(outcome.error);
  if (outcome.noChange) {
    return mcpSuccess({ summary: `${outcome.lines.join(" ")} Nothing to save.`, changes: [] });
  }

  const { token, expiresAt } = issuePageChangeToken({
    providerProfileId: ctx.providerProfileId,
    kind,
    change: input,
    lines: outcome.lines,
  });
  return mcpSuccess({
    summary: `Nothing has changed yet. Show the provider these ${KIND_LABEL[kind]} changes and call confirm_page_update with the confirmationToken only after they say yes.`,
    changes: outcome.lines,
    confirmationToken: token,
    expiresAt,
  });
}

/* --------------------------------------------------------- confirm_page_update */

export const confirmPageUpdateInputSchema = {
  confirmationToken: z
    .string()
    .min(20)
    .max(16000)
    .describe("The confirmationToken from an update_* tool, after the provider approved it."),
};

export async function confirmPageUpdate(ctx: McpContext, args: { confirmationToken: string }) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;

  const verified = verifyPageChangeToken(args.confirmationToken, ctx.providerProfileId);
  if (!verified.ok) {
    return mcpError(
      verified.reason === "expired"
        ? "That preview expired (they last 10 minutes). Call the update tool again."
        : "That confirmation token isn't valid. Call the update tool again.",
    );
  }
  const { claims } = verified;

  return withIdempotency(ctx, "confirm_page_update", claims.n, async () => {
    const change = { kind: claims.k, input: claims.c };
    const current = await planBookingPageChange(ctx.providerProfileId, change);
    if (!current.ok) return mcpError(current.error);
    if (pageChangeDigest(current.lines) !== claims.h) {
      return mcpError(
        "The booking page changed since the preview. Call the update tool again and show the provider the new preview.",
      );
    }

    ctx.audit = { entityType: "provider_profile", entityId: ctx.providerProfileId };
    const saved = await applyBookingPageChange(ctx.providerProfileId, change);
    if (!saved.ok) return mcpError(saved.error);

    const status = await getBookingPageStatus(ctx.providerProfileId);
    return mcpSuccess({
      summary: `Saved to the booking page: ${saved.lines.join("; ")}.`,
      saved: saved.lines,
      bookingPageUrl: status?.bookingPageUrl ?? null,
      stillMissing: status?.missing ?? [],
    });
  });
}
