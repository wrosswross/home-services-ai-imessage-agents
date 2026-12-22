import { ACTIVE_DISPATCH_STATUS_FILTER } from "@/records/lib/crew/dispatch-status";
import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";
import {
  countMalformedNeedsYouRows,
  NeedsYouListResponseSchema,
  type NeedsYouListResponse,
  type NeedsYouRecentCompletion,
  type NeedsYouRow,
  isOlderNeedsYouRow,
} from "@/records/lib/inbox/types";
import { prisma } from "@/records/lib/prisma";

import { selectActionableDeclinedDispatches } from "./declined-dispatches";
import { isUnresolvedInvoiceStatus, UNRESOLVED_INVOICE_STATUSES } from "./invoices";
import { contactDelivery } from "./lanes";

import {
  mapBookingAction,
  mapCommsTaskAction,
  mapContactRepairAction,
  mapCrewIssueAction,
  mapInvoiceAction,
  mapJobCloseoutAction,
  mapQuoteAction,
  mapRescheduleAction,
} from "./map-action";
import { recommendNext } from "./recommend-next";
import {
  attentionBookingHref,
  attentionInvoiceHref,
  attentionQuoteHref,
  attentionTaskHref,
} from "./hrefs";
import type {
  AttentionCandidate,
  AttentionDelivery,
  AttentionResponse,
  AttentionSignal,
  AttentionUpdate,
} from "./types";
import { formatPhonesInText } from "@/records/lib/format/phone";

const EMPTY_COMMS: NeedsYouListResponse = {
  items: [],
  recommendedItemId: null,
  recentCompletions: [],
};

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function toMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function hasContact(phone: string | null | undefined, email: string | null | undefined): boolean {
  return Boolean(phone?.trim() || email?.trim());
}

function commsSignal(kind: NeedsYouRow["kind"]): AttentionSignal {
  if (kind === "crew_attention") return "crew_request";
  if (kind === "quote_requested" || kind === "callback_requested" || kind === "confirm_send") {
    return "customer_request";
  }
  return "domain";
}

async function loadCommsNeedsYou(tenantId: string): Promise<{
  payload: NeedsYouListResponse;
  available: boolean;
}> {
  try {
    const response = await signedCommsFetch(tenantId, "/api/inbox/needs-you", {
      method: "GET",
    });
    if (!response.ok) return { payload: EMPTY_COMMS, available: false };
    const raw: unknown = await response.json();
    const parsed = NeedsYouListResponseSchema.safeParse(raw);
    if (!parsed.success) return { payload: EMPTY_COMMS, available: false };
    // Rows of a kind Village doesn't know yet are dropped quietly. A row
    // that isn't a task at all means the payload is broken: keep what parsed,
    // never invent anything from the rest, and say comms is unavailable.
    return { payload: parsed.data, available: countMalformedNeedsYouRows(raw) === 0 };
  } catch (error) {
    if (error instanceof CommsNotConfiguredError) {
      return { payload: EMPTY_COMMS, available: false };
    }
    return { payload: EMPTY_COMMS, available: false };
  }
}

/**
 * comms flags stale items and test leads. They
 * stay open but leave every count, badge and Vinny/MCP list; the Needs You
 * list shows them under "Older".
 */
export function splitOlderCommsRows(items: NeedsYouRow[]): {
  counted: NeedsYouRow[];
  older: NeedsYouRow[];
} {
  const counted: NeedsYouRow[] = [];
  const older: NeedsYouRow[] = [];
  for (const row of items) {
    if (row.status === "awaiting_outcome" || row.status === "resolved" || row.status === "dismissed") {
      continue;
    }
    (isOlderNeedsYouRow(row) ? older : counted).push(row);
  }
  return { counted, older };
}

export function candidatesFromComms(items: NeedsYouRow[]): AttentionCandidate[] {
  return items
    .filter(
      (row) =>
        row.status !== "awaiting_outcome" &&
        row.status !== "resolved" &&
        row.status !== "dismissed",
    )
    .map((row) => {
      const action = mapCommsTaskAction(row);
      const entityKind = row.draftDocument?.kind ?? "task";
      return {
        id: row.id,
        source: "comms_task" as const,
        action,
        title: formatPhonesInText(row.title),
        preview: row.preview,
        href: attentionTaskHref(row.id),
        createdAt: row.sentAt,
        taskId: row.id,
        entityKind,
        entityId: row.draftDocument?.id ?? row.id,
        amountCents: row.draftDocument?.totalCents ?? null,
        signal: commsSignal(row.kind),
        dueAtMs: null,
        vinny: row.suggestedQuickAction
          ? {
              quickAction: row.suggestedQuickAction,
              referencedConversationId: row.referencedThread?.id ?? null,
              customerActorId: row.referencedThread?.customerActorId ?? null,
            }
          : null,
        facts: [
          { key: "source", value: "comms_task" },
          { key: "taskKind", value: row.kind },
          { key: "taskStatus", value: row.status ?? "open" },
        ],
      };
    });
}

function claimedDocumentIds(items: NeedsYouRow[]): Set<string> {
  const ids = new Set<string>();
  for (const row of items) {
    if (row.draftDocument?.id) ids.add(row.draftDocument.id);
  }
  return ids;
}

type PublicRows = {
  invoices: Array<{
    id: string;
    status: string;
    totalCents: number;
    customerName: string;
    customerEmail: string | null;
    customerPhone: string | null;
    dueAt: Date | null;
    sendFailedAt: Date | null;
    createdAt: Date;
  }>;
  quotes: Array<{
    id: string;
    status: string;
    totalCents: number;
    customerName: string;
    customerEmail: string | null;
    customerPhone: string | null;
    createdAt: Date;
  }>;
  requestedBookings: Array<{
    id: string;
    customerName: string | null;
    scheduledAt: Date;
    createdAt: Date;
    holdExpiresAt: Date | null;
    customerPhone: string | null;
    customerEmail: string | null;
    customer: { phone: string | null; email: string | null } | null;
  }>;
  rescheduleBookings: Array<{
    id: string;
    customerName: string | null;
    scheduledAt: Date;
    rescheduleRequestedAt: Date | null;
    createdAt: Date;
  }>;
  rescheduleRequests: Array<{
    id: string;
    createdAt: Date;
    oldStartsAt: Date;
    proposedStartsAt: Date;
    status: string;
    jobDay: { bookingId: string; startsAt: Date };
  }>;
  crewIssues: Array<{
    id: string;
    reason: string;
    createdAt: Date;
    jobDay: { bookingId: string; startsAt: Date };
  }>;
  declinedDispatches: Array<{
    id: string;
    bookingId: string | null;
    jobDayId: string | null;
    scheduledAt: Date;
    declineReason: string | null;
    createdAt: Date;
    clientFirstName: string;
  }>;
  leftoverBookings: Array<{
    id: string;
    customerName: string | null;
    scheduledAt: Date;
    estimatedDurationMin: number | null;
    createdAt: Date;
    status: string;
    addressLine1: string | null;
    city: string | null;
    quotedAmountCents: number | null;
    latitude: number | null;
    longitude: number | null;
    customServiceName: string | null;
    providerService: { name: string } | null;
    serviceOffering: { serviceCategory: { name: string } | null } | null;
    jobDays: Array<{
      id: string;
      startsAt: Date;
      estimatedDurationMin: number | null;
      status: string;
      executionStatus: string | null;
    }>;
  }>;
};

function candidatesFromPublic(
  rows: PublicRows,
  claimedIds: Set<string>,
  now: Date,
): AttentionCandidate[] {
  const candidates: AttentionCandidate[] = [];
  const claimedBookingIds = new Set<string>();

  for (const invoice of rows.invoices) {
    if (claimedIds.has(invoice.id)) continue;
    if (!isUnresolvedInvoiceStatus(invoice.status)) continue;
    const dueAtMs = toMs(invoice.dueAt);
    const isOverdue =
      invoice.status === "overdue" ||
      (invoice.status !== "draft" && dueAtMs != null && dueAtMs < now.getTime());
    const action = mapInvoiceAction({
      status: isOverdue && invoice.status !== "draft" ? "overdue" : invoice.status,
      totalCents: invoice.totalCents,
      sendFailedAt: invoice.sendFailedAt,
      dueAt: invoice.dueAt,
    });
    candidates.push({
      id: invoice.id,
      source: "invoice",
      action,
      title: `Invoice for ${invoice.customerName}`,
      preview: invoice.sendFailedAt
        ? "Delivery failed"
        : isOverdue
          ? "Payment overdue"
          : invoice.status === "draft"
            ? "Draft invoice needs action"
            : "Invoice needs a reminder",
      href: attentionInvoiceHref(invoice.id),
      createdAt: toIso(invoice.createdAt),
      taskId: null,
      entityKind: "invoice",
      entityId: invoice.id,
      amountCents: invoice.totalCents,
      signal: invoice.sendFailedAt ? "delivery_failure" : "domain",
      // Payment due dates are not work-block deadlines.
      dueAtMs: null,
      facts: [
        { key: "source", value: "invoice" },
        { key: "invoiceStatus", value: invoice.status },
        { key: "amountCents", value: String(invoice.totalCents) },
        ...(invoice.sendFailedAt
          ? [{ key: "sendFailedAt", value: toIso(invoice.sendFailedAt) }]
          : []),
      ],
    });
  }

  for (const quote of rows.quotes) {
    if (claimedIds.has(quote.id)) continue;
    candidates.push({
      id: quote.id,
      source: "quote",
      action: mapQuoteAction({ status: quote.status, totalCents: quote.totalCents }),
      title: `Quote for ${quote.customerName}`,
      preview: quote.totalCents > 0 ? "Draft quote ready to send" : "Quote is missing details",
      href: attentionQuoteHref(quote.id),
      createdAt: toIso(quote.createdAt),
      taskId: null,
      entityKind: "quote",
      entityId: quote.id,
      amountCents: quote.totalCents,
      signal: "domain",
      dueAtMs: null,
      facts: [
        { key: "source", value: "quote" },
        { key: "quoteStatus", value: quote.status },
        { key: "amountCents", value: String(quote.totalCents) },
      ],
    });
  }

  for (const booking of rows.requestedBookings) {
    claimedBookingIds.add(booking.id);
    const contact = hasContact(
      booking.customerPhone ?? booking.customer?.phone,
      booking.customerEmail ?? booking.customer?.email,
    );
    const action = contact ? mapBookingAction() : mapContactRepairAction();
    candidates.push({
      id: booking.id,
      source: "booking",
      action,
      title: booking.customerName ? `Booking for ${booking.customerName}` : "Requested booking",
      preview: contact ? "Customer is waiting for a response" : "Missing customer contact",
      href: attentionBookingHref(booking.id),
      createdAt: toIso(booking.createdAt),
      taskId: null,
      entityKind: "booking",
      entityId: booking.id,
      amountCents: null,
      signal: "customer_request",
      dueAtMs: toMs(booking.holdExpiresAt) ?? toMs(booking.scheduledAt),
      facts: [
        { key: "source", value: "booking" },
        { key: "bookingStatus", value: "requested" },
        { key: "scheduledAt", value: toIso(booking.scheduledAt) },
        { key: "hasContact", value: contact ? "true" : "false" },
      ],
    });
  }

  for (const booking of rows.rescheduleBookings) {
    if (claimedBookingIds.has(booking.id)) continue;
    claimedBookingIds.add(booking.id);
    candidates.push({
      id: booking.id,
      source: "reschedule",
      action: mapRescheduleAction(),
      title: booking.customerName ? `Reschedule for ${booking.customerName}` : "Reschedule request",
      preview: "Customer asked to move this job",
      href: attentionBookingHref(booking.id),
      createdAt: toIso(booking.rescheduleRequestedAt ?? booking.createdAt),
      taskId: null,
      entityKind: "booking",
      entityId: booking.id,
      amountCents: null,
      signal: "customer_request",
      dueAtMs: toMs(booking.scheduledAt),
      facts: [
        { key: "source", value: "booking_reschedule" },
        { key: "scheduledAt", value: toIso(booking.scheduledAt) },
      ],
    });
  }

  for (const request of rows.rescheduleRequests) {
    if (claimedBookingIds.has(request.jobDay.bookingId)) continue;
    claimedBookingIds.add(request.jobDay.bookingId);
    candidates.push({
      id: request.id,
      source: "reschedule",
      action: mapRescheduleAction(),
      title: "Schedule review",
      preview: `Proposed move to ${toIso(request.proposedStartsAt)}`,
      href: attentionBookingHref(request.jobDay.bookingId),
      createdAt: toIso(request.createdAt),
      taskId: null,
      entityKind: "booking",
      entityId: request.jobDay.bookingId,
      amountCents: null,
      signal: "customer_request",
      dueAtMs: toMs(request.jobDay.startsAt),
      facts: [
        { key: "source", value: "job_day_reschedule" },
        { key: "rescheduleStatus", value: request.status },
        { key: "oldStartsAt", value: toIso(request.oldStartsAt) },
        { key: "proposedStartsAt", value: toIso(request.proposedStartsAt) },
      ],
    });
  }

  for (const issue of rows.crewIssues) {
    candidates.push({
      id: issue.id,
      source: "crew_issue",
      action: mapCrewIssueAction(),
      title: "Crew issue",
      preview: issue.reason,
      href: attentionBookingHref(issue.jobDay.bookingId),
      createdAt: toIso(issue.createdAt),
      taskId: null,
      entityKind: "crew",
      entityId: issue.id,
      amountCents: null,
      signal: "crew_request",
      dueAtMs: toMs(issue.jobDay.startsAt),
      facts: [
        { key: "source", value: "job_execution_issue" },
        { key: "issueReason", value: issue.reason },
        { key: "startsAt", value: toIso(issue.jobDay.startsAt) },
      ],
    });
  }

  for (const dispatch of rows.declinedDispatches) {
    const href = dispatch.bookingId ? attentionBookingHref(dispatch.bookingId) : `/dashboard/crew`;
    candidates.push({
      id: dispatch.id,
      source: "crew_dispatch",
      action: mapCrewIssueAction(),
      title: `${dispatch.clientFirstName}: crew declined`,
      preview: dispatch.declineReason ?? "Assigned crew declined this job",
      href,
      createdAt: toIso(dispatch.createdAt),
      taskId: null,
      entityKind: "crew",
      entityId: dispatch.id,
      amountCents: null,
      signal: "crew_request",
      dueAtMs: toMs(dispatch.scheduledAt),
      facts: [
        { key: "source", value: "crew_dispatch" },
        { key: "dispatchStatus", value: "declined" },
        { key: "scheduledAt", value: toIso(dispatch.scheduledAt) },
      ],
    });
  }

  for (const booking of rows.leftoverBookings) {
    if (claimedBookingIds.has(booking.id)) continue;
    const openDay =
      booking.jobDays.find((day) => day.status !== "completed") ??
      booking.jobDays[booking.jobDays.length - 1] ??
      null;
    const durationMin = openDay?.estimatedDurationMin ?? booking.estimatedDurationMin ?? 60;
    const start = openDay?.startsAt ?? booking.scheduledAt;
    const endMs = start.getTime() + durationMin * 60_000;
    if (endMs >= now.getTime()) continue;
    claimedBookingIds.add(booking.id);
    const started =
      booking.status === "in_progress" ||
      booking.jobDays.some(
        (day) =>
          day.status === "in_progress" ||
          day.executionStatus === "active" ||
          day.executionStatus === "paused",
      );
    const service =
      booking.providerService?.name ??
      booking.customServiceName ??
      booking.serviceOffering?.serviceCategory?.name ??
      "Job";
    const customer = booking.customerName?.trim() || "Customer";
    candidates.push({
      id: `job_closeout:${booking.id}`,
      source: "booking",
      action: mapJobCloseoutAction(),
      title: `${customer} · ${service}`,
      preview: started ? "Started · not finished" : "Still open · scheduled earlier",
      href: attentionBookingHref(booking.id),
      createdAt: toIso(booking.createdAt),
      taskId: null,
      entityKind: "booking",
      entityId: booking.id,
      amountCents: booking.quotedAmountCents,
      signal: "domain",
      dueAtMs: endMs,
      facts: [
        { key: "source", value: "job_closeout" },
        { key: "bookingStatus", value: booking.status },
        { key: "closeoutPhase", value: started ? "started" : "never_started" },
        { key: "scheduledAt", value: toIso(start) },
        { key: "jobDayId", value: openDay?.id ?? "" },
        { key: "address", value: [booking.addressLine1, booking.city].filter(Boolean).join(", ") },
        { key: "latitude", value: booking.latitude != null ? String(booking.latitude) : "" },
        { key: "longitude", value: booking.longitude != null ? String(booking.longitude) : "" },
      ],
    });
  }

  return candidates;
}

function updatesFromCompletions(completions: NeedsYouRecentCompletion[]): AttentionUpdate[] {
  return completions.map((item) => ({
    id: item.id,
    title: item.title,
    completedAt: item.completedAt,
    kind: item.kind,
    status: item.status,
    href: attentionTaskHref(item.id),
  }));
}

async function loadPublicRows(providerProfileId: string, now: Date): Promise<PublicRows> {
  const [
    invoices,
    quotes,
    requestedBookings,
    rescheduleBookings,
    rescheduleRequests,
    crewIssues,
    declinedDispatchRows,
    activeDispatches,
    leftoverBookings,
  ] = await Promise.all([
    prisma.invoice.findMany({
      where: {
        providerProfileId,
        status: { in: [...UNRESOLVED_INVOICE_STATUSES] },
        OR: [
          { status: "overdue" },
          { status: "draft" },
          { sendFailedAt: { not: null } },
          { status: { in: ["sent", "viewed"] }, dueAt: { lt: now } },
        ],
      },
      select: {
        id: true,
        status: true,
        totalCents: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        dueAt: true,
        sendFailedAt: true,
        createdAt: true,
      },
    }),
    prisma.quote.findMany({
      where: { providerProfileId, status: "draft" },
      select: {
        id: true,
        status: true,
        totalCents: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        createdAt: true,
      },
    }),
    prisma.booking.findMany({
      where: { providerProfileId, status: "requested" },
      select: {
        id: true,
        customerName: true,
        scheduledAt: true,
        createdAt: true,
        holdExpiresAt: true,
        customerPhone: true,
        customerEmail: true,
        customer: { select: { phone: true, email: true } },
      },
    }),
    prisma.booking.findMany({
      where: { providerProfileId, rescheduleStatus: "pending" },
      select: {
        id: true,
        customerName: true,
        scheduledAt: true,
        rescheduleRequestedAt: true,
        createdAt: true,
      },
    }),
    prisma.jobDayRescheduleRequest.findMany({
      where: {
        providerProfileId,
        status: { in: ["pending", "needs_attention"] },
      },
      select: {
        id: true,
        createdAt: true,
        oldStartsAt: true,
        proposedStartsAt: true,
        status: true,
        jobDay: { select: { bookingId: true, startsAt: true } },
      },
    }),
    prisma.jobExecutionIssue.findMany({
      where: { providerProfileId, status: "open" },
      select: {
        id: true,
        reason: true,
        createdAt: true,
        jobDay: { select: { bookingId: true, startsAt: true } },
      },
    }),
    prisma.crewDispatch.findMany({
      where: { providerProfileId, dispatchStatus: "declined" },
      select: {
        id: true,
        bookingId: true,
        jobDayId: true,
        scheduledAt: true,
        declineReason: true,
        createdAt: true,
        clientFirstName: true,
        booking: { select: { status: true } },
        jobDay: { select: { bookingId: true, booking: { select: { status: true } } } },
      },
    }),
    prisma.crewDispatch.findMany({
      where: {
        providerProfileId,
        dispatchStatus: ACTIVE_DISPATCH_STATUS_FILTER,
      },
      select: {
        id: true,
        bookingId: true,
        jobDayId: true,
        dispatchStatus: true,
      },
    }),
    prisma.booking.findMany({
      where: {
        providerProfileId,
        status: { in: ["accepted", "escrow_funded", "in_progress"] },
        scheduledAt: { lt: now },
      },
      select: {
        id: true,
        customerName: true,
        scheduledAt: true,
        estimatedDurationMin: true,
        createdAt: true,
        status: true,
        addressLine1: true,
        city: true,
        quotedAmountCents: true,
        latitude: true,
        longitude: true,
        customServiceName: true,
        providerService: { select: { name: true } },
        serviceOffering: { select: { serviceCategory: { select: { name: true } } } },
        jobDays: {
          select: {
            id: true,
            startsAt: true,
            estimatedDurationMin: true,
            status: true,
            executionStatus: true,
          },
          orderBy: { startsAt: "asc" },
        },
      },
    }),
  ]);

  const declinedDispatches = selectActionableDeclinedDispatches(
    declinedDispatchRows,
    activeDispatches,
  );

  return {
    invoices,
    quotes,
    requestedBookings,
    rescheduleBookings,
    rescheduleRequests,
    crewIssues,
    declinedDispatches,
    leftoverBookings: leftoverBookings.map((booking) => ({
      ...booking,
      latitude: Number(booking.latitude),
      longitude: Number(booking.longitude),
    })),
  };
}

function deliveryByEntityId(rows: PublicRows): Map<string, AttentionDelivery> {
  const map = new Map<string, AttentionDelivery>();
  const remember = (
    id: string,
    phone: string | null | undefined,
    email: string | null | undefined,
  ) => {
    const delivery = contactDelivery(phone, email);
    if (delivery) map.set(id, delivery);
  };

  for (const invoice of rows.invoices) {
    remember(invoice.id, invoice.customerPhone, invoice.customerEmail);
  }
  for (const quote of rows.quotes) {
    remember(quote.id, quote.customerPhone, quote.customerEmail);
  }
  for (const booking of rows.requestedBookings) {
    remember(
      booking.id,
      booking.customerPhone ?? booking.customer?.phone,
      booking.customerEmail ?? booking.customer?.email,
    );
  }
  return map;
}

/**
 * Combine comms open tasks with live public.* operational state.
 * public.notifications are not read: they stay Updates on their own API.
 *
 * Storefront booking double-count: comms Needs You list rows do not expose
 * bookingId (only detail.booking.id). Deduping requested bookings against
 * comms tasks would invent a join the contract does not support, so both
 * surfaces can appear until comms adds a list-level booking id.
 */
export async function loadAttention(
  providerProfileId: string,
  now: Date = new Date(),
): Promise<AttentionResponse> {
  const [comms, publicRows] = await Promise.all([
    loadCommsNeedsYou(providerProfileId),
    loadPublicRows(providerProfileId, now),
  ]);

  // Every comms row still claims its draft, so an older lead's quote does not
  // come back as a separate public item.
  const claimedIds = claimedDocumentIds(comms.payload.items);
  const { counted, older } = splitOlderCommsRows(comms.payload.items);
  const candidates = [
    ...candidatesFromComms(counted),
    ...candidatesFromPublic(publicRows, claimedIds, now),
  ];

  const ranked = recommendNext(candidates, now);
  const recentCompletions = comms.payload.recentCompletions ?? [];
  const deliveries = deliveryByEntityId(publicRows);
  const tasks = ranked.items.map((item) => {
    const entityId = item.entityId;
    const delivery = entityId ? (deliveries.get(entityId) ?? item.delivery) : item.delivery;
    return { ...item, delivery };
  });

  return {
    tasks,
    updates: updatesFromCompletions(recentCompletions),
    unresolvedCount: ranked.items.length,
    recommendedItemId: ranked.recommendedItemId,
    recommendedAction: ranked.recommendedAction,
    reason: ranked.reason,
    facts: ranked.facts,
    recentCompletions,
    commsAvailable: comms.available,
    older,
  };
}
