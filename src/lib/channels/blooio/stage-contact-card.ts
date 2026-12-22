import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const BLOOIO_BASE_URL = "https://backend.blooio.com/v2/api";

/** Row that means the Blooio plan rejected name-and-photo sharing (HTTP 403). */
export const CONTACT_CARD_PLAN_BLOCKED_CHAT_ID = "__plan_blocked__";

const STATUS_STAGED = "staged";
const STATUS_PLAN_BLOCKED = "plan_blocked";

/**
 * Stage Village's name and photo on a Blooio chat so the next outbound
 * message shows the logo instead of a bare number.
 *
 * Idempotent. A 403 (plan does not include contact cards) is remembered and
 * never fails the send that follows.
 */
export async function stageBlooioContactCard(input: {
  fromPhoneE164: string;
  chatId: string;
}): Promise<void> {
  const chatId = input.chatId.trim();
  const fromPhoneE164 = input.fromPhoneE164.trim();
  if (!chatId || !fromPhoneE164) return;

  const apiKey = env.BLOOIO_API_KEY;
  if (!apiKey) return;

  try {
    const blocked = await prisma.contactCardStage.findUnique({
      where: { chatId: CONTACT_CARD_PLAN_BLOCKED_CHAT_ID },
      select: { chatId: true },
    });
    if (blocked) return;

    const existing = await prisma.contactCardStage.findUnique({
      where: { chatId },
      select: { status: true },
    });
    if (existing?.status === STATUS_STAGED) return;

    const baseUrl = env.BLOOIO_API_URL ?? BLOOIO_BASE_URL;
    const url = `${baseUrl}/chats/${encodeURIComponent(chatId)}/contact-card`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "X-From-Number": fromPhoneE164,
        },
        body: "{}",
      });
    } finally {
      clearTimeout(timeout);
    }

    if (response.ok) {
      const now = new Date();
      await prisma.contactCardStage.upsert({
        where: { chatId },
        create: { chatId, status: STATUS_STAGED, stagedAt: now },
        update: { status: STATUS_STAGED, stagedAt: now },
      });
      return;
    }

    if (response.status === 403) {
      logger.warn("blooio.contact_card_plan_blocked", { status: response.status });
      await prisma.contactCardStage.upsert({
        where: { chatId: CONTACT_CARD_PLAN_BLOCKED_CHAT_ID },
        create: {
          chatId: CONTACT_CARD_PLAN_BLOCKED_CHAT_ID,
          status: STATUS_PLAN_BLOCKED,
          stagedAt: null,
        },
        update: { status: STATUS_PLAN_BLOCKED },
      });
      return;
    }

    logger.warn("blooio.contact_card_stage_failed", { status: response.status });
  } catch (err) {
    logger.warn("blooio.contact_card_stage_error", {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
