// Village-level constants that don't belong in env.ts (not environment-specific).

// Synthetic tenant used for Village-operated inboxes (support, unsubscribe).
// Does not correspond to a real provider_profiles row.
export const VILLAGE_HOUSE_TENANT_ID = "00000000-0000-0000-0000-000000000000";

export const SUPPORT_CC_EMAIL = "avery@village.example.com";

// Where internal review notifications (student verification, trust documents,
// parental consent) are sent. A hard-coded constant. NOT an env var; so it
// can never silently be unset in production and drop these operational emails.
export const INTERNAL_REVIEW_EMAIL = "avery@village.example.com";
export const LEAD_WELCOME_CC_EMAILS = [
  "avery@village.example.com",
  "miles@village.example.com",
];

// The Village-operated inbox that sends the waitlist welcome email. Replies to
// this address come from not-yet-onboarded providers on the early-access
// waitlist, so they are routed to the waitlist agent (not the homeowner agent).
export const VILLAGE_WELCOME_EMAIL = "welcome@mail.village.example.com";

// Shared AgentMail inbox for replies to mail sent through Resend (providers
// without their own inbox). Outbound mail sets reply-to (and the calendar
// ORGANIZER) to replies+{code}@, and the code routes the reply to the right
// provider and customer. See src/lib/email/reply-routes.ts.
export const VILLAGE_REPLIES_EMAIL = "replies@mail.village.example.com";

/**
 * Village's listing in Claude's connector directory (same as the village
 * app's CLAUDE_DIRECTORY_URL). One tap to Connect; a new pro can set up their
 * business and sign up with their cell inside Claude.
 */
export const CLAUDE_CONNECTOR_URL = "https://village.example.com/claude";
