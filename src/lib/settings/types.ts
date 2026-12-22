// Village Settings API contracts.

import { z } from "zod";

// "growth" is Lite and "scale" is Pro (Village plan catalog). "beta" is a free
// beta account with paid features.
export const ProviderTierSchema = z.enum(["free", "starter", "growth", "scale", "beta"]);
export type ProviderTierValue = z.infer<typeof ProviderTierSchema>;

const UsageChannelBreakdownSchema = z.object({
  calls: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  costCents: z.number().nonnegative(),
});

export const SettingsUsageResponseSchema = z.object({
  period: z.object({
    start: z.string().datetime(),
    end: z.string().datetime(),
  }),
  plan: z.object({
    tier: ProviderTierSchema,
    monthlyTokenAllowance: z.number().int().nonnegative().nullable(),
  }),
  ai: z.object({
    calls: z.number().int().nonnegative(),
    totalInputTokens: z.number().int().nonnegative(),
    totalOutputTokens: z.number().int().nonnegative(),
    totalCachedInputTokens: z.number().int().nonnegative(),
    totalCostCents: z.number().nonnegative(),
    byChannel: z.object({
      sms: UsageChannelBreakdownSchema,
      email: UsageChannelBreakdownSchema,
    }),
    byPurpose: z.record(
      z.string(),
      z.object({
        calls: z.number().int().nonnegative(),
        costCents: z.number().nonnegative(),
      }),
    ),
  }),
  tools: z.array(
    z.object({
      name: z.string(),
      invocations: z.number().int().positive(),
    }),
  ),
  transport: z.object({
    smsSent: z.number().int().nonnegative(),
    emailsSent: z.number().int().nonnegative(),
    totalCostCents: z.number().nonnegative(),
  }),
});
export type SettingsUsageResponse = z.infer<typeof SettingsUsageResponseSchema>;
