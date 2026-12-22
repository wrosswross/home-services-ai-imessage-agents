import { z } from "zod";

import {
  RENEWAL_PICKED_HOLD_REASONS,
  RENEWAL_PRICE_MODES,
  type RenewalPickedHoldReason,
  type RenewalProposalInput,
} from "./proposal";

const MAX_PRICE_CENTS = 10_000_00;

/** The owner's choices on the review, as the sheet, the chat card link and Vinny send them. */
export const renewalProposalInputSchema = z.object({
  priceMode: z.enum(RENEWAL_PRICE_MODES).default("keep"),
  raisePercent: z.number().min(-50).max(100).optional(),
  setPrices: z
    .record(z.string().max(16), z.number().int().min(100).max(MAX_PRICE_CENTS))
    .optional(),
  holds: z.record(z.string().uuid(), z.enum(RENEWAL_PICKED_HOLD_REASONS)).optional(),
});

export type RenewalProposalRequest = z.infer<typeof renewalProposalInputSchema>;

export function toProposalInput(req: RenewalProposalRequest): RenewalProposalInput {
  return {
    priceMode: req.priceMode,
    raisePercent: req.raisePercent ?? null,
    setPrices: req.setPrices ?? null,
    holds: (req.holds ?? null) as Record<string, RenewalPickedHoldReason> | null,
  };
}

/**
 * The same choices in a URL (the chat card's "Review texts" link and the
 * sheet's own reloads): `priceMode=raise&raisePercent=5&prices=k1.8900,k2.6800
 * &holds=<agreementId>.selling`.
 */
export function proposalSearchParams(req: RenewalProposalRequest): URLSearchParams {
  const params = new URLSearchParams();
  params.set("priceMode", req.priceMode);
  if (req.raisePercent != null) params.set("raisePercent", String(req.raisePercent));
  const prices = Object.entries(req.setPrices ?? {}).map(([k, v]) => `${k}.${v}`);
  if (prices.length > 0) params.set("prices", prices.join(","));
  const holds = Object.entries(req.holds ?? {}).map(([k, v]) => `${k}.${v}`);
  if (holds.length > 0) params.set("holds", holds.join(","));
  return params;
}

function pairs(raw: string | null): Array<[string, string]> {
  if (!raw) return [];
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const dot = part.lastIndexOf(".");
      return dot > 0 ? ([part.slice(0, dot), part.slice(dot + 1)] as [string, string]) : null;
    })
    .filter((p): p is [string, string] => p !== null);
}

/** Reads `proposalSearchParams` back; invalid input fails the schema, not silently. */
export function parseProposalSearchParams(params: {
  get: (key: string) => string | null;
}): ReturnType<typeof renewalProposalInputSchema.safeParse> {
  const raise = params.get("raisePercent");
  const setPrices = Object.fromEntries(pairs(params.get("prices")).map(([k, v]) => [k, Number(v)]));
  const holds = Object.fromEntries(pairs(params.get("holds")));
  return renewalProposalInputSchema.safeParse({
    priceMode: params.get("priceMode") ?? undefined,
    ...(raise != null && raise !== "" ? { raisePercent: Number(raise) } : {}),
    ...(Object.keys(setPrices).length > 0 ? { setPrices } : {}),
    ...(Object.keys(holds).length > 0 ? { holds } : {}),
  });
}
