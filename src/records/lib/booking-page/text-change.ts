import { z } from "zod";
import { prisma } from "@/records/lib/prisma";
import { quoted } from "./format";
import { changeError, type BuiltChange, type ChangeError } from "./result";

// The booking page headline (storefront_headline, 200) and description
// (storefront_description, 1000). An empty string clears a field; the page
// then falls back to the business name and short bio.

export const pageTextSchema = z
  .object({
    headline: z
      .string()
      .max(200)
      .optional()
      .describe("Short line under the business name. Empty string clears it."),
    description: z
      .string()
      .max(1000)
      .optional()
      .describe("A few sentences about the business. Empty string clears it."),
  })
  .refine((v) => v.headline !== undefined || v.description !== undefined, {
    message: "Pass a headline, a description, or both.",
  });

export type PageTextInput = z.infer<typeof pageTextSchema>;

export async function buildPageTextChange(
  providerProfileId: string,
  rawInput: unknown,
): Promise<BuiltChange | ChangeError> {
  const parsed = pageTextSchema.safeParse(rawInput);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.path[0] === "headline") return changeError("Keep the headline to 200 characters.");
    if (issue?.path[0] === "description") {
      return changeError("Keep the description to 1000 characters.");
    }
    return changeError("Pass a headline, a description, or both.");
  }

  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: { storefrontHeadline: true, storefrontDescription: true },
  });
  if (!profile) return changeError("Village could not find your business profile.", 404);

  const data: { storefrontHeadline?: string | null; storefrontDescription?: string | null } = {};
  const lines: string[] = [];

  if (parsed.data.headline !== undefined) {
    const next = parsed.data.headline.trim() || null;
    if (next !== (profile.storefrontHeadline?.trim() || null)) {
      data.storefrontHeadline = next;
      lines.push(`Headline: ${quoted(profile.storefrontHeadline)} to ${quoted(next)}`);
    }
  }
  if (parsed.data.description !== undefined) {
    const next = parsed.data.description.trim() || null;
    if (next !== (profile.storefrontDescription?.trim() || null)) {
      data.storefrontDescription = next;
      lines.push(`Description: ${quoted(profile.storefrontDescription)} to ${quoted(next)}`);
    }
  }

  const noChange = lines.length === 0;
  return {
    ok: true,
    lines: noChange ? ["Your page text already matches this."] : lines,
    noChange,
    write: async () => {
      await prisma.providerProfile.update({ where: { id: providerProfileId }, data });
    },
  };
}
