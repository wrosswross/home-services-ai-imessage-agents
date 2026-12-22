// Reply routing for mail sent through Resend.
//
// Providers without their own AgentMail inbox send from one shared Village
// sender. Every such email sets reply-to (and a calendar invite's ORGANIZER)
// to replies+{code}@mail.village.example.com. The shared replies@ AgentMail
// inbox keeps the plus tag in To:, so the code tells us which provider,
// customer and booking a reply belongs to.
//
// Codes are routing hints, not credentials. The resolver still decides the
// sender's role from their own address: a code can point a homeowner's reply
// at a provider's thread, never make someone a provider.

import crypto from "node:crypto";

import { VILLAGE_REPLIES_EMAIL } from "@/lib/constants";
import { normalizeEmail } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";

export type ReplyRouteKind =
  | "email"
  | "calendar_invite"
  | "welcome"
  | "unsubscribe";

export type ReplyRoute = {
  code: string;
  tenantId: string;
  kind: string;
  recipientEmail: string | null;
  conversationId: string | null;
  customerActorId: string | null;
  bookingId: string | null;
  icsUid: string | null;
};

const [REPLIES_LOCAL, REPLIES_DOMAIN] = VILLAGE_REPLIES_EMAIL.split("@") as [
  string,
  string,
];
const CODE_PATTERN = /^[a-z0-9]{6,32}$/;
// A customer's reply without the code (a forward, a fresh email) still finds
// the provider who last emailed them, within this window.
const SENDER_FALLBACK_DAYS = 120;

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

function encode(bytes: Uint8Array, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i]! % ALPHABET.length];
  return out;
}

/** A fresh random code: 12 characters, about 60 bits. */
export function newReplyCode(): string {
  return encode(crypto.randomBytes(12), 12);
}

/**
 * The code for a calendar event. Derived from the UID so the invite, every
 * update and the cancellation all carry the same ORGANIZER address.
 */
export function replyCodeForUid(uid: string): string {
  return encode(
    crypto.createHash("sha256").update(`reply-route:${uid}`).digest(),
    12,
  );
}

export function replyAddress(code: string): string {
  return `${REPLIES_LOCAL}+${code}@${REPLIES_DOMAIN}`;
}

/** True for replies@ itself and any replies+tag@ address. */
export function isRepliesAddress(raw: string): boolean {
  return stripReplyTag(raw) === VILLAGE_REPLIES_EMAIL;
}

/** replies+abc@service... becomes replies@service...; anything else unchanged. */
export function stripReplyTag(raw: string): string {
  const addr = raw.trim().toLowerCase();
  const at = addr.lastIndexOf("@");
  if (at < 0) return addr;
  const local = addr.slice(0, at);
  const domain = addr.slice(at + 1);
  if (domain !== REPLIES_DOMAIN) return addr;
  const plus = local.indexOf("+");
  if (plus < 0 || local.slice(0, plus) !== REPLIES_LOCAL) return addr;
  return `${REPLIES_LOCAL}@${domain}`;
}

/** The code from the first replies+code@ address in the list, if any. */
export function parseReplyCode(addresses: readonly string[]): string | null {
  for (const raw of addresses) {
    const addr = raw.trim().toLowerCase();
    const match = /^([^@+]+)\+([^@]+)@(.+)$/.exec(addr);
    if (!match) continue;
    const [, local, code, domain] = match;
    if (local !== REPLIES_LOCAL || domain !== REPLIES_DOMAIN) continue;
    if (CODE_PATTERN.test(code!)) return code!;
  }
  return null;
}

function cleanEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return normalizeEmail(raw);
  } catch {
    return null;
  }
}

/**
 * Save where replies to this code belong. Upserts so a calendar event's
 * updates refresh the same row; later non-null fields win.
 */
export async function saveReplyRoute(input: {
  code?: string;
  tenantId: string;
  kind: ReplyRouteKind;
  recipientEmail?: string | null;
  conversationId?: string | null;
  customerActorId?: string | null;
  bookingId?: string | null;
  icsUid?: string | null;
}): Promise<string> {
  const code = input.code ?? newReplyCode();
  const data = {
    tenantId: input.tenantId,
    kind: input.kind,
    recipientEmail: cleanEmail(input.recipientEmail),
    conversationId: input.conversationId ?? null,
    customerActorId: input.customerActorId ?? null,
    bookingId: input.bookingId ?? null,
    icsUid: input.icsUid ?? null,
  };
  const update = Object.fromEntries(
    Object.entries(data).filter(([, v]) => v !== null),
  );
  await prisma.emailReplyRoute.upsert({
    where: { code },
    create: { code, ...data },
    update,
  });
  return code;
}

const ROUTE_SELECT = {
  code: true,
  tenantId: true,
  kind: true,
  recipientEmail: true,
  conversationId: true,
  customerActorId: true,
  bookingId: true,
  icsUid: true,
} as const;

/**
 * Find where a reply to the shared inbox belongs: the code in the address
 * first, then the provider who most recently emailed this sender.
 */
export async function findReplyRoute(input: {
  toEmails: readonly string[];
  ccEmails?: readonly string[];
  fromEmail: string;
  now?: Date;
}): Promise<ReplyRoute | null> {
  const code = parseReplyCode([...input.toEmails, ...(input.ccEmails ?? [])]);
  if (code) {
    const byCode = await prisma.emailReplyRoute.findUnique({
      where: { code },
      select: ROUTE_SELECT,
    });
    if (byCode) return byCode;
  }

  const from = cleanEmail(input.fromEmail);
  if (!from) return null;
  const since = new Date(
    (input.now ?? new Date()).getTime() - SENDER_FALLBACK_DAYS * 86_400_000,
  );
  return prisma.emailReplyRoute.findFirst({
    where: {
      recipientEmail: from,
      kind: { in: ["email", "calendar_invite"] },
      createdAt: { gte: since },
    },
    orderBy: { createdAt: "desc" },
    select: ROUTE_SELECT,
  });
}

/** The unsubscribe route behind a replies+code@ address, if that's what it is. */
export async function findUnsubscribeRoute(
  addresses: readonly string[],
): Promise<ReplyRoute | null> {
  const code = parseReplyCode(addresses);
  if (!code) return null;
  const route = await prisma.emailReplyRoute.findUnique({
    where: { code },
    select: ROUTE_SELECT,
  });
  return route?.kind === "unsubscribe" ? route : null;
}
