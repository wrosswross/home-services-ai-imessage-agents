import "server-only";

import { getResendClient, RESEND_FROM_DEFAULT } from "@/records/lib/resend";
import { formatShortDate } from "@/records/lib/format/datetime";

/**
 * The connect link email. Connectors get email, never a text: the
 * Village text number is shared with homeowners, so a reply would reach Vinny
 * as a new homeowner. Plain words, one button, no long dashes.
 */

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** "Village for Ridgeline Lawn & Wash <noreply@...>", keeping the configured address. */
export function fromForBusiness(businessName: string, from: string = RESEND_FROM_DEFAULT): string {
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const name = `Village for ${businessName}`.replace(/["\\<>\r\n]/g, "").slice(0, 120);
  // A comma, period or other address special in a business name ("Smith, Jones
  // Lawn Co.") must be quoted, or the From header reads as two addresses.
  return /[()[\]:;@,.]/.test(name) ? `"${name}" <${address}>` : `${name} <${address}>`;
}

export type ConnectLinkEmail = { subject: string; text: string; html: string };

export function buildConnectLinkEmail(args: {
  recipientName: string | null;
  ownerFirstName: string | null;
  businessName: string;
  url: string;
  expiresAt: Date;
  timeZone: string;
}): ConnectLinkEmail {
  const until = formatShortDate(args.expiresAt, { timeZone: args.timeZone });
  const first = args.recipientName?.trim().split(/\s+/)[0] ?? null;
  const greeting = first ? `Hi ${first},` : "Hi,";
  const who = args.ownerFirstName
    ? `${args.ownerFirstName} at ${args.businessName}`
    : args.businessName;
  const ask = `${who} asked you to connect their Meta lead ads to Village. It shares their Facebook Page, its lead forms, and read access to their ad account's results. The link works until ${until}.`;
  const subject = `Connect ${args.businessName}'s Meta lead ads to Village`;
  const text = [greeting, "", ask, "", args.url].join("\n");
  const html = `
    <p>${escapeHtml(greeting)}</p>
    <p>${escapeHtml(ask)}</p>
    <p><a href="${escapeHtml(args.url)}" style="background:#16a34a;color:#ffffff;padding:12px 24px;border-radius:10px;text-decoration:none;display:inline-block;font-weight:600">Connect Meta lead ads</a></p>
    <p style="color:#6b7280;font-size:13px">${escapeHtml(args.url)}</p>
  `;
  return { subject, text, html };
}

export async function sendConnectLinkEmail(args: {
  to: string;
  replyTo: string | null;
  email: ConnectLinkEmail;
  businessName: string;
}): Promise<void> {
  const { error } = await getResendClient().emails.send({
    from: fromForBusiness(args.businessName),
    to: [args.to],
    ...(args.replyTo ? { replyTo: args.replyTo } : {}),
    subject: args.email.subject,
    text: args.email.text,
    html: args.email.html,
  });
  if (error) throw new Error(error.message ?? "Failed to send connect link email");
}

/**
 * Why a connection stopped, as the connector reads it. English only,
 * like the connect email: the connector is not a Village user. Never a text.
 */
const STOP_REASON_LINE: Record<
  | "signed_out"
  | "app_removed"
  | "permission_missing"
  | "leads_access_blocked"
  | "data_access_expired",
  string
> = {
  signed_out: "Facebook signed it out",
  app_removed: "Village was removed in Facebook settings",
  permission_missing: "a permission for Village was turned off",
  leads_access_blocked: "the Page's leads access no longer includes Village",
  data_access_expired: "Facebook needs you to sign in again",
};

/** The one place a fix lives outside Facebook's dialog: Leads Access Manager. */
const LEADS_ACCESS_FIX =
  "Before you reconnect, open Meta Business Suite, Settings, Integrations, Leads access, pick this Page, open CRMs and assign Village.";

const button = (url: string, label: string) =>
  `<p><a href="${escapeHtml(url)}" style="background:#16a34a;color:#ffffff;padding:12px 24px;border-radius:10px;text-decoration:none;display:inline-block;font-weight:600">${escapeHtml(label)}</a></p>
    <p style="color:#6b7280;font-size:13px">${escapeHtml(url)}</p>`;

/**
 * The connector's email when their connection stopped: what happened, and a
 * new one-time link. Not sent when they lost their role on the Page; the
 * owner sends a link to someone else then.
 */
export function buildStoppedLinkEmail(args: {
  recipientName: string | null;
  businessName: string;
  reason: keyof typeof STOP_REASON_LINE;
  url: string;
  expiresAt: Date;
  timeZone: string;
}): ConnectLinkEmail {
  const until = formatShortDate(args.expiresAt, { timeZone: args.timeZone });
  const first = args.recipientName?.trim().split(/\s+/)[0] ?? null;
  const greeting = first ? `Hi ${first},` : "Hi,";
  const what = `The Meta lead ads connection you set up for ${args.businessName} stopped working because ${STOP_REASON_LINE[args.reason]}, so new leads aren't coming into Village. This new link reconnects it and works until ${until}.`;
  const paragraphs = args.reason === "leads_access_blocked" ? [what, LEADS_ACCESS_FIX] : [what];
  const subject = `Leads from ${args.businessName}'s Meta lead ads stopped`;
  const text = [greeting, "", ...paragraphs.flatMap((p) => [p, ""]), args.url].join("\n");
  const html = `
    <p>${escapeHtml(greeting)}</p>
    ${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n    ")}
    ${button(args.url, "Reconnect Meta lead ads")}
  `;
  return { subject, text, html };
}

/**
 * Seven days before Meta's data access runs out (90 days after the connector
 * last signed in through Village): a new link, so leads never stop.
 */
export function buildExpiringLinkEmail(args: {
  recipientName: string | null;
  businessName: string;
  endsAt: Date;
  url: string;
  expiresAt: Date;
  timeZone: string;
  /** What stops on endsAt: the leads (data access, 90 days) or only ad spend (the ads token, about 60). */
  what?: "leads" | "ad_spend";
}): ConnectLinkEmail {
  const ends = formatShortDate(args.endsAt, { timeZone: args.timeZone });
  const until = formatShortDate(args.expiresAt, { timeZone: args.timeZone });
  const first = args.recipientName?.trim().split(/\s+/)[0] ?? null;
  const greeting = first ? `Hi ${first},` : "Hi,";
  const what =
    args.what === "ad_spend"
      ? `Facebook asks for a fresh sign-in about every 60 days for Village to keep reading ${args.businessName}'s ad spend. Without it, spend and cost per lead stop showing in Village on ${ends}. Leads keep coming in. This link reconnects it and works until ${until}.`
      : `Facebook asks for a fresh sign-in every 90 days for Village to keep reading ${args.businessName}'s Meta lead ads. Without it, new leads stop coming into Village on ${ends}. This link reconnects it and works until ${until}.`;
  const subject = `Reconnect ${args.businessName}'s Meta lead ads by ${ends}`;
  const text = [greeting, "", what, "", args.url].join("\n");
  const html = `
    <p>${escapeHtml(greeting)}</p>
    <p>${escapeHtml(what)}</p>
    ${button(args.url, "Reconnect Meta lead ads")}
  `;
  return { subject, text, html };
}
