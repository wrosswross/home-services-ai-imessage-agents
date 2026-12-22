import type { Prisma } from "@/records/db/client";

export function providerReviewWhere(args: {
  providerProfileId: string;
  providerUserId?: string | null;
  includeHidden?: boolean;
}): Prisma.ReviewWhereInput {
  const linkage: Prisma.ReviewWhereInput[] = [
    { booking: { providerProfileId: args.providerProfileId } },
  ];
  if (args.providerUserId) {
    linkage.push({ revieweeUserId: args.providerUserId });
  }
  return {
    direction: "customer_to_provider",
    ...(args.includeHidden ? {} : { isHiddenByProvider: false }),
    OR: linkage,
  };
}
