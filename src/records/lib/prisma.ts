import { PrismaClient } from "@/records/db/client";

declare global {
  var prismaGlobal: PrismaClient | undefined;
}

const runtimeDatabaseUrl = process.env.DATABASE_URL;

export const prisma =
  globalThis.prismaGlobal ??
  new PrismaClient(
    runtimeDatabaseUrl
      ? {
          datasources: {
            db: {
              url: runtimeDatabaseUrl,
            },
          },
        }
      : undefined,
  );

if (process.env.NODE_ENV !== "production") {
  globalThis.prismaGlobal = prisma;
}
