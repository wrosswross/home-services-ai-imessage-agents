import { z } from "zod";
import {
  INTAKE_QUESTION_TYPES,
  validateIntakeConfigForType,
  validateTagOnAnswerForType,
} from "@/records/lib/services/intake-questions";

export const intakeQuestionTypeEnum = z.enum(INTAKE_QUESTION_TYPES);

export type IntakeQuestionTypeInput = z.infer<typeof intakeQuestionTypeEnum>;

// Loosely-typed bags; per-type shape and limits are enforced by the shared
// validators via superRefine below, not by the zod shape itself.
const configSchema = z.record(z.string(), z.unknown());
const tagOnAnswerSchema = z.record(z.string(), z.unknown());

// Auto-derived from `label` in the route when omitted; this only validates a
// caller-provided key.
const questionKeySchema = z
  .string()
  .max(60, "Key must be 60 characters or less")
  .regex(
    /^[a-z0-9_-]+$/,
    "Key can only contain lowercase letters, numbers, hyphens, and underscores",
  );

const labelSchema = z
  .string()
  .min(1, "Question is required")
  .max(200, "Question must be 200 characters or less");

export const createIntakeQuestionSchema = z
  .object({
    key: questionKeySchema.optional(),
    label: labelSchema,
    type: intakeQuestionTypeEnum,
    config: configSchema.default({}),
    tagOnAnswer: tagOnAnswerSchema.default({}),
    isRequired: z.boolean().default(false),
    sortOrder: z.number().int().min(0).optional(),
  })
  .superRefine((data, ctx) => {
    const config = validateIntakeConfigForType(data.type, data.config);
    if (!config.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: config.error, path: ["config"] });
    }
    const tags = validateTagOnAnswerForType(data.type, data.tagOnAnswer);
    if (!tags.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: tags.error, path: ["tagOnAnswer"] });
    }
  });

export type CreateIntakeQuestionInput = z.infer<typeof createIntakeQuestionSchema>;

// `type` is immutable after creation; deliberately omitted. The route rejects
// any body containing a `type` key before this parses, matching the
// customer-field definition routes.
export const updateIntakeQuestionSchema = z.object({
  label: labelSchema.optional(),
  config: configSchema.optional(),
  tagOnAnswer: tagOnAnswerSchema.optional(),
  isRequired: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
  isArchived: z.boolean().optional(),
});

export type UpdateIntakeQuestionInput = z.infer<typeof updateIntakeQuestionSchema>;

export const reorderIntakeQuestionsSchema = z.object({
  orderedIds: z.array(z.string().uuid("Each id must be a UUID")).min(1, "orderedIds is required"),
});

export type ReorderIntakeQuestionsInput = z.infer<typeof reorderIntakeQuestionsSchema>;

/**
 * Customer-submitted answers, keyed by question key. Values are validated
 * against the service's definitions by `validateIntakeAnswers`; this only
 * proves the envelope is a flat map of primitives.
 */
export const intakeAnswersSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);

export type IntakeAnswersInput = z.infer<typeof intakeAnswersSchema>;
