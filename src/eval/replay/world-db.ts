// Writes a scenario's world into the eval database. Rows go in through
// jsonb_populate_record, so Postgres casts enums, uuids and times and fills
// every column a row leaves out with its default.

import { Prisma, type PrismaClient } from "@prisma/client";

import type { Row } from "./world";

/** Empties every public and comms table, keeping migration history. */
export async function resetEvalDatabase(prisma: PrismaClient): Promise<void> {
  const tables = await prisma.$queryRaw<Array<{ name: string }>>(Prisma.sql`
    SELECT format('%I.%I', schemaname, tablename) AS name
    FROM pg_tables
    WHERE schemaname IN ('public', 'comms') AND tablename <> '_prisma_migrations'
  `);
  if (tables.length === 0) return;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => t.name).join(", ")} RESTART IDENTITY CASCADE`);
}

/** Inserts rows in order. Columns not given take their database default. */
export async function insertRows(prisma: PrismaClient, rows: Row[]): Promise<void> {
  for (const row of rows) {
    const [schema, table] = row.table.split(".") as [string, string];
    const qualified = `"${schema}"."${table}"`;
    const cols = Object.keys(row.values).map((c) => `"${c}"`).join(", ");
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO ${qualified} (${cols}) SELECT ${cols} FROM jsonb_populate_record(NULL::${qualified}, $1::jsonb)`,
        JSON.stringify(row.values),
      );
    } catch (err) {
      throw new Error(`seed insert into ${row.table} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
