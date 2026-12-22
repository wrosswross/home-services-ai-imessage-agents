import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { hasProviderPlanFeature, resolveProviderPlan } from "@/records/lib/tier/features";
import { providerInstantToWallClock } from "@/records/lib/calendar/wall-clock";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";

function startOfUtcWeek(d = new Date()): Date {
  const day = d.getUTCDay(); // 0 Sun
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  // Monday-start week
  const diff = day === 0 ? -6 : 1 - day;
  start.setUTCDate(start.getUTCDate() + diff);
  return start;
}

export async function getBusinessSnapshot(ctx: McpContext) {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: ctx.providerProfileId },
    select: {
      id: true,
      businessName: true,
      slug: true,
      storefrontEnabled: true,
      tier: true,
      userId: true,
      user: {
        select: {
          firstName: true,
          lastName: true,
          isStudent: true,
          studentStatusVerified: true,
        },
      },
    },
  });

  if (!profile) {
    return mcpError(
      "Provider profile not found for this account. Sign in to Village and finish provider setup.",
    );
  }

  // Job times are stored as provider wall-clock digits, so find this week in that frame.
  const weekStart = startOfUtcWeek(providerInstantToWallClock(new Date(), ctx.timezone));
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);

  const access = await getProviderPlanAccess(profile.userId);
  const plan = resolveProviderPlan(access);
  const hasQuotes = hasProviderPlanFeature(access, "quotes");
  const hasInvoices = hasProviderPlanFeature(access, "invoices");

  const [jobsThisWeek, outstandingInvoices, pendingQuotes] = await Promise.all([
    prisma.booking.count({
      where: {
        providerProfileId: profile.id,
        scheduledAt: { gte: weekStart, lt: weekEnd },
        status: { notIn: ["cancelled"] },
      },
    }),
    hasInvoices
      ? prisma.invoice.aggregate({
          where: {
            providerProfileId: profile.id,
            status: { in: ["sent", "viewed", "overdue"] },
          },
          _sum: { totalCents: true },
          _count: { _all: true },
        })
      : Promise.resolve({
          _sum: { totalCents: null as number | null },
          _count: { _all: 0 },
        }),
    hasQuotes
      ? prisma.quote.count({
          where: {
            providerProfileId: profile.id,
            status: { in: ["sent", "viewed"] },
          },
        })
      : Promise.resolve(0),
  ]);

  const name =
    profile.businessName?.trim() ||
    [profile.user.firstName, profile.user.lastName].filter(Boolean).join(" ") ||
    "Your business";

  const storefrontUrl =
    profile.slug && profile.storefrontEnabled ? `${getSiteUrl()}/s/${profile.slug}` : null;

  const outstandingCents = outstandingInvoices._sum.totalCents ?? 0;

  return mcpSuccess({
    summary: `${name}: ${jobsThisWeek} job${jobsThisWeek === 1 ? "" : "s"} this week, $${(outstandingCents / 100).toFixed(2)} outstanding on invoices, ${pendingQuotes} pending quote${pendingQuotes === 1 ? "" : "s"}.`,
    businessName: name,
    plan,
    tier: profile.tier,
    storefrontUrl,
    thisWeekJobCount: jobsThisWeek,
    outstandingInvoiceTotalCents: outstandingCents,
    outstandingInvoiceCount: outstandingInvoices._count._all,
    pendingQuoteCount: pendingQuotes,
    features: {
      quotes: hasQuotes,
      invoices: hasInvoices,
    },
  });
}
