import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { buildMcpContextFromAuthInfo, hasMcpScope, type McpContext } from "@/records/lib/mcp/auth";
import { MCP_SCOPES } from "@/records/lib/mcp/env";
import { checkMcpRateLimit, MCP_TOOL_RATE_LIMIT } from "@/records/lib/mcp/rate-limit";
import { recordMcpToolCall } from "@/records/lib/mcp/audit";
import { mcpError } from "@/records/lib/mcp/respond";
import { getBusinessSnapshot } from "@/records/lib/mcp/tools/business-snapshot";
import { getCustomer, getCustomerInputSchema } from "@/records/lib/mcp/tools/get-customer";
import { listCustomers, listCustomersInputSchema } from "@/records/lib/mcp/tools/list-customers";
import { listInvoices, listInvoicesInputSchema } from "@/records/lib/mcp/tools/list-invoices";
import { getRoute, getRouteInputSchema } from "@/records/lib/mcp/tools/get-route";
import { listJobs, listJobsInputSchema } from "@/records/lib/mcp/tools/list-jobs";
import { listQuotes, listQuotesInputSchema } from "@/records/lib/mcp/tools/list-quotes";
import { getAvailability, getAvailabilityInputSchema } from "@/records/lib/mcp/tools/get-availability";
import { getInvoice, getInvoiceInputSchema } from "@/records/lib/mcp/tools/get-invoice";
import { getQuote, getQuoteInputSchema } from "@/records/lib/mcp/tools/get-quote";
import { getVinnyActivity } from "@/records/lib/mcp/tools/get-vinny-activity";
import { listNeedsYou, listNeedsYouInputSchema } from "@/records/lib/mcp/tools/list-needs-you";
import { listServices } from "@/records/lib/mcp/tools/list-services";
import { getGrowthCheck } from "@/records/lib/mcp/tools/get-growth-check";
import { getSeasonRelaunch } from "@/records/lib/mcp/tools/get-season-relaunch";
import { getMarketingKit } from "@/records/lib/mcp/tools/get-marketing-kit";
import {
  addCustomerNote,
  addCustomerNoteInputSchema,
  createCustomer,
  createCustomerInputSchema,
  createJob,
  createJobInputSchema,
  draftInvoice,
  draftInvoiceInputSchema,
  draftQuote,
  draftQuoteInputSchema,
  updateCustomer,
  updateCustomerInputSchema,
  updateDraft,
  updateDraftInputSchema,
} from "@/records/lib/mcp/tools/write-tools";
import {
  confirmSend,
  confirmSendInputSchema,
  prepareSend,
  prepareSendInputSchema,
} from "@/records/lib/mcp/tools/send-tools";
import {
  confirmCrewChange,
  confirmCrewChangeInputSchema,
  getCrewPay,
  getCrewPayInputSchema,
  listCrew,
  listCrewAssignments,
  listCrewAssignmentsInputSchema,
  listCrewInputSchema,
  prepareCrewChange,
  prepareCrewChangeInputSchema,
} from "@/records/lib/mcp/tools/crew-tools";
import { DRAFT_WRITE_TOOL } from "@/records/lib/mcp/write-support";
import {
  cancelJob,
  cancelJobInputSchema,
  recordPayment,
  recordPaymentInputSchema,
  setPaymentNote,
  setPaymentNoteInputSchema,
  updateJob,
  updateJobInputSchema,
  voidInvoice,
  voidInvoiceInputSchema,
  withdrawQuote,
  withdrawQuoteInputSchema,
} from "@/records/lib/mcp/tools/record-tools";
import { registerBookingPageTools } from "@/records/lib/mcp/register-booking-page-tools";

type Extra = { authInfo?: AuthInfo };

/** Directory reviewers (Claude, ChatGPT) require these hints on every tool. */
const READ_ONLY_TOOL = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Builds a preview and a confirmation token; changes nothing. */
const SEND_PREVIEW_TOOL = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/**
 * Messages a customer: reaches outside Village and can't be unsent, so it is
 * marked destructive and Claude asks before every call.
 */
const SEND_TOOL = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} as const;

/**
 * Changes payroll records or crew on a job (and can text the crew member), so
 * Claude asks before every call.
 */
const CREW_CHANGE_TOOL = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} as const;

/**
 * Changes a record in a way that is hard to take back (a cancelled job, a
 * voided invoice, a payment on the books), so Claude asks before each call.
 * Nothing reaches the customer.
 */
const RECORD_CHANGE_TOOL = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;

type McpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

type McpToolResultShape =
  | { content: McpContentBlock[] }
  | { isError: true; content: { type: "text"; text: string }[] };

export async function withMcpToolContext(
  toolName: string,
  extra: Extra,
  run: (ctx: McpContext) => Promise<McpToolResultShape>,
): Promise<McpToolResultShape> {
  if (!extra.authInfo) {
    return mcpError(
      "Not authenticated. Reconnect your Village MCP connector and complete consent.",
    );
  }

  const ctx = await buildMcpContextFromAuthInfo(extra.authInfo);
  if (!ctx) {
    return mcpError(
      "Could not resolve your Village provider account from this token. Reconnect and grant village:read, or confirm you have a provider profile.",
    );
  }

  if (!hasMcpScope(ctx, MCP_SCOPES.read) && !hasMcpScope(ctx, MCP_SCOPES.write)) {
    return mcpError("This token is missing village:read. Reconnect and grant read access.");
  }

  const startedAt = Date.now();
  const rateKey = `mcp:${ctx.grantId ?? ctx.stytchUserId}`;
  const limited = await checkMcpRateLimit(
    rateKey,
    MCP_TOOL_RATE_LIMIT.max,
    MCP_TOOL_RATE_LIMIT.windowMs,
  );
  if (!limited.ok) {
    await recordMcpToolCall(ctx, toolName, "rate_limited", startedAt);
    return mcpError(
      `Rate limit exceeded (60 tool calls per minute). Try again in ${limited.retryAfterSec} seconds.`,
      { retryAfterSec: limited.retryAfterSec },
    );
  }

  try {
    const result = await run(ctx);
    await recordMcpToolCall(ctx, toolName, "isError" in result ? "error" : "ok", startedAt);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected error";
    console.error("[mcp] tool error", message);
    await recordMcpToolCall(ctx, toolName, "error", startedAt);
    return mcpError(
      "Something went wrong running that tool. Try again, or use the Village dashboard if it keeps failing.",
    );
  }
}

export function registerMcpTools(server: McpServer): void {
  server.registerTool(
    "get_business_snapshot",
    {
      title: "Get business snapshot",
      description:
        "Use this first when the provider asks how their business is doing. Returns business name, plan, storefront URL, this week's job count, outstanding invoice total, and pending quote count (Quote rows in sent/viewed — use list_quotes for details, not list_jobs). Provider-scoped; no arguments.",
      inputSchema: {},
      annotations: { title: "Get business snapshot", ...READ_ONLY_TOOL },
    },
    async (_args, extra) =>
      withMcpToolContext("get_business_snapshot", extra, (ctx) => getBusinessSnapshot(ctx)),
  );

  server.registerTool(
    "list_jobs",
    {
      title: "List jobs",
      description:
        "List upcoming or past jobs (bookings) for the authenticated provider. Use when asked about schedule, this week, or upcoming work. Defaults to the next 14 days. Returns id, status, scheduledAt (exact instant), scheduledAtLocal (the provider's local time, already converted: show this one as-is), customer, service, and address, plus the provider's timezone. Paginated (max 25). Pass nextCursor for more pages. For quotes, use list_quotes instead of filtering jobs by quote status.",
      inputSchema: listJobsInputSchema,
      annotations: { title: "List jobs", ...READ_ONLY_TOOL },
    },
    async (args, extra) => withMcpToolContext("list_jobs", extra, (ctx) => listJobs(ctx, args)),
  );

  server.registerTool(
    "get_route",
    {
      title: "Route for the day",
      description:
        "One Google Maps link that drives a day's remaining jobs and in-person quote visits in schedule order, starting from wherever the provider is, plus the stop list. Use for 'what's my route', directions for today or tomorrow, or mapping a day's jobs. Defaults to today on the provider's calendar; pass date (YYYY-MM-DD) for another day. Quote visits are on the route and marked quoteVisit: true; say which stops are quote visits. Finished and cancelled jobs are left out. Show googleMapsUrl as a link.",
      inputSchema: getRouteInputSchema,
      annotations: { title: "Route for the day", ...READ_ONLY_TOOL },
    },
    async (args, extra) => withMcpToolContext("get_route", extra, (ctx) => getRoute(ctx, args)),
  );

  server.registerTool(
    "list_quotes",
    {
      title: "List quotes",
      description:
        "List quotes (not bookings) for the authenticated provider. Filter by status (draft, sent, viewed, accepted, declined, expired). Pending snapshot count matches status sent+viewed. Includes amounts and public viewer URLs. Paginated (max 25). Requires a plan that includes quoting.",
      inputSchema: listQuotesInputSchema,
      annotations: { title: "List quotes", ...READ_ONLY_TOOL },
    },
    async (args, extra) => withMcpToolContext("list_quotes", extra, (ctx) => listQuotes(ctx, args)),
  );

  server.registerTool(
    "list_invoices",
    {
      title: "List invoices",
      description:
        "List invoices for the authenticated provider. Filter by status, createdAt (from/to), and dueAt (dueFrom/dueTo). Default sort is actionable (soonest due first) with isOverdue on each row. Includes amounts and public viewer URLs. Paginated (max 25). Requires a plan that includes invoicing.",
      inputSchema: listInvoicesInputSchema,
      annotations: { title: "List invoices", ...READ_ONLY_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("list_invoices", extra, (ctx) => listInvoices(ctx, args)),
  );

  server.registerTool(
    "list_customers",
    {
      title: "List customers",
      description:
        "List CRM customers for the authenticated provider. Search with q (name/email/phone). Pass lapseDays to find customers with no jobs yet or whose last job is older than N days; add bookedBefore=true to keep only people who have hired the business (win-back lists). Returns jobsCount, lastJobAt, totalCents. Paginated (max 25).",
      inputSchema: listCustomersInputSchema,
      annotations: { title: "List customers", ...READ_ONLY_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("list_customers", extra, (ctx) => listCustomers(ctx, args)),
  );

  server.registerTool(
    "get_customer",
    {
      title: "Get customer",
      description:
        "Get one CRM customer by UUID, including recent jobs (up to 10, each with scheduledAtLocal in the provider's local time) and open quote/invoice counts. Use after list_customers when you need history for a specific customer. Provider-scoped.",
      inputSchema: getCustomerInputSchema,
      annotations: { title: "Get customer", ...READ_ONLY_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("get_customer", extra, (ctx) => getCustomer(ctx, args)),
  );

  server.registerTool(
    "get_quote",
    {
      title: "Get quote",
      description:
        "Get one quote by UUID with its line items, customer contact, totals in cents, status timeline, public viewer URL, and any invoices made from it. Use after list_quotes. Requires a plan that includes quoting.",
      inputSchema: getQuoteInputSchema,
      annotations: { title: "Get quote", ...READ_ONLY_TOOL },
    },
    async (args, extra) => withMcpToolContext("get_quote", extra, (ctx) => getQuote(ctx, args)),
  );

  server.registerTool(
    "get_invoice",
    {
      title: "Get invoice",
      description:
        "Get one invoice by UUID with its line items, customer contact, totals and tip in cents, due/paid dates, isOverdue, the last send failure if any, and the public viewer URL. Use after list_invoices. Requires a plan that includes invoicing.",
      inputSchema: getInvoiceInputSchema,
      annotations: { title: "Get invoice", ...READ_ONLY_TOOL },
    },
    async (args, extra) => withMcpToolContext("get_invoice", extra, (ctx) => getInvoice(ctx, args)),
  );

  server.registerTool(
    "list_needs_you",
    {
      title: "List what needs the provider",
      description:
        "The provider's Needs You queue, most urgent first, exactly as the Village dashboard ranks it: customer messages waiting on a reply, quotes and invoices that need a nudge, jobs needing details. Each item has a reason, the suggested action, whether Vinny can handle it, and a dashboard link. Use when asked what to do next or what needs attention.",
      inputSchema: listNeedsYouInputSchema,
      annotations: { title: "List what needs the provider", ...READ_ONLY_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("list_needs_you", extra, (ctx) => listNeedsYou(ctx, args)),
  );

  server.registerTool(
    "list_services",
    {
      title: "List services",
      description:
        "The provider's active service menu: services (pricing type, price in cents, unit, duration), packages, and add-ons. Use when asked what the business offers or charges.",
      inputSchema: {},
      annotations: { title: "List services", ...READ_ONLY_TOOL },
    },
    async (_args, extra) => withMcpToolContext("list_services", extra, (ctx) => listServices(ctx)),
  );

  server.registerTool(
    "get_availability",
    {
      title: "Get availability",
      description:
        "Open time windows per day for the provider, with booked jobs removed. Dates and HH:MM times are already in the provider's local timezone (returned as timezone); show them as-is. Defaults to the next 7 days.",
      inputSchema: getAvailabilityInputSchema,
      annotations: { title: "Get availability", ...READ_ONLY_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("get_availability", extra, (ctx) => getAvailability(ctx, args)),
  );

  server.registerTool(
    "get_vinny_activity",
    {
      title: "Get Vinny activity",
      description:
        "What Vinny (Village's AI assistant) finished recently, and how many Vinny tasks the provider has used this billing cycle versus their plan's allowance and extra credits.",
      inputSchema: {},
      annotations: { title: "Get Vinny activity", ...READ_ONLY_TOOL },
    },
    async (_args, extra) =>
      withMcpToolContext("get_vinny_activity", extra, (ctx) => getVinnyActivity(ctx)),
  );

  server.registerTool(
    "get_growth_check",
    {
      title: "Get growth check",
      description:
        "Call this first whenever the owner asks how to grow, get more customers, get more jobs, or market their business. Returns their own numbers (booking page views, new bookings and leads in the last 30 days; review requests sent vs reviews received and finished jobs never asked for a review; past customers who have not booked in 90+ days; what is missing from the booking page; instant quote form; referral credit), their booking link and QR image URL, and ranked moves, each with why (built from their numbers) and doNow. Lead with the top one or two moves for this owner, using the numbers in why, then offer to do one now. Give generic tips (Google Business Profile and the like) only after those, as a fallback. Never invent numbers that are not here. No arguments.",
      inputSchema: {},
      annotations: { title: "Get growth check", ...READ_ONLY_TOOL },
    },
    async (_args, extra) =>
      withMcpToolContext("get_growth_check", extra, (ctx) => getGrowthCheck(ctx)),
  );

  server.registerTool(
    "get_season_relaunch",
    {
      title: "Plan next season's relaunch",
      description:
        "Call this first when the owner asks about the slow or off season, getting ready for next season (spring, summer, fall), relaunching, or bringing back / reactivating / reaching out to past or old customers. Looks back 12 months and returns: lastSeason (which months were busy, jobs, customers, repeat customers), timing (when the season starts next and when to start reaching out), toReachOut (last season's customers with nothing booked yet, regulars first: first name, visits, last visit, last service, amount spent, months booked; no phone numbers), alreadyBooked (who is already on next season's schedule), otherContacts (CRM contacts with no job in the last year), the booking link, and doNow. Unlike get_growth_check, nobody is left out for being recent. Never invent customers, numbers or dates that are not here. No arguments.",
      inputSchema: {},
      annotations: { title: "Plan next season's relaunch", ...READ_ONLY_TOOL },
    },
    async (_args, extra) =>
      withMcpToolContext("get_season_relaunch", extra, (ctx) => getSeasonRelaunch(ctx)),
  );

  server.registerTool(
    "get_marketing_kit",
    {
      title: "Get marketing kit",
      description:
        "Everything needed to design a door hanger, postcard, flyer, or yard sign for the owner's business: name, logo URL with pixel size and a low-resolution warning, services with formatted prices, phone, service area, booking link, QR image URL (PNG and SVG), the best two or three reviews as the booking page shows them (first name and last initial), before and after photo URLs already public on the booking page, and printFacts. Also returns small previews of the logo and photos so you can see them. Print rules: a door hanger is about 4.25 x 11 in with a die-cut hole; USPS EDDM postcards must meet the sizes in printFacts.eddmPostcard (a plain 4 x 6 does not qualify); federal law bars putting anything without postage in a mailbox, so door hangers go on doors; put the QR code and the link on every piece; if logo.lowResolutionWarning is set, say so before they print. Only works once the booking page is live. No arguments.",
      inputSchema: {},
      annotations: { title: "Get marketing kit", ...READ_ONLY_TOOL },
    },
    async (_args, extra) =>
      withMcpToolContext("get_marketing_kit", extra, (ctx) => getMarketingKit(ctx)),
  );

  server.registerTool(
    "create_customer",
    {
      title: "Create customer",
      description:
        "Add a customer to the provider's Village CRM. If a customer with the same phone or email already exists, returns that customer instead of creating a duplicate. Requires edit access (village:write).",
      inputSchema: createCustomerInputSchema,
      annotations: { title: "Create customer", ...DRAFT_WRITE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("create_customer", extra, (ctx) => createCustomer(ctx, args)),
  );

  server.registerTool(
    "update_customer",
    {
      title: "Update customer",
      description:
        "Change a customer's name, email, phone or address. Only the fields passed are changed. Requires edit access.",
      inputSchema: updateCustomerInputSchema,
      annotations: { title: "Update customer", ...DRAFT_WRITE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("update_customer", extra, (ctx) => updateCustomer(ctx, args)),
  );

  server.registerTool(
    "add_customer_note",
    {
      title: "Add customer note",
      description:
        "Add a dated private note to a customer. Notes are only visible to the provider. Requires edit access.",
      inputSchema: addCustomerNoteInputSchema,
      annotations: { title: "Add customer note", ...DRAFT_WRITE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("add_customer_note", extra, (ctx) => addCustomerNote(ctx, args)),
  );

  server.registerTool(
    "draft_quote",
    {
      title: "Draft quote",
      description:
        "Create a draft quote. Use list_services for prices and ids. The quote is saved as a draft and is NOT sent to the customer; the provider reviews and sends it in Village. Prices are in cents. The job address comes from the customer unless one is passed, and Village matches it on the map so the quote can be sent later; check addressVerified in the response. If the plan's monthly quote limit is used, the draft is still saved and the response includes a link to Village's plans page. Requires edit access.",
      inputSchema: draftQuoteInputSchema,
      annotations: { title: "Draft quote", ...DRAFT_WRITE_TOOL },
    },
    async (args, extra) => withMcpToolContext("draft_quote", extra, (ctx) => draftQuote(ctx, args)),
  );

  server.registerTool(
    "draft_invoice",
    {
      title: "Draft invoice",
      description:
        "Create a draft invoice from a quote (quoteId), from a job (jobId), or from line items. One invoice per job: if the job (or the same customer and work) already has an open invoice, that one is updated instead of making a second; pass forceNew only when the owner wants a separate invoice. If it can't tell which open invoice is meant, it returns the candidates to ask about. It is NOT sent. Prices are in cents. If the plan's monthly invoice limit is used, the draft is still saved and the response includes a link to Village's plans page. Requires edit access.",
      inputSchema: draftInvoiceInputSchema,
      annotations: { title: "Draft invoice", ...DRAFT_WRITE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("draft_invoice", extra, (ctx) => draftInvoice(ctx, args)),
  );

  server.registerTool(
    "update_draft",
    {
      title: "Update draft quote or invoice",
      description:
        "Edit a quote or invoice in place: notes, valid-until or due date, a quote's job address, a tip, or replace its line items. Any open quote or invoice, sent included, keeping the same number and link (use this to fix an amount, never a second document). Nothing is sent; offer prepare_send if the customer should get the update. Requires edit access.",
      inputSchema: updateDraftInputSchema,
      // Can replace a sent invoice's line items: Claude asks first.
      annotations: { title: "Update draft quote or invoice", ...RECORD_CHANGE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("update_draft", extra, (ctx) => updateDraft(ctx, args)),
  );

  server.registerTool(
    "create_job",
    {
      title: "Create job",
      description:
        "Put a job on the provider's calendar for a local date and start time. The customer is NOT notified; there is no calendar invite or text. Use get_availability first to find an open time. If the time is unusual (night, outside hours, past, far out, very long) or the customer already has a job near it, nothing is saved and it returns the question to ask the owner; call again with confirmUnusual or confirmDuplicate on their yes. Move or cancel it later with update_job or cancel_job. Requires edit access.",
      inputSchema: createJobInputSchema,
      annotations: { title: "Create job", ...DRAFT_WRITE_TOOL },
    },
    async (args, extra) => withMcpToolContext("create_job", extra, (ctx) => createJob(ctx, args)),
  );

  server.registerTool(
    "update_job",
    {
      title: "Update job",
      description:
        "Move a job (date and startTime together), change its length, price, service or address. Multi-day jobs move every day that hasn't started. A draft invoice for the job follows a price change. The customer is NOT notified. An unusual new time comes back as a question for the owner (confirmUnusual), and a time the customer picked themselves needs their agreement first (customerAgreed). Requires edit access.",
      inputSchema: updateJobInputSchema,
      // Moves a live job on the calendar: Claude asks first.
      annotations: { title: "Update job", ...RECORD_CHANGE_TOOL },
    },
    async (args, extra) => withMcpToolContext("update_job", extra, (ctx) => updateJob(ctx, args)),
  );

  server.registerTool(
    "cancel_job",
    {
      title: "Cancel job",
      description:
        "Cancel a job on the provider's calendar. The customer is NOT notified; tell the owner so they can let them know. Finished jobs can't be cancelled. Requires edit access.",
      inputSchema: cancelJobInputSchema,
      annotations: { title: "Cancel job", ...RECORD_CHANGE_TOOL },
    },
    async (args, extra) => withMcpToolContext("cancel_job", extra, (ctx) => cancelJob(ctx, args)),
  );

  server.registerTool(
    "withdraw_quote",
    {
      title: "Withdraw quote",
      description:
        "Take back a quote that shouldn't stand (wrong price, wrong customer, replaced by a new one), with a reason for the owner's records. Its link then says it was withdrawn and it can't be accepted. An accepted quote can't be withdrawn: change or cancel the job instead. To fix a price, use update_draft. Nothing is sent. Requires edit access.",
      inputSchema: withdrawQuoteInputSchema,
      annotations: { title: "Withdraw quote", ...RECORD_CHANGE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("withdraw_quote", extra, (ctx) => withdrawQuote(ctx, args)),
  );

  server.registerTool(
    "void_invoice",
    {
      title: "Void invoice",
      description:
        "Cancel an invoice that shouldn't exist (a duplicate, or billed to the wrong person), with a reason for the owner's records. Its link then says it was withdrawn. A paid invoice can't be voided. To fix an amount, use update_draft instead. Nothing is sent. Requires edit access.",
      inputSchema: voidInvoiceInputSchema,
      annotations: { title: "Void invoice", ...RECORD_CHANGE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("void_invoice", extra, (ctx) => voidInvoice(ctx, args)),
  );

  server.registerTool(
    "record_payment",
    {
      title: "Record payment",
      description:
        "Mark an invoice paid when the customer paid outside Village (cash, check, Venmo, Zelle), with an optional tip and how they paid. Works on drafts too (it stays unsent). Nothing is sent to the customer; for an invoice already sent, its link shows paid. Requires edit access.",
      inputSchema: recordPaymentInputSchema,
      annotations: { title: "Record payment", ...RECORD_CHANGE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("record_payment", extra, (ctx) => recordPayment(ctx, args)),
  );

  server.registerTool(
    "set_payment_note",
    {
      title: "Set payment note",
      description:
        "Save how the provider's customers pay when not by card ('Venmo @tobin', 'cash at the job'). Invoices and payment reminders show it instead of a card button while card payments aren't set up. Requires edit access.",
      inputSchema: setPaymentNoteInputSchema,
      annotations: { title: "Set payment note", ...DRAFT_WRITE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("set_payment_note", extra, (ctx) => setPaymentNote(ctx, args)),
  );

  server.registerTool(
    "prepare_send",
    {
      title: "Preview a send",
      description:
        "Step 1 of 2 for messaging a customer: send a quote, send an invoice, or text a payment reminder for an unpaid invoice. Returns the exact text message, recipients, channels (text and/or email) and a confirmationToken. Nothing is sent. Always show the preview to the provider and wait for an explicit yes before calling confirm_send. Requires edit access.",
      inputSchema: prepareSendInputSchema,
      annotations: { title: "Preview a send", ...SEND_PREVIEW_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("prepare_send", extra, (ctx) => prepareSend(ctx, args)),
  );

  server.registerTool(
    "confirm_send",
    {
      title: "Send to customer",
      description:
        "Step 2 of 2: deliver exactly what prepare_send previewed. Only call this after the provider has seen the preview and said yes in this conversation. The token expires after 10 minutes and works once; if anything changed since the preview, this refuses and asks for a new preview. Requires edit access.",
      inputSchema: confirmSendInputSchema,
      annotations: { title: "Send to customer", ...SEND_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("confirm_send", extra, (ctx) => confirmSend(ctx, args)),
  );

  server.registerTool(
    "list_crew",
    {
      title: "List crew",
      description:
        "The provider's crew: id, name, phone, email, skills and default pay. Use the ids with get_crew_pay, list_crew_assignments and prepare_crew_change.",
      inputSchema: listCrewInputSchema,
      annotations: { title: "List crew", ...READ_ONLY_TOOL },
    },
    async (args, extra) => withMcpToolContext("list_crew", extra, (ctx) => listCrew(ctx, args)),
  );

  server.registerTool(
    "get_crew_pay",
    {
      title: "Get crew pay",
      description:
        "What the provider owes their crew and for which jobs, matching Crew > Payroll in Village. Use for 'how much do I owe my crew', 'what do I owe Alex', or who got paid. Default window=outstanding is everything still owed. window=range with from/to (YYYY-MM-DD job days) also shows what was paid. Each job line has a dispatchId for prepare_crew_change. Also lists pay waiting on the owner to approve hours, and finished jobs payroll skips because the crew part was never marked done. Show the summary as-is.",
      inputSchema: getCrewPayInputSchema,
      annotations: { title: "Get crew pay", ...READ_ONLY_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("get_crew_pay", extra, (ctx) => getCrewPay(ctx, args)),
  );

  server.registerTool(
    "list_crew_assignments",
    {
      title: "List crew on upcoming jobs",
      description:
        "Upcoming jobs with the crew on each one and whether they confirmed. Filter to one crew member. Flags jobs with no crew yet. Times are already in the provider's local time; show them as-is.",
      inputSchema: listCrewAssignmentsInputSchema,
      annotations: { title: "List crew on upcoming jobs", ...READ_ONLY_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("list_crew_assignments", extra, (ctx) => listCrewAssignments(ctx, args)),
  );

  server.registerTool(
    "prepare_crew_change",
    {
      title: "Preview a crew change",
      description:
        "Step 1 of 2 for a crew change: mark crew pay as paid (specific jobs, or everything a person is owed), or add or remove a crew member on a job. Returns exactly what will change and a confirmationToken. Nothing changes yet. Show the preview to the owner and wait for an explicit yes before calling confirm_crew_change. Requires edit access.",
      inputSchema: prepareCrewChangeInputSchema,
      annotations: { title: "Preview a crew change", ...SEND_PREVIEW_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("prepare_crew_change", extra, (ctx) => prepareCrewChange(ctx, args)),
  );

  server.registerTool(
    "confirm_crew_change",
    {
      title: "Make the crew change",
      description:
        "Step 2 of 2: apply exactly what prepare_crew_change previewed. Only call after the owner saw the preview and said yes in this conversation. Adding someone to an upcoming job texts them the details. Marking paid only records it; Village does not send money. The token expires after 10 minutes and works once; if anything changed since the preview, this refuses. Requires edit access.",
      inputSchema: confirmCrewChangeInputSchema,
      annotations: { title: "Make the crew change", ...CREW_CHANGE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("confirm_crew_change", extra, (ctx) => confirmCrewChange(ctx, args)),
  );

  registerBookingPageTools(server, withMcpToolContext);
}
