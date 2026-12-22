// Shared confirm flow for booking page edits over text. Same contract as
// propose_settings_change (confirmed=false previews, confirmed=true saves),
// with two guards so confirmed=true is not the model's word alone:
// - Village's preview token is kept in this chat's facts and is the only way
//   to save. The save writes what the token holds, not the model's input.
// - The save is refused until the owner has sent a message after the preview,
//   so a preview and its save can't happen in one agent turn.

import {
  clearPendingConfirm,
  loadPendingConfirm,
  ownerRepliedSince,
  SAME_TURN_REFUSAL,
  savePendingConfirm,
} from "@/lib/confirm/owner-confirmation";
import type { Ctx } from "@/lib/resolver";
import {
  applyBookingPageChange,
  isVillageCallError,
  planBookingPageChange,
  type BookingPageChangeKind,
} from "@/lib/village/booking-page-client";

import { villageErrorText } from "./village-error-text";

/** Only the owner, in their own DM with Vinny, may edit the booking page. */
export function bookingPageAccessError(ctx: Ctx): string | null {
  if (ctx.mode === "provider_dm" && ctx.role === "provider") return null;
  return "Only the business owner can change the booking page, from their own chat with Vinny.";
}

export const pendingKey = (kind: BookingPageChangeKind) => `pending_booking_page_${kind}`;

type PendingChange = { confirmToken: string; lines: string[] };

const bulletList = (lines: string[]) => lines.map((line) => `- ${line}`);

async function preview(ctx: Ctx, kind: BookingPageChangeKind, input: unknown): Promise<string> {
  const plan = await planBookingPageChange({ providerProfileId: ctx.tenantId, kind, input });
  if (isVillageCallError(plan)) return villageErrorText("do that", plan, "changed");
  if (plan.noChange || !plan.confirmToken) {
    await clearPendingConfirm(ctx.conversationId, pendingKey(kind));
    return [...bulletList(plan.lines), "Nothing to change. Nothing was written."].join("\n");
  }
  await savePendingConfirm<PendingChange>(ctx.conversationId, pendingKey(kind), {
    issuedAt: plan.issuedAt ?? Date.now(),
    data: { confirmToken: plan.confirmToken, lines: plan.lines },
  });
  return [
    "Proposed booking page change (nothing saved yet):",
    ...bulletList(plan.lines),
    "",
    "Read these back to the provider in plain words and wait for their answer. After they say yes, call this tool again with confirmed=true. It saves exactly this preview.",
  ].join("\n");
}

async function save(ctx: Ctx, kind: BookingPageChangeKind): Promise<string> {
  const pending = await loadPendingConfirm<PendingChange>(ctx.conversationId, pendingKey(kind));
  if (!pending) {
    return "There's no preview waiting for this. Call with confirmed=false first and show it to the provider.";
  }
  if (!(await ownerRepliedSince(ctx, pending.issuedAt))) return SAME_TURN_REFUSAL;

  const result = await applyBookingPageChange({
    providerProfileId: ctx.tenantId,
    confirmToken: pending.data.confirmToken,
  });
  // Used or stale either way; a new change needs a new preview.
  await clearPendingConfirm(ctx.conversationId, pendingKey(kind));
  if (isVillageCallError(result)) {
    return villageErrorText("save", result, "changed");
  }
  return ["OK: Booking page updated.", ...bulletList(result.lines)].join("\n");
}

export async function runPageChange(
  ctx: Ctx,
  kind: BookingPageChangeKind,
  input: unknown,
  confirmed: boolean,
): Promise<string> {
  const denied = bookingPageAccessError(ctx);
  if (denied) return denied;
  return confirmed ? save(ctx, kind) : preview(ctx, kind, input);
}

/**
 * Hours keep their old no-confirm behavior: preview and save in one call.
 * The save still goes through Village's token, so it is checked against
 * the data the preview was built from.
 */
export async function saveHoursNow(ctx: Ctx, input: unknown): Promise<string> {
  const denied = bookingPageAccessError(ctx);
  if (denied) return denied;
  const plan = await planBookingPageChange({ providerProfileId: ctx.tenantId, kind: "hours", input });
  if (isVillageCallError(plan)) return villageErrorText("save the hours", plan, "changed");
  if (plan.noChange || !plan.confirmToken) return "Hours already saved. Nothing changed.";
  const result = await applyBookingPageChange({
    providerProfileId: ctx.tenantId,
    confirmToken: plan.confirmToken,
  });
  if (isVillageCallError(result)) {
    return villageErrorText("save the hours", result, "changed");
  }
  return ["Saved hours:", ...bulletList(result.lines)].join("\n");
}
