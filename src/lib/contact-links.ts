import { generateContactToken } from "@/lib/contact-token";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

export type ProviderContactLinks = {
  providerProfileId: string;
  businessName: string | null;
  token: string;
  smsBody: string;
  sms: {
    villagePhone: string;
    uri: string;
    imessageUri: string;
    androidUri: string;
  };
  email: {
    providerEmail: string;
    subject: string;
    body: string;
    uri: string;
  } | null;
};

/** Shared Village SMS line customers text (provider identified via VILLAGE- token). */
export async function getVillageSmsPhone(): Promise<string | null> {
  const [intakeSms, supportSms] = await Promise.all([
    prisma.channelEndpoint.findFirst({
      where: { channel: "sms", purpose: "homeowner_intake", active: true },
      select: { address: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.channelEndpoint.findFirst({
      where: { channel: "sms", purpose: "support", active: true },
      select: { address: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  return intakeSms?.address ?? supportSms?.address ?? env.BLOOIO_DEFAULT_NUMBER ?? null;
}

/** Per-provider AgentMail inbox (e.g. mikes-plumbing@mail.village.example.com). */
export async function getProviderEmailInbox(
  providerProfileId: string,
): Promise<string | null> {
  const endpoint = await prisma.channelEndpoint.findFirst({
    where: {
      tenantId: providerProfileId,
      channel: "email",
      purpose: "primary",
      active: true,
    },
    select: { address: true },
    orderBy: { createdAt: "asc" },
  });

  return endpoint?.address ?? null;
}

function encodeSmsUri(phoneE164: string, body: string): string {
  const digits = phoneE164.replace(/\D/g, "");
  return `sms:+${digits}?body=${encodeURIComponent(body)}`;
}

function encodeMailtoUri(to: string, subject: string, body: string): string {
  const params = new URLSearchParams({ subject, body });
  return `mailto:${to}?${params.toString()}`;
}

/**
 * Build deeplinks a customer can tap from a provider profile page.
 * SMS uses a shared Village number plus a VILLAGE- token. Email goes directly
 * to the provider's own inbox; the resolver links via the receiving address.
 */
export function buildProviderContactLinks(input: {
  providerProfileId: string;
  businessName?: string | null;
  villageSmsPhone: string;
  providerEmail?: string | null;
}): ProviderContactLinks {
  const token = generateContactToken(input.providerProfileId);
  const smsBody = `VILLAGE-${token}`;
  const businessLabel = input.businessName?.trim() || "your provider";
  const emailSubject = `Question for ${businessLabel}`;
  const emailBody = "Hi, I found you on Village and would like to get in touch.";

  const smsUri = encodeSmsUri(input.villageSmsPhone, smsBody);

  const providerEmail = input.providerEmail?.trim() || null;

  return {
    providerProfileId: input.providerProfileId,
    businessName: input.businessName ?? null,
    token,
    smsBody,
    sms: {
      villagePhone: input.villageSmsPhone,
      uri: smsUri,
      imessageUri: smsUri,
      androidUri: smsUri,
    },
    email: providerEmail
      ? {
          providerEmail,
          subject: emailSubject,
          body: emailBody,
          uri: encodeMailtoUri(providerEmail, emailSubject, emailBody),
        }
      : null,
  };
}
