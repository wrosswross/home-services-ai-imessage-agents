// When one of the owner's settings stops something, say so once
// in a thread, with the day they changed it, then don't raise it again there
// for a week unless they ask. Repeating "your invites are off" on every job is
// noise; never saying it is a silent failure.

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export const SETTING_NOTICE_QUIET_MS = 7 * 24 * 60 * 60 * 1000;

export type SettingNotice = {
  /** Explain the setting in this reply (first time in a week in this thread). */
  explain: boolean;
  /** "Nov 10" when the change log says when it was turned off. */
  changedOn: string | null;
};

const factKey = (setting: string) => `setting_notice:${setting}`;

function formatDay(date: Date, timezone: string | null): string {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(timezone ? { timeZone: timezone } : {}),
  });
}

/** When the owner last turned `setting` off, from the settings change log. */
export async function settingTurnedOffAt(tenantId: string, setting: string): Promise<Date | null> {
  const rows = await prisma.settingsChangeLog.findMany({
    where: { tenantId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { createdAt: true, patch: true },
  });
  const needle = `"${setting}":false`;
  const hit = rows.find((row) => JSON.stringify(row.patch ?? {}).replace(/\s/g, "").includes(needle));
  return hit?.createdAt ?? null;
}

export async function settingBlockNotice(input: {
  tenantId: string;
  conversationId: string;
  setting: string;
  timezone?: string | null;
  now?: Date;
}): Promise<SettingNotice> {
  const now = input.now ?? new Date();
  try {
    const facts = await loadCollectedFacts(input.conversationId);
    const last = typeof facts[factKey(input.setting)] === "string" ? Date.parse(facts[factKey(input.setting)] as string) : NaN;
    if (Number.isFinite(last) && now.getTime() - last < SETTING_NOTICE_QUIET_MS) {
      return { explain: false, changedOn: null };
    }
    const changedAt = await settingTurnedOffAt(input.tenantId, input.setting);
    await mergeCollectedFacts(input.conversationId, { [factKey(input.setting)]: now.toISOString() });
    return { explain: true, changedOn: changedAt ? formatDay(changedAt, input.timezone ?? null) : null };
  } catch (err) {
    // Fail toward saying it: a repeated explanation beats a silent block.
    logger.warn("setting_notice.failed", { setting: input.setting, err: String(err) });
    return { explain: true, changedOn: null };
  }
}

/** The one line for the reply. */
export function describeSettingBlock(input: {
  notice: SettingNotice;
  settingLabel: string;
  what: string;
  /** Target wording: "Want me to send her this one?" Names the tool and flag that do it. */
  sendThisOne?: string;
}): string {
  const offer = input.sendThisOne
    ? ` Then offer to send this one anyway ("Want me to send her this one?"); on yes, ${input.sendThisOne}. Their setting stays off.`
    : ` Then offer one fix: turning ${input.settingLabel} back on (propose_settings_change).`;
  if (!input.notice.explain) {
    return (
      `Say they weren't notified in a few words. Do not explain the ${input.settingLabel} setting again; you already did in this thread this week.` +
      (input.sendThisOne ? offer : "")
    );
  }
  const when = input.notice.changedOn ? ` on ${input.notice.changedOn}` : "";
  return (
    `Explain it once, in one line, e.g. "You turned ${input.settingLabel} off${when}, so I ${input.what} without telling them."` +
    offer
  );
}
