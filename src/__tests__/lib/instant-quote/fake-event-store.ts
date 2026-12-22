// In-memory stand-in for prisma.conversationEvent, enough of the where clause
// for the instant quote hold ledger (tenant, customer, createdAt.gte, JSON
// metadata path equals, AND / OR). Lets ledger tests run the real claim logic
// end to end instead of scripting each findFirst answer.

type Row = {
  id: string;
  tenantId: string;
  conversationId: string | null;
  customerActorId: string | null;
  kind: string;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
};

type Where = Record<string, unknown>;

function matches(row: Row, where: Where | undefined): boolean {
  if (!where) return true;
  for (const [key, value] of Object.entries(where)) {
    if (key === "AND") {
      if (!(value as Where[]).every((w) => matches(row, w))) return false;
    } else if (key === "OR") {
      if (!(value as Where[]).some((w) => matches(row, w))) return false;
    } else if (key === "metadata") {
      const { path, equals } = value as { path: string[]; equals: unknown };
      if (row.metadata[path[0]!] !== equals) return false;
    } else if (key === "createdAt") {
      const { gte } = value as { gte: Date };
      if (row.createdAt < gte) return false;
    } else if ((row as unknown as Record<string, unknown>)[key] !== value) {
      return false;
    }
  }
  return true;
}

/** Fresh store; `rows` is exposed so tests can assert what was written. */
export function createFakeEventStore() {
  const rows: Row[] = [];
  let seq = 0;
  let clock = Date.now() - 60 * 60 * 1000;

  const conversationEvent = {
    findFirst: async (args: { where?: Where; orderBy?: { createdAt: "asc" | "desc" } }) => {
      const hits = rows.filter((r) => matches(r, args.where));
      if (args.orderBy?.createdAt === "desc") hits.reverse();
      return hits[0] ?? null;
    },
    create: async (args: { data: Omit<Row, "id" | "createdAt"> }) => {
      seq += 1;
      clock += 1000;
      const row: Row = {
        ...args.data,
        conversationId: args.data.conversationId ?? null,
        customerActorId: args.data.customerActorId ?? null,
        id: `event-${seq}`,
        createdAt: new Date(clock),
      };
      rows.push(row);
      return row;
    },
  };

  const locks: string[] = [];
  const tx = {
    conversationEvent,
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      locks.push(`${strings.join("?")}|${values.join(",")}`);
      return 1;
    },
  };

  return {
    rows,
    locks,
    conversationEvent,
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    holds: () => rows.filter((r) => r.metadata.source === "instant_quote_time_pick"),
    changes: () => rows.filter((r) => r.metadata.source === "instant_quote_hold_change"),
  };
}
