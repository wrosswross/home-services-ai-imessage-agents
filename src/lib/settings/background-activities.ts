// Background automations the provider agent must know about even when they
// are not tools (Inngest crons / outbound policies). Keep in sync with
// Settings capability copy where possible; new digest/sweeper → add here.

export type BackgroundActivityDef = {
  id: string;
  /** Agent-facing one-liner for the static prompt. */
  agentDescription: string;
  /** Optional Settings capability id for UI copy alignment. */
  settingsCapabilityId?: string;
};

export const BACKGROUND_ACTIVITIES: BackgroundActivityDef[] = [
  {
    id: "daily_digest_email",
    settingsCapabilityId: "daily_digest",
    agentDescription:
      "Daily email digest (morning brief): today's schedule, customer messages, pending quotes/invoices. Configurable via update_email_settings (dailyDigest). This IS the unprompted morning reminder.",
  },
  {
    id: "weekly_digest_email",
    settingsCapabilityId: "weekly_digest",
    agentDescription:
      "Weekly email digest of jobs, revenue, and pipeline. Configurable via update_email_settings (weeklyDigest).",
  },
  {
    id: "monthly_digest_email",
    settingsCapabilityId: "monthly_digest",
    agentDescription:
      "Monthly email digest of performance. Configurable via update_email_settings (monthlyDigest).",
  },
  {
    id: "needs_you_sms_sweeper",
    settingsCapabilityId: "needs_you_sms_nudges",
    agentDescription:
      "Daily Needs You SMS digest: one text per day listing open Inbox items (off by default, budgeted). Toggle via update_email_settings (needsYouSmsNudges). Email digest is the morning brief.",
  },
  {
    id: "quote_follow_ups",
    settingsCapabilityId: "quote_follow_ups",
    agentDescription:
      "Automated quote follow-up emails when enabled (opt-in). Configurable via update_email_settings (quoteFollowUps).",
  },
  {
    id: "payment_reminders",
    settingsCapabilityId: "payment_reminders",
    agentDescription:
      "Automated payment reminder emails when enabled (opt-in). Configurable via update_email_settings (paymentReminders).",
  },
];

/** Short agent-facing labels for always-on / ungated tools. */
export const ALWAYS_ON_TOOL_PROMPT_LABELS: Record<string, string> = {
  get_today_schedule: "today's book / what's on today",
  get_upcoming_bookings: "upcoming jobs",
  lookup_customer: "customer lookup / history",
  get_customer_summary: "how my customers are doing / who to check in with",
  list_recent_quotes: "recent quotes",
  list_recent_invoices: "recent invoices",
  get_service_menu: "service menu",
  get_business_snapshot: "earnings / business snapshot",
  get_profit_breakdown: "profit / tips vs expenses chart",
  get_revenue_by_customer: "revenue by customer chart",
  get_storefront_views: "storefront page views chart",
  get_growth_check: "how to grow / get more customers (their numbers plus ranked moves)",
  send_booking_page_kit: "text the owner their booking link and QR code",
  get_link_check: "whether my booking page is claimed and getting visitors, and what to do next",
  send_claim_link: "a fresh link to claim the booking page Village built for me",
  text_founder: "text Avery about door hangers or flyers, setting Village up on my website, or a time to set up card payments",
  get_billing_link: "a link to upgrade, update the card, or keep Vinny working past included tasks",
  get_crew_costs: "crew cost expenses chart (P&L)",
  get_crew_payroll: "what I owe my crew and for which jobs (owed, paid, waiting on my OK)",
  get_crew_roster: "crew roster",
  get_crew_schedule: "which crew are on which upcoming jobs",
  record_provider_fact: "remember facts about the business",
  get_inbox_briefing: "morning rundown / what should I look at",
  list_needs_you: "waiting on my decision",
  list_unread_customer_threads: "who texted that I have not answered",
  get_availability: "saved weekly working hours",
  get_todo_list: "today's to-do list / work through my list",
  focus_todo_item: "focus the next to-do item",
  update_todo_item: "mark a to-do item done, deferred, or dismissed",
  update_email_settings:
    "save their Google or Yelp review link and where review requests go; email digest / automation settings (incl. Needs You SMS nudges)",
  manage_suppression: "email suppression list",
  get_email_stats: "outbound email stats",
  get_messaging_policy: "what Village is sending this provider's customers",
  explain_suppression: "why a customer did not get a message",
  get_booking_page_status: "what's missing from my booking page",
};

/** Short agent-facing labels for capability-gated tool groups. */
export const AGENT_CAPABILITY_PROMPT_LABELS: Record<string, string> = {
  customer_messaging: "relay to customers/crew, recall memory, share email threads",
  quotes: "draft/send quotes, scheduling on quotes, extract line items from text/photos",
  invoices: "draft/send invoices, update customer contact",
  calendar_invites: "send / reschedule / cancel calendar invites, lock standing plans, move booked jobs",
  job_updates: "mark jobs on-the-way, complete, or cancel",
  notes_and_expenses: "client notes, job expenses, allocate expenses, expense summary",
  availability: "update weekly hours; block a day off or vacation dates on the booking page, list and remove them (time off previews first, saves after they confirm)",
  data_import: "import customer spreadsheet, undo import",
  seasonal_outreach: "draft and approve seasonal outreach",
  review_requests_agent: "send review requests after payment",
  settings_changes: "propose a settings change and apply it only after the provider confirms",
  crew_changes: "mark crew pay paid, add or remove crew on a job (preview, then apply after the provider confirms)",
  booking_page: "set up and change the booking page: services and prices, service area, headline, description, logo, before and after job photos (preview first, save after they confirm)",
};

/**
 * Extra compose tools that are always available to providers but sit outside
 * ALWAYS_ON_PROVIDER_TOOLS / AGENT_CAPABILITIES (shared or draft helpers).
 * Must stay listed so catalog↔compose parity passes.
 */
export const PROVIDER_COMPOSE_EXTRA_TOOLS = new Set([
  "photo_triage",
]);

export const PROVIDER_COMPOSE_EXTRA_PROMPT_LABELS: Record<string, string> = {
  photo_triage: "triage job/receipt photos",
};
