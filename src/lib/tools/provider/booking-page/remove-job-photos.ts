// Corrections track: take a before/after card off the public booking page.
// The page is public, so the owner sees which card first and says yes; Village
// hides it (it can be turned back on in the app).

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import {
  clearPendingConfirm,
  loadPendingConfirm,
  ownerRepliedSince,
  SAME_TURN_REFUSAL,
  savePendingConfirm,
} from "@/lib/confirm/owner-confirmation";
import { requireCtx } from "@/lib/context";
import { findLivePhotoCards, type LivePhotoCard } from "@/lib/provider/correction-targets";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import { recordsEditKey, removeJobPhotos as removeVillageJobPhotos } from "@/lib/village/records-client";

import { bookingPageAccessError } from "./run-page-change";

const PENDING_KEY = "pending_booking_page_remove_photos";
const PREVIEW_MAX_AGE_MS = 30 * 60 * 1000;

type Pending = { projectId: string; name: string };

const describeCard = (c: LivePhotoCard): string =>
  `"${c.name}"${c.description ? ` (${c.description.slice(0, 60)})` : ""}, added ${c.createdAt.toISOString().slice(0, 10)} (projectId ${c.id})`;

export const removeJobPhotos = createTool({
  name: "remove_job_photos",
  description:
    "Take job photos (a before/after card) off the booking page, e.g. \"take down the gutter photos\" or \"remove the last pics I added\". " +
    "First call shows the owner which card; call again with confirmed=true and the same projectId only after they say yes. " +
    "The card is hidden, not deleted, so it can be turned back on in the app.",
  parameters: z.object({
    hint: z.string().optional().describe("Words from the card's title or what the job was; omit for the most recent card"),
    projectId: z.string().optional().describe("From an earlier preview or ASK FIRST list"),
    confirmed: z.boolean().optional().default(false).describe("Set true ONLY after the owner said yes to the preview."),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    const denied = bookingPageAccessError(ctx);
    if (denied) return denied;

    if (input.confirmed === true) {
      const pending = await loadPendingConfirm<Pending>(ctx.conversationId, PENDING_KEY);
      if (!pending) return "There's no photo removal waiting. Call remove_job_photos without confirmed first.";
      if (Date.now() - pending.issuedAt > PREVIEW_MAX_AGE_MS) {
        await clearPendingConfirm(ctx.conversationId, PENDING_KEY);
        return "That preview is too old. Nothing was removed. Call remove_job_photos without confirmed to show the card again, and ask them.";
      }
      if (input.projectId && input.projectId !== pending.data.projectId) {
        await clearPendingConfirm(ctx.conversationId, PENDING_KEY);
        return "Not removed: that isn't the card the owner was shown. Preview the one they mean and wait for their yes.";
      }
      if (!(await ownerRepliedSince(ctx, pending.issuedAt))) return SAME_TURN_REFUSAL;
      await clearPendingConfirm(ctx.conversationId, PENDING_KEY);

      const res = await removeVillageJobPhotos(ctx.tenantId, pending.data.projectId, recordsEditKey("job_photos.remove"));
      if (!res.ok) {
        return formatRecordResult({
          ok: false,
          summary: `"${pending.data.name}" was not taken down: ${res.error}`,
          record: null,
          customerNotified: null,
        });
      }
      return formatRecordResult({
        ok: true,
        summary: res.removed
          ? `Took "${res.name || pending.data.name}" off the booking page.`
          : `"${res.name || pending.data.name}" was already off the booking page.`,
        record: { projectId: pending.data.projectId, removed: res.removed },
        customerNotified: null,
        next: "Confirm in one line. Mention they can turn it back on in the app if they change their mind.",
      });
    }

    // A new preview replaces any earlier one, so an old yes can't remove the wrong card.
    await clearPendingConfirm(ctx.conversationId, PENDING_KEY);
    const cards = await findLivePhotoCards(ctx.tenantId, { id: input.projectId, hint: input.hint });
    if (cards.length === 0) {
      return input.hint || input.projectId
        ? "No job photos like that are on the booking page now. Nothing was removed. Ask which ones they mean."
        : "There are no job photos on the booking page. Nothing was removed.";
    }
    // With no hint the newest card is meant ("the last pics I added").
    const pick = cards.length === 1 || (!input.hint && !input.projectId) ? cards[0]! : null;
    if (!pick) {
      return `ASK FIRST: nothing was removed. More than one card matches: ${cards.map(describeCard).join("; ")}. Ask which one, then call again with its projectId.`;
    }
    await savePendingConfirm<Pending>(ctx.conversationId, PENDING_KEY, {
      issuedAt: Date.now(),
      data: { projectId: pick.id, name: pick.name },
    });
    return (
      `Preview (nothing removed yet): take this card off the booking page?\n- ${describeCard(pick)}\n` +
      "Read the card's title back and ask them to confirm. Call remove_job_photos with confirmed=true and this projectId only after they say yes."
    );
  },
});
