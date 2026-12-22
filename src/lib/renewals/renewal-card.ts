// The chat card for next season's renewals ("Started from
// chat"): plans, expected total, each type's price change, and who Vinny left
// out with one question. "Review texts" opens Village's review sheet with
// the same choices; "Change prices" asks Vinny in the owner's words.

import type { RenewalCard, RenewalReview } from "@/lib/tools/shared/card-payload";
import { card } from "@/lib/tools/shared/card";

import type { VillageRenewalPreview } from "./village-renewals";

const MAX_ROWS = 6;

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/** "I left out Dana and Greg, who owe money, and Paul, who's selling." */
export function leftOutSentence(heldBack: VillageRenewalPreview["heldBack"]): string | null {
  if (heldBack.length === 0) return null;
  const by = (reason: string) => heldBack.filter((h) => h.reason === reason).map((h) => firstName(h.customerName));
  const parts: string[] = [];
  const owes = by("owes_money");
  if (owes.length) parts.push(`${joinNames(owes)}, who ${owes.length === 1 ? "owes" : "owe"} money`);
  const selling = by("selling");
  if (selling.length) {
    parts.push(`${joinNames(selling)}, who${selling.length === 1 ? "'s" : " are"} selling`);
  }
  const owner = by("owner");
  if (owner.length) parts.push(`${joinNames(owner)}, as you asked`);
  const noPhone = by("no_phone");
  if (noPhone.length) parts.push(`${joinNames(noPhone)}, with no phone number on file`);
  return `I left out ${parts.join(", and ")}.`;
}

export function buildRenewalCard(preview: VillageRenewalPreview, review: RenewalReview): RenewalCard | null {
  const leftOut = leftOutSentence(preview.heldBack);
  const ask = preview.planCount > 0 ? "Want me to send the texts?" : null;
  const note = [leftOut, ask].filter(Boolean).join(" ") || undefined;
  return card("renewal", {
    title: preview.seasonYear ? `${preview.seasonYear} renewals` : "Next season's renewals",
    planCount: preview.planCount,
    totalCents: preview.totalCents,
    rows: preview.groups.slice(0, MAX_ROWS).map((g) => ({
      title: g.title,
      count: g.count,
      oldPriceCents: g.oldPriceCents,
      newPriceCents: g.newPriceCents,
    })),
    ...(note ? { note } : {}),
    review,
    quickReply: { label: "Change prices", prompt: "I want to change the renewal prices." },
  });
}
