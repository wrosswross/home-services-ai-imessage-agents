import { z } from "zod";

import { PICKER_TARGETS } from "@/records/lib/meta/connect/picker-targets";

/** One fix, as the picker and comms send it. */
export const formFixChangeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("question"),
    key: z.string().trim().min(1).max(200),
    target: z.enum(PICKER_TARGETS),
  }),
  z.object({
    kind: z.literal("answer"),
    answer: z.string().trim().min(1).max(200),
    serviceId: z.string().uuid().nullable(),
  }),
]);

export const formFixBodySchema = z.object({
  formId: z.string().trim().min(1).max(64),
  change: formFixChangeSchema,
});
