// Detect carrier/automation SMS that should not trigger agent replies.

const VERIFICATION_CODE =
  /^\d{4,8}\s+is your verification code/i;

const VERIFICATION_EXPIRY =
  /verification code from .+ will expire/i;

const SERVICE_UNAVAILABLE =
  /texting service to .+ is unavailable/i;

const DO_NOT_SHARE_CODE = /do not share this code/i;

const STOP_WITH_CODE =
  /reply stop to unsubscribe/i;

/** True when the body looks like an automated system message, not a human. */
export function isAutomatedInboundSms(body: string): boolean {
  const trimmed = body.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();

  if (VERIFICATION_CODE.test(trimmed)) return true;
  if (VERIFICATION_EXPIRY.test(lower)) return true;
  if (SERVICE_UNAVAILABLE.test(lower)) return true;
  if (DO_NOT_SHARE_CODE.test(lower)) return true;
  if (STOP_WITH_CODE.test(lower) && /\d{4,8}/.test(trimmed)) return true;

  return false;
}
