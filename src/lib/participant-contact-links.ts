import { getProviderEmailInbox, getVillageSmsPhone } from "@/lib/contact-links";

export type ParticipantContactLinks = {
  channel: "sms" | "email";
  participantDisplayName: string;
  participantPhone: string | null;
  participantEmail: string | null;
  sms: {
    villagePhone: string;
    body: string;
    imessageGroupUri: string;
    androidGroupUri: string;
  } | null;
  email: {
    participantEmail: string;
    villageCcEmail: string;
    subject: string;
    body: string;
    uri: string;
  } | null;
};

function digitsOnly(phoneE164: string): string {
  return phoneE164.replace(/\D/g, "");
}

function encodeGroupSmsUris(
  villagePhone: string,
  participantPhone: string,
  body: string,
): { imessageGroupUri: string; androidGroupUri: string } {
  const villageDigits = digitsOnly(villagePhone);
  const participantDigits = digitsOnly(participantPhone);
  const encodedBody = encodeURIComponent(body);

  // iOS group compose (Village + participant on the same thread).
  const addressList = encodeURIComponent(`+${villageDigits},+${participantDigits}`);
  const imessageGroupUri = `sms:/open?addresses=${addressList}&body=${encodedBody}`;

  // Android / legacy comma-separated recipients.
  const androidGroupUri = `sms:+${participantDigits},+${villageDigits}?body=${encodedBody}`;

  return { imessageGroupUri, androidGroupUri };
}

function encodeMailtoWithCc(
  to: string,
  cc: string,
  subject: string,
  body: string,
): string {
  const params = new URLSearchParams({ cc, subject, body });
  return `mailto:${to}?${params.toString()}`;
}

/**
 * Deeplinks for a provider to reach a customer or crew member with Village on
 * the thread (group SMS or email CC to the provider's Village inbox).
 */
export function buildParticipantContactLinks(input: {
  channel: "sms" | "email";
  participantDisplayName: string;
  /**
   * The participant's structured first name (e.g. Actor.firstName), when the
   * caller has one. Preferred over splitting `participantDisplayName` for the
   * "Hi {name}," greeting; the display name isn't always "First Last" (it
   * can fall back to a phone number or email local-part).
   */
  participantFirstName?: string | null;
  participantPhone?: string | null;
  participantEmail?: string | null;
  villageSmsPhone: string;
  villageCcEmail: string;
  subject?: string | null;
}): ParticipantContactLinks | null {
  const name = input.participantDisplayName.trim() || "there";
  const greetingName =
    input.participantFirstName?.trim() || name.split(/\s+/)[0] || name;
  const defaultSubject = `Update for ${name}`;
  const defaultBody = `Hi ${greetingName},\n\n`;

  if (input.channel === "sms") {
    const participantPhone = input.participantPhone?.trim();
    if (!participantPhone) return null;

    const body = defaultBody.trim() || "Hi";
    const group = encodeGroupSmsUris(input.villageSmsPhone, participantPhone, body);

    return {
      channel: "sms",
      participantDisplayName: input.participantDisplayName,
      participantPhone,
      participantEmail: input.participantEmail?.trim() ?? null,
      sms: {
        villagePhone: input.villageSmsPhone,
        body,
        ...group,
      },
      email: null,
    };
  }

  const participantEmail = input.participantEmail?.trim();
  if (!participantEmail) return null;

  const subject = input.subject?.trim() || defaultSubject;
  const body = defaultBody;

  return {
    channel: "email",
    participantDisplayName: input.participantDisplayName,
    participantPhone: input.participantPhone?.trim() ?? null,
    participantEmail,
    sms: null,
    email: {
      participantEmail,
      villageCcEmail: input.villageCcEmail,
      subject,
      body,
      uri: encodeMailtoWithCc(
        participantEmail,
        input.villageCcEmail,
        subject,
        body,
      ),
    },
  };
}

/** Resolve Village endpoints plus participant contact for an inbox thread. */
export async function buildThreadParticipantContactLinks(input: {
  tenantId: string;
  channel: "sms" | "email";
  participantDisplayName: string;
  participantFirstName?: string | null;
  participantPhone?: string | null;
  participantEmail?: string | null;
  subject?: string | null;
}): Promise<ParticipantContactLinks | null> {
  const [villageSmsPhone, villageCcEmail] = await Promise.all([
    getVillageSmsPhone(),
    getProviderEmailInbox(input.tenantId),
  ]);

  if (input.channel === "sms" && !villageSmsPhone) return null;
  if (input.channel === "email" && !villageCcEmail) return null;

  return buildParticipantContactLinks({
    channel: input.channel,
    participantDisplayName: input.participantDisplayName,
    participantFirstName: input.participantFirstName,
    participantPhone: input.participantPhone,
    participantEmail: input.participantEmail,
    villageSmsPhone: villageSmsPhone ?? "",
    villageCcEmail: villageCcEmail ?? "",
    subject: input.subject,
  });
}
