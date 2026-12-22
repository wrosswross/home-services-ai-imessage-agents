// One-time import of the owner's existing client notes into customer memory,
// so the agents know what the owner already wrote down.

import { Prisma } from "@prisma/client";

import { inngest } from "@/inngest/client";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

type ClientNoteRow = {
  provider_profile_id: string;
  customer_user_id: string;
  note: string;
};

export const seedClientNotes = inngest.createFunction(
  { id: "seed-client-notes-to-memory", retries: 0 },
  { event: "comms/memory.seed-from-client-notes" },
  async ({ event, step }) => {
    const tenantId = event.data.tenantId as string | undefined;

    const notes = await step.run("load-client-notes", async () => {
      const whereClause = tenantId
        ? Prisma.sql`WHERE cn.provider_profile_id = ${tenantId}::uuid`
        : Prisma.sql``;

      return prisma.$queryRaw<ClientNoteRow[]>(
        Prisma.sql`
          SELECT cn.provider_profile_id, cn.customer_user_id, cn.note
          FROM public.client_notes cn
          ${whereClause}
        `,
      );
    });

    if (notes.length === 0) {
      return { seeded: 0, skipped: "no_client_notes" };
    }

    let seeded = 0;
    let skipped = 0;

    for (const note of notes) {
      await step.run(`seed-${note.provider_profile_id}-${note.customer_user_id}`, async () => {
        const customerActor = await prisma.actor.findFirst({
          where: { linkedUserId: note.customer_user_id },
          select: { id: true },
        });

        if (!customerActor) {
          skipped++;
          return;
        }

        // Idempotency: skip if already seeded
        const existing = await prisma.customerMemoryEntry.findFirst({
          where: {
            tenantId: note.provider_profile_id,
            customerActorId: customerActor.id,
            source: "system",
            content: note.note,
          },
          select: { id: true },
        });

        if (existing) {
          skipped++;
          return;
        }

        await prisma.customerMemoryEntry.create({
          data: {
            tenantId: note.provider_profile_id,
            customerActorId: customerActor.id,
            source: "system",
            category: "logistics",
            content: note.note,
          },
        });

        seeded++;
      });
    }

    logger.info("seed_client_notes.complete", { seeded, skipped });
    return { seeded, skipped };
  },
);
