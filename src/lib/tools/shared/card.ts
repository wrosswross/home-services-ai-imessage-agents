import { logger } from "@/lib/logger";
import {
  CardPayloadSchema,
  type CardKind,
  type CardOf,
} from "@/lib/tools/shared/card-payload";

/** Everything a card of kind K carries except `v` and `kind`, which `card()` sets. */
export type CardBody<K extends CardKind> = Omit<CardOf<K>, "v" | "kind">;

/**
 * Build a v1 chat card and validate it against the shared contract.
 *
 * Returns null on an invalid card (and logs why) instead of throwing: the tool
 * still answers in text, and the app shows no card rather than a broken one.
 * Pass the result straight to `toolResultWithUi`, which drops a null card.
 */
export function card<K extends CardKind>(
  kind: K,
  body: CardBody<K>,
): CardOf<K> | null {
  const parsed = CardPayloadSchema.safeParse({ ...body, v: 1, kind });
  if (!parsed.success) {
    logger.warn("card.invalid", {
      kind,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
    return null;
  }
  // The union parsed with this `kind`, so the member is CardOf<K>.
  return parsed.data as CardOf<K>;
}
