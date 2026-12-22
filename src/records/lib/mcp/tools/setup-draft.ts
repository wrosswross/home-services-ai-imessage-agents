import { z } from "zod";
import type { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { checkMcpRateLimit } from "@/records/lib/mcp/rate-limit";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import { absoluteUrl } from "@/records/lib/mcp/write-support";
import {
  saveBusinessSetupInputSchema,
  weeklyHoursError,
} from "@/records/lib/mcp/tools/save-business-setup";

// Open (no sign-in) intake tool: holds what a pro told the assistant until they
// verify their phone in the connect window, where the account is created from
// it. Nothing is sent and no account exists yet, so it is safe to call before
// sign-in; the phone only becomes an account after that phone verifies a code.

export const SETUP_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const DRAFTS_PER_PHONE_PER_HOUR = 10;

const { requestId: _requestId, ...setupFields } = saveBusinessSetupInputSchema;

export const saveSetupDraftInputSchema = {
  ...setupFields,
  businessName: z.string().trim().min(1).max(150),
  phone: z.string().max(20).describe("The pro's cell number. Village texts a sign-in code to it."),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(255).describe("Email for the Village account."),
};

const schema = z.object(saveSetupDraftInputSchema);
export type SaveSetupDraftInput = z.infer<typeof schema>;

/** The setup answers kept on the draft (identity fields live in their own columns). */
export type DraftAnswers = Omit<SaveSetupDraftInput, "firstName" | "lastName" | "email">;

export async function saveSetupDraft(rawArgs: SaveSetupDraftInput) {
  const parsed = schema.safeParse(rawArgs);
  if (!parsed.success) {
    return mcpError(parsed.error.issues[0]?.message ?? "Some answers look incomplete.");
  }
  const args = parsed.data;

  const phone = tryNormalizePhoneStrict(args.phone);
  if (!phone) return mcpError("That phone number doesn't look valid. Check it and try again.");
  if (args.weeklyHours?.length) {
    const bad = weeklyHoursError(args.weeklyHours);
    if (bad) return mcpError(bad);
  }

  const limited = await checkMcpRateLimit(
    `intake-draft:${phone}`,
    DRAFTS_PER_PHONE_PER_HOUR,
    60 * 60 * 1000,
  );
  if (!limited.ok) {
    return mcpError(
      `Too many tries for this number. Try again in ${limited.retryAfterSec} seconds.`,
    );
  }

  const { firstName, lastName, email, ...rest } = args;
  const answers: DraftAnswers = { ...rest, phone };

  // One open draft per phone: the latest answers win.
  await prisma.$transaction([
    prisma.mcpSetupDraft.deleteMany({ where: { phoneE164: phone, claimedAt: null } }),
    prisma.mcpSetupDraft.create({
      data: {
        phoneE164: phone,
        email: email.toLowerCase(),
        firstName,
        lastName,
        businessName: args.businessName,
        answers: answers as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + SETUP_DRAFT_TTL_MS),
      },
    }),
  ]);

  return mcpSuccess({
    summary:
      "Setup is ready to save. Tell the user to tap Connect (or sign in) when Village asks, enter this cell number, and type the code Village texts them. That creates their account with this setup, or signs them in if they already have one. Then call save_business_setup with the same answers and show get_business_snapshot.",
    draftSaved: true,
    phone,
    expiresInHours: SETUP_DRAFT_TTL_MS / 3_600_000,
    signInUrl: absoluteUrl("/connect/sign-in"),
  });
}
