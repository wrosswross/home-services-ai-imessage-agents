import { z } from "zod";
import { ACCEPTED_PHOTO_MIMES } from "@/records/lib/validations/common";
import {
  PORTFOLIO_CLIPS_MAX,
  PORTFOLIO_VIDEO_MAX_DURATION_SECONDS,
  type PortfolioMediaKind,
} from "@/records/lib/portfolio/video-constants";
export { ACCEPTED_PHOTO_MIMES };
export { PORTFOLIO_CLIPS_MAX };

export const PORTFOLIO_PHOTOS_MAX = 20;

export const PORTFOLIO_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

export const PORTFOLIO_CAPTION_MAX = 150;

export const createPortfolioPhotoSchema = z.object({
  caption: z
    .string()
    .max(PORTFOLIO_CAPTION_MAX, `Caption must be ${PORTFOLIO_CAPTION_MAX} characters or less`)
    .nullable()
    .optional(),
  serviceCategoryId: z.string().uuid().nullable().optional(),
});

export const updatePortfolioPhotoSchema = z.object({
  caption: z
    .string()
    .max(PORTFOLIO_CAPTION_MAX, `Caption must be ${PORTFOLIO_CAPTION_MAX} characters or less`)
    .nullable()
    .optional(),
  sortOrder: z.number().int().min(0).optional(),
  serviceCategoryId: z.string().uuid().nullable().optional(),
});

export type CreatePortfolioPhotoInput = z.infer<typeof createPortfolioPhotoSchema>;
export type UpdatePortfolioPhotoInput = z.infer<typeof updatePortfolioPhotoSchema>;

export function validatePortfolioPhoto(file: File): string | null {
  if (file.size > PORTFOLIO_PHOTO_MAX_BYTES) {
    return "Photo must be 10MB or less";
  }
  if (!ACCEPTED_PHOTO_MIMES.includes(file.type as (typeof ACCEPTED_PHOTO_MIMES)[number])) {
    return "Only JPEG and PNG photos are accepted";
  }
  return null;
}

export const PORTFOLIO_PROJECT_NAME_MAX = 150;
export const PORTFOLIO_PROJECT_DESCRIPTION_MAX = 1000;

const mediaKindSchema = z.enum(["before_after", "clip"]);

const storageKeySchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[a-zA-Z0-9/_.-]+$/, "Invalid storage key");

export const createPortfolioProjectSchema = z
  .object({
    name: z.string().min(1).max(PORTFOLIO_PROJECT_NAME_MAX),
    description: z.string().max(PORTFOLIO_PROJECT_DESCRIPTION_MAX).optional().nullable(),
    serviceCategoryId: z.string().uuid().optional().nullable(),
    providerServiceId: z.string().uuid().optional().nullable(),
    mediaKind: mediaKindSchema.optional().default("before_after"),
    beforePhotoUrl: z.string().url().optional().nullable(),
    afterPhotoUrl: z.string().url().optional().nullable(),
    videoFileKey: storageKeySchema.optional().nullable(),
    posterFileKey: storageKeySchema.optional().nullable(),
    durationSeconds: z.number().int().positive().optional().nullable(),
    isPublic: z.boolean().optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .superRefine((data, ctx) => {
    const kind = (data.mediaKind ?? "before_after") as PortfolioMediaKind;
    if (kind === "clip") {
      if (!data.videoFileKey) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "videoFileKey is required for clips",
          path: ["videoFileKey"],
        });
      }
      if (!data.posterFileKey) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "posterFileKey is required for clips",
          path: ["posterFileKey"],
        });
      }
      if (
        data.durationSeconds == null ||
        data.durationSeconds < 1 ||
        data.durationSeconds > PORTFOLIO_VIDEO_MAX_DURATION_SECONDS
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `durationSeconds is required and must be between 1 and ${PORTFOLIO_VIDEO_MAX_DURATION_SECONDS}`,
          path: ["durationSeconds"],
        });
      }
    } else {
      if (!data.beforePhotoUrl && !data.afterPhotoUrl) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "At least one photo is required",
          path: ["beforePhotoUrl"],
        });
      }
    }
  });

export const updatePortfolioProjectSchema = z.object({
  name: z.string().min(1).max(PORTFOLIO_PROJECT_NAME_MAX).optional(),
  description: z.string().max(PORTFOLIO_PROJECT_DESCRIPTION_MAX).optional().nullable(),
  serviceCategoryId: z.string().uuid().optional().nullable(),
  providerServiceId: z.string().uuid().optional().nullable(),
  beforePhotoUrl: z.string().url().optional().nullable(),
  afterPhotoUrl: z.string().url().optional().nullable(),
  videoFileKey: storageKeySchema.optional().nullable(),
  posterFileKey: storageKeySchema.optional().nullable(),
  durationSeconds: z
    .number()
    .int()
    .min(1)
    .max(PORTFOLIO_VIDEO_MAX_DURATION_SECONDS)
    .optional()
    .nullable(),
  isPublic: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

export type CreatePortfolioProjectInput = z.infer<typeof createPortfolioProjectSchema>;
export type UpdatePortfolioProjectInput = z.infer<typeof updatePortfolioProjectSchema>;
