import { Prisma } from "@prisma/client";

import { agentmailSendMessage } from "@/lib/channels/agentmail/client";
import { blooioSendMessage } from "@/lib/channels/blooio/client";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import {
  ALWAYS_ON_COMMUNICATION_DEFINITIONS,
  CUSTOMER_COMMUNICATION_DEFINITIONS,
  type CustomerCommunicationChannel,
} from "@/lib/provider/customer-communication-policy";
import { getVerifiedProviderOwnerContacts } from "@/lib/provider/provider-data";
import { prisma } from "@/lib/prisma";

const DEDUPE_WINDOW_MS = 30_000;
const ATTEMPT_LEASE_MS = 2 * 60_000;
const RATE_LIMIT_WINDOW_MS = 10 * 60_000;
const RATE_LIMIT_MAX = 5;

const SAMPLE_DEFINITIONS = [
  ...ALWAYS_ON_COMMUNICATION_DEFINITIONS,
  ...CUSTOMER_COMMUNICATION_DEFINITIONS,
];

export type CommunicationSampleId = (typeof SAMPLE_DEFINITIONS)[number]["id"];

export type CommunicationSampleChannelResult = {
  channel: CustomerCommunicationChannel;
  status: "sent" | "skipped" | "failed";
  reason?: "unavailable" | "delivery_failed";
};

export type CommunicationSampleResult = {
  controlId: CommunicationSampleId;
  results: CommunicationSampleChannelResult[];
  idempotent: boolean;
  inProgress?: boolean;
};

type StoredResult = {
  results: CommunicationSampleChannelResult[];
};

export class CommunicationSampleRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super("Too many sample messages. Please wait a few minutes and try again.");
    this.name = "CommunicationSampleRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function isCommunicationSampleId(
  value: string,
): value is CommunicationSampleId {
  return SAMPLE_DEFINITIONS.some((definition) => definition.id === value);
}

function readStoredResult(value: Prisma.JsonValue | null): StoredResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const results = (value as Record<string, unknown>).results;
  if (!Array.isArray(results)) return null;
  return { results: results as CommunicationSampleChannelResult[] };
}

async function reserveAttempt(
  tenantId: string,
  controlId: CommunicationSampleId,
) {
  const now = Date.now();
  const nowDate = new Date(now);
  const dedupeWindowStart = new Date(now - DEDUPE_WINDOW_MS);
  const dedupeBucket = new Date(
    Math.floor(now / DEDUPE_WINDOW_MS) * DEDUPE_WINDOW_MS,
  );
  const windowStart = new Date(now - RATE_LIMIT_WINDOW_MS);
  const leaseExpiresAt = new Date(now + ATTEMPT_LEASE_MS);

  return prisma.$transaction(async (tx) => {
    // A tenant-scoped transaction lock closes the concurrent rate-limit race.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`communication-sample:${tenantId}`}))`;

    const processing = await tx.communicationSampleAttempt.findFirst({
      where: {
        tenantId,
        controlId,
        status: "processing",
      },
      orderBy: { createdAt: "desc" },
    });
    if (processing) {
      if (processing.leaseExpiresAt > nowDate) {
        return { kind: "existing" as const, attempt: processing };
      }

      const reclaimed = await tx.communicationSampleAttempt.updateMany({
        where: {
          id: processing.id,
          status: "processing",
          leaseExpiresAt: { lte: nowDate },
        },
        data: { leaseExpiresAt },
      });
      if (reclaimed.count === 1) {
        return { kind: "claimed" as const, attempt: processing };
      }
      return { kind: "existing" as const, attempt: processing };
    }

    // Query by elapsed time rather than only the 30-second bucket. Otherwise,
    // two requests around a bucket boundary can both send.
    const recent = await tx.communicationSampleAttempt.findFirst({
      where: {
        tenantId,
        controlId,
        status: "completed",
        createdAt: { gte: dedupeWindowStart },
      },
      orderBy: { createdAt: "desc" },
    });
    if (recent) return { kind: "existing" as const, attempt: recent };

    const recentCount = await tx.communicationSampleAttempt.count({
      where: { tenantId, createdAt: { gte: windowStart } },
    });
    if (recentCount >= RATE_LIMIT_MAX) {
      const oldest = await tx.communicationSampleAttempt.findFirst({
        where: { tenantId, createdAt: { gte: windowStart } },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true },
      });
      const retryAt =
        (oldest?.createdAt.getTime() ?? now) + RATE_LIMIT_WINDOW_MS;
      throw new CommunicationSampleRateLimitError(
        Math.max(1, Math.ceil((retryAt - now) / 1000)),
      );
    }

    const attempt = await tx.communicationSampleAttempt.create({
      data: { tenantId, controlId, dedupeBucket, leaseExpiresAt },
    });
    return { kind: "claimed" as const, attempt };
  });
}

async function persistProgress(
  attemptId: string,
  results: CommunicationSampleChannelResult[],
): Promise<void> {
  await prisma.communicationSampleAttempt.update({
    where: { id: attemptId },
    data: {
      channelResults: { results } as unknown as Prisma.InputJsonValue,
      leaseExpiresAt: new Date(Date.now() + ATTEMPT_LEASE_MS),
    },
  });
}

async function recordSampleTransport(input: {
  tenantId: string;
  channel: "sms" | "email";
  provider: "blooio" | "agentmail";
  externalId: string;
}): Promise<void> {
  try {
    await prisma.transportLedger.create({
      data: {
        ...input,
        direction: "outbound",
        costMicros: BigInt(0),
      },
    });
  } catch (error) {
    // A ledger outage must not make the UI retry a sample the provider
    // already accepted, which could deliver a duplicate to the owner.
    logger.error("communication_sample.ledger_failed", {
      tenantId: input.tenantId,
      channel: input.channel,
      externalId: input.externalId,
      error: String(error),
    });
  }
}

export async function sendCommunicationSample(
  tenantId: string,
  controlId: CommunicationSampleId,
): Promise<CommunicationSampleResult> {
  const definition = SAMPLE_DEFINITIONS.find((item) => item.id === controlId);
  if (!definition) {
    throw new Error("Unknown communication sample");
  }

  const reservation = await reserveAttempt(tenantId, controlId);
  if (reservation.kind === "existing") {
    const stored = readStoredResult(reservation.attempt.channelResults);
    return {
      controlId,
      results: stored?.results ?? [],
      idempotent: true,
      inProgress: reservation.attempt.status === "processing",
    };
  }

  const owner = await getVerifiedProviderOwnerContacts(tenantId);
  const stored = readStoredResult(reservation.attempt.channelResults);
  const results: CommunicationSampleChannelResult[] = stored?.results ?? [];

  for (const channel of definition.channels) {
    // A reclaimed lease resumes after channels whose outcomes were persisted.
    if (results.some((result) => result.channel === channel)) {
      continue;
    }

    let result: CommunicationSampleChannelResult;
    try {
      if (channel === "text") {
        const phone = owner?.phone ? tryNormalizePhone(owner.phone) : null;
        const fromPhone = phone ? await getSmsSenderAddress(tenantId) : null;
        if (!phone || !fromPhone) {
          result = { channel, status: "skipped", reason: "unavailable" };
        } else {
          const sent = await blooioSendMessage({
            fromPhoneE164: fromPhone,
            toPhoneE164: phone,
            body: `[Village sample] ${definition.example}`,
          });
          result =
            sent.status === "accepted"
              ? { channel, status: "sent" }
              : { channel, status: "failed", reason: "delivery_failed" };
          if (sent.status === "accepted") {
            await recordSampleTransport({
              tenantId,
              channel: "sms",
              provider: "blooio",
              externalId: sent.messageSid,
            });
          }
        }
      } else if (
        !owner?.email ||
        !definition.emailSubject ||
        !definition.emailBody
      ) {
        result = { channel, status: "skipped", reason: "unavailable" };
      } else {
        const endpoint = await prisma.channelEndpoint.findFirst({
          where: { tenantId, channel: "email", active: true },
          select: { externalId: true },
        });
        if (!endpoint?.externalId) {
          result = { channel, status: "skipped", reason: "unavailable" };
        } else {
          const sent = await agentmailSendMessage({
            inboxId: endpoint.externalId,
            to: [owner.email],
            subject: `[Sample] ${definition.emailSubject}`,
            bodyText: `Village sample\n\n${definition.emailBody}`,
            labels: ["village-sample"],
          });
          result =
            sent.status === "sent"
              ? { channel, status: "sent" }
              : { channel, status: "failed", reason: "delivery_failed" };
          if (sent.status === "sent") {
            await recordSampleTransport({
              tenantId,
              channel: "email",
              provider: "agentmail",
              externalId: sent.messageId,
            });
          }
        }
      }
    } catch (error) {
      logger.error("communication_sample.channel_failed", {
        tenantId,
        controlId,
        channel,
        error: String(error),
      });
      result = { channel, status: "failed", reason: "delivery_failed" };
    }

    results.push(result);
    await persistProgress(reservation.attempt.id, results);
  }

  await prisma.communicationSampleAttempt.update({
    where: { id: reservation.attempt.id },
    data: {
      status: "completed",
      channelResults: { results } as unknown as Prisma.InputJsonValue,
      leaseExpiresAt: new Date(),
    },
  });

  return { controlId, results, idempotent: false };
}
