// Provider-facing capability catalog for Village Settings.
// Each capability maps to agent tools and/or email policy fields. Descriptions
// are keyed for inbox-ui-copy (`settings.cap.<id>.title` / `.desc`).

import type { EmailPolicy } from "@/lib/channels/agentmail/outbound";

export type SettingsSection = "communication" | "email" | "agent";

export type AgentCapabilityDef = {
  id: string;
  section: "agent";
  tools: string[];
};

export type EmailCapabilityDef = {
  id: string;
  section: "email";
  emailKey?: keyof EmailPolicy;
  reviewsKey?: "enabled";
  /** Marketing-style toggles default off unless explicitly true. */
  optInDefault?: boolean;
};

export type CommunicationCapabilityDef = {
  id: string;
  section: "communication";
  kind: "proactive" | "quiet_hours" | "needs_you_sms";
};

export type EmailToggleKeys = keyof EmailPolicy;

export const COMMUNICATION_CAPABILITIES: CommunicationCapabilityDef[] = [
  { id: "proactive_messaging", section: "communication", kind: "proactive" },
  { id: "quiet_hours", section: "communication", kind: "quiet_hours" },
  {
    id: "needs_you_sms_nudges",
    section: "communication",
    kind: "needs_you_sms",
  },
];

export const EMAIL_CAPABILITIES: EmailCapabilityDef[] = [
  { id: "outbound_email", section: "email", emailKey: "outboundEnabled" },
  { id: "quote_delivery", section: "email", emailKey: "quoteDelivery" },
  { id: "invoice_delivery", section: "email", emailKey: "invoiceDelivery" },
  {
    id: "quote_follow_ups",
    section: "email",
    emailKey: "quoteFollowUps",
    optInDefault: true,
  },
  {
    id: "payment_reminders",
    section: "email",
    emailKey: "paymentReminders",
    optInDefault: true,
  },
  {
    id: "job_completion_reports",
    section: "email",
    emailKey: "jobCompletionReport",
  },
  {
    id: "seasonal_outreach_email",
    section: "email",
    emailKey: "seasonalOutreach",
    optInDefault: true,
  },
  { id: "daily_digest", section: "email", emailKey: "dailyDigest" },
  { id: "weekly_digest", section: "email", emailKey: "weeklyDigest" },
  { id: "monthly_digest", section: "email", emailKey: "monthlyDigest" },
  {
    id: "cc_provider_on_emails",
    section: "email",
    emailKey: "ccProviderOnAll",
  },
  {
    id: "review_requests",
    section: "email",
    // Default on. Resolved by isReviewRequestsEnabled, not optInDefault.
    reviewsKey: "enabled",
  },
];

export const AGENT_CAPABILITIES: AgentCapabilityDef[] = [
  {
    id: "customer_messaging",
    section: "agent",
    tools: [
      "relay_to_customer",
      "add_me_to_customer_chat",
      "relay_to_crew",
      "recall_customer",
      "share_email_thread_with_provider",
    ],
  },
  {
    id: "quotes",
    section: "agent",
    tools: [
      "draft_quote",
      "update_quote",
      "withdraw_quote",
      "send_quote",
      "set_quote_scheduling",
      "extract_quote_line_items",
    ],
  },
  {
    id: "invoices",
    section: "agent",
    tools: [
      "draft_invoice",
      "update_invoice",
      "void_invoice",
      "send_invoice",
      "send_payment_reminder",
      "save_payment_note",
      "record_payment",
      "update_customer_contact",
    ],
  },
  {
    id: "calendar_invites",
    section: "agent",
    tools: [
      "send_calendar_invite",
      "reschedule_calendar_invite",
      "cancel_calendar_invite",
      "lock_standing_plan",
      "move_booked_job",
      "settle_route_request",
    ],
  },
  {
    id: "job_updates",
    section: "agent",
    // create_job is here, not under calendar_invites: turning invites off must
    // never stop a job from going on the calendar.
    tools: ["create_job", "check_calendar_visibility", "mark_job_status", "update_job_price"],
  },
  {
    id: "notes_and_expenses",
    section: "agent",
    tools: [
      "record_client_note",
      "add_job_expense",
      "update_expense",
      "delete_expense",
      "allocate_expense_across_jobs",
      "get_expense_summary",
    ],
  },
  {
    id: "availability",
    section: "agent",
    tools: ["update_availability", "set_time_off"],
  },
  {
    id: "data_import",
    section: "agent",
    tools: ["import_customer_spreadsheet", "undo_import"],
  },
  {
    id: "seasonal_outreach",
    section: "agent",
    tools: ["draft_seasonal_outreach", "approve_outreach", "plan_renewals", "settle_plan_renewal"],
  },
  {
    id: "review_requests_agent",
    section: "agent",
    tools: ["send_review_request"],
  },
  {
    id: "settings_changes",
    section: "agent",
    tools: ["propose_settings_change"],
  },
  {
    // Crew pay and staffing writes. Both preview first and apply only after
    // the owner confirms; Village runs the actual write (village-crew.ts).
    id: "crew_changes",
    section: "agent",
    tools: ["mark_crew_paid", "assign_crew_to_job"],
  },
  {
    id: "booking_page",
    section: "agent",
    tools: [
      "update_services",
      "update_service_area",
      "update_page_text",
      "set_logo",
      "add_job_photos",
      "remove_job_photos",
    ],
  },
];

/** Tools that stay available even when capabilities are disabled.
 *  Must not overlap AGENT_CAPABILITIES[*].tools (compose treats always-on as a bypass). */
export const ALWAYS_ON_PROVIDER_TOOLS = new Set([
  "get_today_schedule",
  "get_route",
  "get_upcoming_bookings",
  "get_job_detail",
  "lookup_customer",
  "get_customer_summary",
  "list_recent_quotes",
  "list_recent_invoices",
  "get_autopay_status",
  "get_service_menu",
  "get_business_snapshot",
  "get_profit_breakdown",
  "get_revenue_by_customer",
  "get_storefront_views",
  "get_growth_check",
  "send_booking_page_kit",
  "get_link_check",
  "send_claim_link",
  "text_founder",
  "get_billing_link",
  "get_crew_costs",
  "get_crew_payroll",
  "get_crew_roster",
  "get_crew_schedule",
  "record_provider_fact",
  "get_inbox_briefing",
  "list_needs_you",
  "list_unread_customer_threads",
  "get_availability",
  "get_todo_list",
  "focus_todo_item",
  "update_todo_item",
  "update_email_settings",
  "manage_suppression",
  "get_email_stats",
  "get_messaging_policy",
  "explain_suppression",
  "get_booking_page_status",
  // Leads are on every plan with no flag.
  "get_lead",
  "set_lead_status",
  "undo_lead_status",
  // On only for the rollout list (META_LEAD_ADS_GATED_TOOL_NAMES).
  "get_lead_form_matches",
  "fix_lead_form_match",
  "undo_lead_form_fix",
  // Leads and the funnel are on every plan with no flag.
  "get_lead_funnel",
]);

export const ALL_AGENT_CAPABILITY_IDS = AGENT_CAPABILITIES.map((c) => c.id);

export function findAgentCapabilityForTool(
  toolName: string,
): AgentCapabilityDef | null {
  return AGENT_CAPABILITIES.find((cap) => cap.tools.includes(toolName)) ?? null;
}
