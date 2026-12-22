import { createHash } from "node:crypto";

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { resolveAttachmentUrl } from "@/lib/channels/agentmail/resolve-attachment";
import {
  clearPendingConfirm,
  loadPendingConfirm,
  ownerRepliedSince,
  SAME_TURN_REFUSAL,
  savePendingConfirm,
} from "@/lib/confirm/owner-confirmation";
import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";
import { appNavPath } from "@/lib/village/app-nav";
import {
  addBookingPageJobPhotos,
  isVillageCallError,
  type JobPhotoSlot,
} from "@/lib/village/booking-page-client";

import { downloadPhoto, MAX_SEND_BYTES } from "./download-photo";
import { findLatestSentPhotos, findSentPhoto, type SentPhoto } from "./owner-photo";
import { bookingPageAccessError } from "./run-page-change";
import { villageErrorText } from "./village-error-text";

// Job photos on the public booking page: a before and after, or one photo of
// finished work. Village owns the bucket and the portfolio record; this tool
// only decides WHICH photos (ones this owner texted here), reads the choice
// back, and sends the bytes after the owner says yes.

const PENDING_KEY = "pending_booking_page_job_photos";
const CAPTION_MAX = 150;
/** A yes that arrives later than this is for a preview nobody remembers. */
const PREVIEW_MAX_AGE_MS = 30 * 60 * 1000;

type Pending = { before: SentPhoto | null; after: SentPhoto | null; caption: string | null };

const cleanUrl = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/**
 * "the first photo they sent" / "the second photo they sent", by when each
 * arrived. Null when the two can't be told apart, so the preview never
 * states an order it does not know.
 */
function describeInOrder(before: SentPhoto, after: SentPhoto): [string, string] | null {
  if (before.sentAt === after.sentAt && before.position === after.position) return null;
  const beforeIsEarlier =
    before.sentAt !== after.sentAt ? before.sentAt < after.sentAt : before.position < after.position;
  return beforeIsEarlier
    ? ["the first photo they sent", "the second photo they sent"]
    : ["the second photo they sent", "the first photo they sent"];
}

/** When a photo was sent and the words with it, so the owner can tell which photo is meant. */
function sentDetail(photo: SentPhoto): string {
  const minutes = Math.max(0, Math.round((Date.now() - photo.sentAt) / 60_000));
  const ago =
    minutes < 2
      ? "just now"
      : minutes < 90
        ? `${minutes} minutes ago`
        : minutes < 36 * 60
          ? `${Math.round(minutes / 60)} hours ago`
          : `${Math.round(minutes / (24 * 60))} days ago`;
  const words = (photo.messageBody ?? "")
    .replace(/\[(?:image|document|attachment):[^\]]*\](?:\s*\([^)]*\))?/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return words ? `sent ${ago} with the words "${words}"` : `sent ${ago} with no words`;
}

function previewText(pending: Pending): string {
  const title = pending.caption
    ? `- Title on the card: "${pending.caption}"`
    : pending.before && pending.after
      ? '- Title on the card: none given, so it will read "Before and after"'
      : '- Title on the card: none given, so it will read "Recent job"';

  if (pending.before && pending.after) {
    const [beforeWords, afterWords] = describeInOrder(pending.before, pending.after) ?? [
      "one of the two photos",
      "the other photo",
    ];
    return [
      "Nothing saved yet. Proposed for the portfolio on their booking page, where anyone can see it:",
      `- Before: ${beforeWords} (${sentDetail(pending.before)})`,
      `- After: ${afterWords} (${sentDetail(pending.after)})`,
      title,
      "",
      "You can't see the photos, so ask them to check the order. Say which photo you have as the before and which as the after, and that they'll show on their booking page. If either was sent a while ago or with words about something else (a receipt, a customer note), say so and ask if that is really the one. End your reply there.",
      "If they say it's the other way around, call add_job_photos again with before and after swapped. Call with confirmed=true only after they say yes.",
    ].join("\n");
  }
  return [
    "Nothing saved yet. Proposed for the portfolio on their booking page, where anyone can see it:",
    `- One photo, shown on its own (no before and after slider): the photo ${sentDetail((pending.after ?? pending.before)!)}`,
    title,
    "",
    "Ask: 'Add this photo to your booking page?' End your reply there. If they meant it as half of a before and after, ask for the other photo instead.",
    "Call add_job_photos with confirmed=true only after they say yes.",
  ].join("\n");
}

/** Names these exact photos and title, so a retry never adds a second card. */
const photosKey = (pending: Pending) =>
  createHash("sha256")
    .update(
      `${pending.before?.storageUrl ?? ""}|${pending.after?.storageUrl ?? ""}|${pending.caption ?? ""}`,
    )
    .digest("hex");

async function fetchPhoto(
  ctx: Ctx,
  photo: SentPhoto,
  maxSendBytes: number,
): Promise<{ base64: string; fileName: string } | string> {
  let bytes: Buffer | string;
  try {
    bytes = await downloadPhoto(await resolveAttachmentUrl(photo.storageUrl), {
      maxSendBytes,
      jobPhoto: true,
    });
  } catch (err) {
    logger.warn("add_job_photos.fetch_failed", { tenantId: ctx.tenantId, err: String(err) });
    return "Couldn't download that photo. Ask them to send it again.";
  }
  if (typeof bytes === "string") return bytes;
  return { base64: bytes.toString("base64"), fileName: photo.filename.slice(0, 120) };
}

async function save(ctx: Ctx, pending: Pending): Promise<string> {
  const slots: Array<[JobPhotoSlot, SentPhoto]> = [];
  if (pending.before) slots.push(["before", pending.before]);
  if (pending.after) slots.push(["after", pending.after]);
  // Both photos travel in one signed request, so each gets half the budget.
  const maxSendBytes = Math.floor(MAX_SEND_BYTES / slots.length);

  const uploads: Partial<Record<JobPhotoSlot, { base64: string; fileName: string }>> = {};
  for (const [slot, photo] of slots) {
    const fetched = await fetchPhoto(ctx, photo, maxSendBytes);
    if (typeof fetched === "string") {
      return `${slots.length === 2 ? `The ${slot} photo: ` : ""}${fetched} Nothing was added to the page.`;
    }
    uploads[slot] = fetched;
  }

  const result = await addBookingPageJobPhotos({
    providerProfileId: ctx.tenantId,
    before: uploads.before ?? null,
    after: uploads.after ?? null,
    caption: pending.caption,
    idempotencyKey: photosKey(pending),
  });
  if (isVillageCallError(result)) {
    // These two are not "nothing was saved": Village may be mid-save or may
    // have finished after we stopped waiting.
    if (result.status === 409 || result.status === 502) {
      return "Not confirmed: Village is still saving those photos or didn't answer in time, so they may or may not be on the page yet. Don't say they were added and don't say they failed. Ask them to check their booking page in a minute, and offer to try again if they aren't there.";
    }
    return villageErrorText("add the photos", result, "saved");
  }

  const what =
    result.photos.length === 2 && pending.before && pending.after
      ? `Before and after (before: ${describeInOrder(pending.before, pending.after)?.[0] ?? "as previewed"})`
      : "Photo";
  const where =
    result.published && result.bookingPageUrl
      ? `It shows in the portfolio on their booking page: ${result.bookingPageUrl}`
      : "Their booking page isn't published yet, so customers will see it once it is.";
  return [
    `OK: ${what} added to their booking page as "${result.name}".`,
    where,
    `They can rename it, tag a service, or remove it in the Village app under ${appNavPath("bookingPagePortfolio")}.`,
  ].join(" ");
}

export const addJobPhotos = createTool({
  name: "add_job_photos",
  description:
    "Put job photos the provider texted on their public booking page, in the portfolio: a before and after pair, or one photo of finished work. " +
    "Pass the [image: <url>] URLs from their messages as before and after (for one photo, pass it as after). " +
    "Omit both to use the photo or two photos in their latest message. " +
    "The first call saves nothing: it tells you which photo is the before and which is the after so you can ask them. " +
    "After they say yes, call again with confirmed=true (it saves exactly what was previewed; to change the photos or their order, preview again). " +
    "Only for photos of their own work that they asked to show on the page. Never for a logo (set_logo), a receipt, or a photo a customer sent.",
  parameters: z.object({
    before: z
      .string()
      .optional()
      .describe("The [image: <url>] URL of the BEFORE photo. Omit for a single photo."),
    after: z
      .string()
      .optional()
      .describe("The [image: <url>] URL of the AFTER photo, or of the single job photo."),
    caption: z
      .string()
      .max(400)
      .optional()
      .describe(
        "Short title for the card, in their words (e.g. 'Driveway wash in Decatur'). Leave out customer names and street addresses: the page is public. Omit if they gave none.",
      ),
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true ONLY after the provider said yes to the preview."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const denied = bookingPageAccessError(ctx);
    if (denied) return denied;

    if (input.confirmed === true) {
      const pending = await loadPendingConfirm<Pending>(ctx.conversationId, PENDING_KEY);
      if (!pending) {
        return "There's no photo preview waiting. Call add_job_photos without confirmed first.";
      }
      if (Date.now() - pending.issuedAt > PREVIEW_MAX_AGE_MS) {
        await clearPendingConfirm(ctx.conversationId, PENDING_KEY);
        return "That photo preview is too old to save. Nothing was saved. Call add_job_photos without confirmed to preview again, and ask them.";
      }
      // A confirm that names photos must name the previewed ones, in the
      // previewed slots. Otherwise "other way around, go ahead" would save
      // the order the owner just rejected and report OK.
      const wantBefore = cleanUrl(input.before);
      const wantAfter = cleanUrl(input.after);
      if (wantBefore || wantAfter) {
        const had = pending.data;
        const single = !had.before || !had.after;
        const same = single
          ? !(wantBefore && wantAfter) &&
            (wantBefore ?? wantAfter) === (had.after ?? had.before)?.storageUrl
          : wantBefore === had.before?.storageUrl && wantAfter === had.after?.storageUrl;
        if (!same) {
          await clearPendingConfirm(ctx.conversationId, PENDING_KEY);
          return "Not saved: those aren't the photos, or the order, the provider was shown. Call add_job_photos without confirmed to preview this version, read it back, and wait for their yes.";
        }
      }
      if (!(await ownerRepliedSince(ctx, pending.issuedAt))) return SAME_TURN_REFUSAL;
      // Used either way; another try needs a new preview.
      await clearPendingConfirm(ctx.conversationId, PENDING_KEY);
      return save(ctx, pending.data);
    }

    // A new attempt replaces any earlier preview, even if this one is
    // refused below, so an old pair can never be saved by a later yes.
    await clearPendingConfirm(ctx.conversationId, PENDING_KEY);

    const beforeUrl = cleanUrl(input.before);
    const afterUrl = cleanUrl(input.after);
    let before: SentPhoto | null = null;
    let after: SentPhoto | null = null;

    if (!beforeUrl && !afterUrl) {
      const latest = await findLatestSentPhotos(ctx, 3);
      if (latest.length === 0) {
        return "There's no recent photo from them. Ask them to text the photos they want on their page.";
      }
      if (latest.length > 2) {
        return "They sent more than two photos. Ask which one is the before and which is the after, then call add_job_photos with those two [image: <url>] URLs. Nothing was saved.";
      }
      [before, after] = latest.length === 2 ? [latest[0]!, latest[1]!] : [null, latest[0]!];
    } else {
      if (beforeUrl && afterUrl && beforeUrl === afterUrl) {
        return "Before and after are the same photo. Ask which photo is which, or pass just one. Nothing was saved.";
      }
      const [foundBefore, foundAfter] = await Promise.all([
        beforeUrl ? findSentPhoto(ctx, beforeUrl) : null,
        afterUrl ? findSentPhoto(ctx, afterUrl) : null,
      ]);
      if ((beforeUrl && !foundBefore) || (afterUrl && !foundAfter)) {
        return "I can only use photos they texted in this chat, and one of those isn't here. Ask them to text the photos again. Nothing was saved.";
      }
      // One photo is a single job photo whichever slot it came in.
      [before, after] = foundBefore && foundAfter ? [foundBefore, foundAfter] : [null, foundAfter ?? foundBefore];
    }

    // Nobody here can see the photos, so a pair is only offered when the
    // preview can say which one was sent first. Otherwise the owner could say
    // yes to an order that is really the other way around.
    if (before && after && !describeInOrder(before, after)) {
      return "Village can't tell which of those two photos was sent first, so it can't say which is the before. Ask them to text the before photo on its own, then the after photo. Nothing was saved.";
    }

    const caption = input.caption?.replace(/\s+/g, " ").trim().slice(0, CAPTION_MAX) || null;
    const pending: Pending = { before, after, caption };
    await savePendingConfirm<Pending>(ctx.conversationId, PENDING_KEY, {
      issuedAt: Date.now(),
      data: pending,
    });
    return previewText(pending);
  },
});
