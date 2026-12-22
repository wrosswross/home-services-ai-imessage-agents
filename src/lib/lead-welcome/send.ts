import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import {
  LEAD_WELCOME_CC_EMAILS,
  VILLAGE_HOUSE_TENANT_ID,
} from "@/lib/constants";
import { logger } from "@/lib/logger";

export const WELCOME_SUBJECT = "Welcome to Village!";

const WELCOME_BODY = [
  "Hi there,",
  "",
  "Thanks for signing up for Village. We're grateful you're giving it a shot.",
  "",
  "Our goal is simple: help your business scale professionally and profitably, faster. There's a lot of software out there that will either overcharge you or sell you something that barely works, and you're probably getting hit with ads for half of it right now. We'd rather earn your trust by handing you a reliable, well-built toolkit at a fair price, and then watching what you do with it.",
  "",
  "Avery or Miles from our team (both cc'd) will reach out in the next day or two to find a time for a quick intro call. Avery used to run a landscaping business and Miles used to run a pressure washing business, so they genuinely want to hear how your business works and where Village can best help you.",
  "",
  "Talk soon,",
  "The Village Team",
].join("\n");

/**
 * Sends the standard lead welcome email from welcome@mail.village.example.com.
 */
export async function sendLeadWelcomeNow(email: string) {
  const result = await sendOutboundEmail({
    tenantId: VILLAGE_HOUSE_TENANT_ID,
    toEmail: email,
    subject: WELCOME_SUBJECT,
    bodyText: WELCOME_BODY,
    ccEmails: LEAD_WELCOME_CC_EMAILS,
    trigger: "welcome",
    signatureName: "Village",
  });

  logger.info("lead_welcome_email.result", {
    email,
    status: result.status,
    reason: result.reason ?? null,
    messageId: result.messageId || null,
  });

  return result;
}
