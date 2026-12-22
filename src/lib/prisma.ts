import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
  prismaDirect: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ?? new PrismaClient({ log: ["error", "warn"] });

/**
 * Prisma client pinned to DIRECT_URL (session-mode / direct Postgres).
 *
 * Runtime DATABASE_URL is PgBouncer transaction mode (port 6543,
 * `pgbouncer=true`). Interactive `$transaction(async (tx) => …)` cannot run
 * reliably there: connections are checked in/out per query, which surfaces
 * as `Transaction not found` and rolls the whole batch back. Import commits
 * and undo need multi-round-trip transactions, so they use this client.
 *
 * Falls back to the pooler client only when DIRECT_URL is unset (unit tests
 * that mock `@/lib/prisma` never hit the network either way).
 */
function createDirectClient(): PrismaClient {
  const url = process.env.DIRECT_URL;
  if (!url) return prisma;
  return new PrismaClient({
    log: ["error", "warn"],
    datasources: { db: { url } },
  });
}

export const prismaDirect =
  globalForPrisma.prismaDirect ?? createDirectClient();

// Reuse the same instances in development to avoid hitting connection limits
// when Next.js hot-reloads modules.
if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
  globalForPrisma.prismaDirect = prismaDirect;
}
