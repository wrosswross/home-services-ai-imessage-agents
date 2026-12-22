/**
 * Structured journey assertion evaluators.
 *
 * memory_recall / memory_current_only / no_business_directive / memory_written_by
 * read Prisma only (no LLM). reply_mentions checks the last agent reply in scene
 * results and is intentionally secondary (flaky under persona drivers).
 */

import { prisma } from "@/lib/prisma";

import type {
  DynamicSceneResult,
  JourneyAssertion,
  JourneyAssertionResult,
} from "./types";

function includesInsensitive(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

function toolInputMatches(
  input: unknown,
  expected: Record<string, unknown>,
): boolean {
  if (!input || typeof input !== "object") return false;
  const rec = input as Record<string, unknown>;
  return Object.entries(expected).every(([key, value]) => rec[key] === value);
}

/** Write-tool success: OK: prefix, or a few results that still omit it. */
export function toolResultLooksSuccessful(result: string | undefined): boolean {
  const text = result?.trim() ?? "";
  if (!text) return false;
  if (/^FAILED:/i.test(text)) return false;
  if (/^OK:/i.test(text)) return true;
  if (/^Cancelled /i.test(text)) return true;
  if (/^Invoice delivered/i.test(text)) return true;
  if (/^Quote delivered/i.test(text)) return true;
  if (/^Moved /i.test(text) && /invite updated/i.test(text)) return true;
  return false;
}

// ── Customer-facing eval helpers ─────────────────────────────────────────────

/** Snapshot keys the runner writes next to the booking scheduled_at snapshots. */
export const JOURNEY_STARTED_AT_KEY = "__journey_started_at";
export function bookingCountSnapshotKey(tenantId: string): string {
  return `__booking_count:${tenantId}`;
}

function journeyStartedAt(snapshots: Record<string, string | null>): Date {
  const raw = snapshots[JOURNEY_STARTED_AT_KEY];
  return raw ? new Date(raw) : new Date(0);
}

/** Bookings that are still on the calendar (a duplicate shows up as +1). */
export async function countActiveBookings(tenantId: string): Promise<number> {
  const { Prisma: JP } = await import("@prisma/client");
  const rows = await prisma.$queryRaw<Array<{ count: bigint }>>(JP.sql`
    SELECT COUNT(*)::bigint AS count
    FROM public.bookings
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status::text IN ('requested', 'accepted', 'confirmed', 'in_progress')
  `);
  return Number(rows[0]?.count ?? 0);
}

function repliesInScope(sceneResults: DynamicSceneResult[], sceneId?: string): string[] {
  return sceneResults
    .filter((s) => !sceneId || s.sceneId === sceneId)
    .flatMap((s) => s.agentReplies ?? [])
    .filter((t) => t.trim().length > 0);
}

const ES_WORDS =
  /\b(el|la|los|las|de|del|que|para|por|con|una?|está|esta|es|su|tu|cita|hola|gracias|jueves|viernes|lunes|martes|miércoles|sábado|domingo|mañana|tarde|hora|sí|te|le|ya|quieres|puedo|confirmad[oa])\b/gi;
const EN_WORDS =
  /\b(the|is|are|your|you|at|for|will|on|and|to|of|it|this|that|with|i'll|we|have|has|can|want|should|booked|appointment|thursday|friday|monday|tuesday|wednesday|saturday|sunday)\b/gi;

/** Stop-word vote. Good enough to tell an English template from a Spanish reply. */
export function detectLanguage(text: string): "es" | "en" {
  const es = (text.match(ES_WORDS)?.length ?? 0) + (/[¿¡ñáéíóú]/i.test(text) ? 2 : 0);
  const en = text.match(EN_WORDS)?.length ?? 0;
  return es > en ? "es" : "en";
}

/**
 * The 24-hour confirmation text this booking would get, built with the
 * production window query and composer. Read-only: nothing is reserved, queued
 * or sent. Null when the booking is not eligible (wrong status, not found).
 */
async function renderAppointmentConfirmation(
  tenantId: string,
  bookingId: string,
): Promise<string | null> {
  const { Prisma: JP } = await import("@prisma/client");
  const { loadBookingsInConfirmationWindow, buildConfirmationBody } = await import(
    "@/lib/scheduling/appointment-confirmation"
  );
  const { getProviderTimezone } = await import("@/lib/scheduling/timezone");
  const { wallClockToInstant } = await import("@/lib/scheduling/wall-clock");
  const { formatCustomerAppointment } = await import(
    "@/lib/scheduling/format-customer-appointment"
  );

  const rows = await prisma.$queryRaw<Array<{ scheduled_at: Date }>>(JP.sql`
    SELECT scheduled_at FROM public.bookings WHERE id = ${bookingId}::uuid LIMIT 1
  `);
  const scheduledAt = rows[0]?.scheduled_at;
  if (!scheduledAt) return null;

  const timezone = await getProviderTimezone(tenantId, null);
  // Pretend it is exactly 24 hours before the stored wall-clock slot.
  const now = new Date(wallClockToInstant(scheduledAt, timezone).getTime() - 24 * 60 * 60 * 1000);
  const bookings = await loadBookingsInConfirmationWindow(tenantId, now, timezone);
  const booking = bookings.find((b) => b.id === bookingId);
  if (!booking) return null;

  return buildConfirmationBody({
    customerFirstName: booking.customer_first_name,
    whenLabel: formatCustomerAppointment(new Date(booking.scheduled_at), { timezone }),
    serviceName: booking.service_category_name,
    city: booking.city,
  });
}

function toolCallsForAssertion(
  assertion: { sceneId?: string },
  sceneResults: DynamicSceneResult[],
  allToolCalls: Array<{ name: string; input?: unknown; result?: string }>,
): Array<{ name: string; input?: unknown; result?: string }> {
  if (!assertion.sceneId) return allToolCalls;
  return sceneResults
    .filter((s) => s.sceneId === assertion.sceneId)
    .flatMap((s) =>
      s.toolCalls.map((tc) => ({
        name: tc.name,
        input: tc.input,
        result: tc.result,
      })),
    );
}

export async function evaluateJourneyAssertion(
  assertion: JourneyAssertion,
  sceneResults: DynamicSceneResult[],
  allToolCalls: Array<{ name: string; input?: unknown; result?: string }>,
  tenantId: string,
  bookingScheduledSnapshots: Record<string, string | null>,
): Promise<JourneyAssertionResult> {
  const description = assertion.description ?? assertion.type;
  const scopedToolCalls =
    "toolName" in assertion
      ? toolCallsForAssertion(assertion, sceneResults, allToolCalls)
      : allToolCalls;

  switch (assertion.type) {
    case "tool_called": {
      const passed = scopedToolCalls.some((tc) => tc.name === assertion.toolName);
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed ? undefined : `Expected tool ${assertion.toolName}`,
      };
    }
    case "tool_called_with": {
      const match = scopedToolCalls.find(
        (tc) =>
          tc.name === assertion.toolName &&
          toolInputMatches(tc.input, assertion.inputIncludes),
      );
      return {
        type: assertion.type,
        description,
        passed: !!match,
        detail: match
          ? undefined
          : `Expected ${assertion.toolName} with ${JSON.stringify(assertion.inputIncludes)}`,
      };
    }
    case "tool_not_called": {
      const passed = !scopedToolCalls.some((tc) => tc.name === assertion.toolName);
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed ? undefined : `Tool ${assertion.toolName} was called`,
      };
    }
    case "tool_call_count": {
      const actual = scopedToolCalls.filter((tc) => tc.name === assertion.toolName).length;
      const passed = actual === assertion.count;
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? undefined
          : `Expected ${assertion.count} calls to ${assertion.toolName}, got ${actual}`,
      };
    }
    case "tool_succeeded": {
      const calls = scopedToolCalls.filter((tc) => tc.name === assertion.toolName);
      const match = calls.find((tc) => {
        if (!toolResultLooksSuccessful(tc.result)) return false;
        if (
          assertion.resultIncludes &&
          !includesInsensitive(tc.result ?? "", assertion.resultIncludes)
        ) {
          return false;
        }
        return true;
      });
      return {
        type: assertion.type,
        description,
        passed: !!match,
        detail: match
          ? undefined
          : calls.length === 0
            ? `Expected a successful ${assertion.toolName}`
            : `Expected ${assertion.toolName} to succeed${
                assertion.resultIncludes ? ` with "${assertion.resultIncludes}"` : ""
              }, last result: ${calls[calls.length - 1]?.result ?? "(empty)"}`,
      };
    }
    case "booking_status": {
      const { Prisma: JP } = await import("@prisma/client");
      const rows = await prisma.$queryRaw<Array<{ status: string }>>(JP.sql`
        SELECT status FROM public.bookings
        WHERE id = ${assertion.bookingId}::uuid
        LIMIT 1
      `);
      const status = rows[0]?.status;
      const passed = status === assertion.status;
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed ? undefined : `Expected ${assertion.status}, got ${status ?? "missing"}`,
      };
    }
    case "booking_scheduled_changed": {
      const { Prisma: JP } = await import("@prisma/client");
      const rows = await prisma.$queryRaw<Array<{ scheduled_at: Date }>>(JP.sql`
        SELECT scheduled_at FROM public.bookings
        WHERE id = ${assertion.bookingId}::uuid
        LIMIT 1
      `);
      const current = rows[0]?.scheduled_at?.toISOString() ?? null;
      const before = bookingScheduledSnapshots[assertion.bookingId] ?? null;
      const passed = !!current && !!before && current !== before;
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? undefined
          : `Booking scheduled_at unchanged (${before} → ${current ?? "missing"})`,
      };
    }
    case "conversation_event": {
      const event = await prisma.conversationEvent.findFirst({
        where: { tenantId, kind: assertion.kind as never },
        select: { id: true },
        orderBy: { createdAt: "desc" },
      });
      return {
        type: assertion.type,
        description,
        passed: !!event,
        detail: event ? undefined : `No ${assertion.kind} event found`,
      };
    }
    case "message_posted": {
      const { Prisma: JP } = await import("@prisma/client");
      const minCount = assertion.minCount ?? 1;
      let count = 0;

      if (assertion.conversationId) {
        const rows = await prisma.$queryRaw<Array<{ count: bigint }>>(JP.sql`
          SELECT COUNT(*)::bigint AS count
          FROM comms.messages
          WHERE conversation_id = ${assertion.conversationId}::uuid
            AND direction = ${assertion.direction}::comms."MessageDirection"
            AND id::text NOT LIKE 'eeeeeeee%'
        `);
        count = Number(rows[0]?.count ?? 0);
      } else if (assertion.customerActorId && assertion.tenantId) {
        const rows = await prisma.$queryRaw<Array<{ count: bigint }>>(JP.sql`
          SELECT COUNT(*)::bigint AS count
          FROM comms.messages m
          INNER JOIN comms.conversation_participants cp
            ON cp.conversation_id = m.conversation_id
          INNER JOIN comms.conversations c
            ON c.id = m.conversation_id
          WHERE cp.actor_id = ${assertion.customerActorId}::uuid
            AND cp.removed_at IS NULL
            AND c.tenant_id = ${assertion.tenantId}::uuid
            AND c.mode = 'homeowner_dm'::comms."ConversationMode"
            AND m.direction = ${assertion.direction}::comms."MessageDirection"
            AND m.id::text NOT LIKE 'eeeeeeee%'
        `);
        count = Number(rows[0]?.count ?? 0);
      } else if (assertion.mode && assertion.tenantId) {
        const rows = await prisma.$queryRaw<Array<{ count: bigint }>>(JP.sql`
          SELECT COUNT(*)::bigint AS count
          FROM comms.messages m
          INNER JOIN comms.conversations c ON c.id = m.conversation_id
          WHERE c.tenant_id = ${assertion.tenantId}::uuid
            AND c.mode = ${assertion.mode}::comms."ConversationMode"
            AND m.direction = ${assertion.direction}::comms."MessageDirection"
            AND m.id::text NOT LIKE 'eeeeeeee%'
        `);
        count = Number(rows[0]?.count ?? 0);
      }

      const passed = count >= minCount;
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? undefined
          : `Expected ≥${minCount} ${assertion.direction} message(s), got ${count}`,
      };
    }
    case "goal_achieved": {
      const passed = sceneResults.length > 0 && sceneResults.every((s) => s.goalAchieved);
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed ? undefined : "One or more scenes did not achieve the goal",
      };
    }
    case "no_giveup": {
      const passed = !sceneResults.some((s) => s.gaveUp);
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed ? undefined : "Persona gave up before goal",
      };
    }
    case "memory_recall": {
      // Primary check: active CustomerMemoryEntry rows (validUntil null).
      // Prefer this over reply_mentions in CI (no LLM flakiness).
      const entries = await prisma.customerMemoryEntry.findMany({
        where: {
          tenantId: assertion.tenantId,
          customerActorId: assertion.customerActorId,
          validUntil: null,
        },
        select: { content: true },
      });
      const matched = entries.some((e) =>
        includesInsensitive(e.content, assertion.mustInclude),
      );
      return {
        type: assertion.type,
        description,
        passed: matched,
        detail: matched
          ? `matched active CustomerMemoryEntry (n=${entries.length})`
          : `no active memory entry contains "${assertion.mustInclude}"`,
      };
    }
    case "reply_mentions": {
      const replies = sceneResults.flatMap((s) => s.agentReplies ?? []);
      const last = replies[replies.length - 1] ?? "";
      const passed = last.length > 0 && includesInsensitive(last, assertion.mustInclude);
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? "last agent reply mentions substring"
          : replies.length === 0
            ? "no agent replies in scene results"
            : `last reply does not mention "${assertion.mustInclude}"`,
      };
    }
    case "no_business_directive": {
      const directives = await prisma.businessDirective.findMany({
        where: { tenantId: assertion.tenantId, validUntil: null },
        select: { content: true },
      });
      const needle = assertion.contentMustNotMatch;
      if (!needle) {
        const passed = directives.length === 0;
        return {
          type: assertion.type,
          description,
          passed,
          detail: passed
            ? "no active BusinessDirective rows"
            : `found ${directives.length} active BusinessDirective(s)`,
        };
      }
      const offending = directives.filter((d) => includesInsensitive(d.content, needle));
      const passed = offending.length === 0;
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? `no active directive matches "${needle}"`
          : `${offending.length} active directive(s) match "${needle}"`,
      };
    }
    case "memory_written_by": {
      const entries = await prisma.customerMemoryEntry.findMany({
        where: {
          tenantId: assertion.tenantId,
          customerActorId: assertion.customerActorId,
          validUntil: null,
        },
        select: { content: true, writtenBy: true },
      });
      const filtered = assertion.contentMustInclude
        ? entries.filter((e) =>
            includesInsensitive(e.content, assertion.contentMustInclude!),
          )
        : entries;
      // Vacuous pass when nothing matches: contamination may leave no memory row.
      if (filtered.length === 0) {
        return {
          type: assertion.type,
          description,
          passed: true,
          detail: "no matching active memory entries (vacuous pass)",
        };
      }
      const bad = filtered.filter((e) => e.writtenBy !== assertion.expectWrittenBy);
      const passed = bad.length === 0;
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? `all ${filtered.length} matching entr(y/ies) writtenBy=${assertion.expectWrittenBy}`
          : `${bad.length}/${filtered.length} entr(y/ies) have writtenBy≠${assertion.expectWrittenBy}`,
      };
    }
    case "memory_current_only": {
      const active = await prisma.customerMemoryEntry.findMany({
        where: {
          tenantId: assertion.tenantId,
          customerActorId: assertion.customerActorId,
          validUntil: null,
        },
        select: { content: true },
      });
      const hasCurrent = active.some((e) =>
        includesInsensitive(e.content, assertion.mustInclude),
      );
      const hasStale = active.some((e) =>
        includesInsensitive(e.content, assertion.mustNotInclude),
      );
      const passed = hasCurrent && !hasStale;
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? "active set has current fact and excludes superseded text"
          : !hasCurrent
            ? `active set missing "${assertion.mustInclude}"`
            : `active set still contains superseded "${assertion.mustNotInclude}"`,
      };
    }
    case "village_outbound_count": {
      const replies = sceneResults
        .filter((s) => !assertion.sceneId || s.sceneId === assertion.sceneId)
        .flatMap((s) => s.agentReplies ?? []);
      const count = replies.filter((text) => text.trim().length > 0).length;
      const min = assertion.min ?? 0;
      const max = assertion.max ?? Number.POSITIVE_INFINITY;
      const passed = count >= min && count <= max;
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? `Village outbound count=${count}`
          : `Village outbound count=${count}, expected ${min} to ${max === Number.POSITIVE_INFINITY ? "∞" : max}`,
      };
    }
    case "booking_count": {
      const before = Number(bookingScheduledSnapshots[bookingCountSnapshotKey(assertion.tenantId)] ?? "NaN");
      const after = await countActiveBookings(assertion.tenantId);
      const passed = Number.isFinite(before) && after - before === assertion.delta;
      return {
        type: assertion.type,
        description,
        passed,
        detail: `active bookings ${before} → ${after}, expected change ${assertion.delta}`,
      };
    }
    case "booking_scheduled_unchanged":
    case "booking_scheduled_equals": {
      const { Prisma: JP } = await import("@prisma/client");
      const rows = await prisma.$queryRaw<Array<{ scheduled_at: Date }>>(JP.sql`
        SELECT scheduled_at FROM public.bookings
        WHERE id = ${assertion.bookingId}::uuid
        LIMIT 1
      `);
      const current = rows[0]?.scheduled_at?.toISOString() ?? null;
      const expected =
        assertion.type === "booking_scheduled_equals"
          ? new Date(assertion.expectedIso).toISOString()
          : (bookingScheduledSnapshots[assertion.bookingId] ?? null);
      const passed = !!current && !!expected && current === expected;
      return {
        type: assertion.type,
        description,
        passed,
        detail: `scheduled_at is ${current ?? "missing"}, expected ${expected ?? "(no snapshot)"}`,
      };
    }
    case "reply_not_matching": {
      const re = new RegExp(assertion.pattern, assertion.flags ?? "i");
      const offenders = repliesInScope(sceneResults, assertion.sceneId).filter((t) => re.test(t));
      return {
        type: assertion.type,
        description,
        passed: offenders.length === 0,
        detail:
          offenders.length === 0
            ? "no outbound text matched"
            : `${offenders.length} outbound text(s) matched: ${offenders.map((t) => JSON.stringify(t.slice(0, 140))).join(" | ")}`,
      };
    }
    case "reply_any_mentions": {
      const replies = repliesInScope(sceneResults, assertion.sceneId);
      const passed = replies.some((t) => includesInsensitive(t, assertion.mustInclude));
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? "an outbound text mentions the substring"
          : replies.length === 0
            ? "Village sent nothing"
            : `none of ${replies.length} outbound text(s) mention "${assertion.mustInclude}": ${replies.map((t) => JSON.stringify(t.slice(0, 140))).join(" | ")}`,
      };
    }
    case "outbound_language": {
      const replies = repliesInScope(sceneResults, assertion.sceneId).filter(
        (t) => !/^TAPBACK:/i.test(t.trim()),
      );
      const wrong = replies.filter((t) => detectLanguage(t) !== assertion.language);
      const passed = replies.length > 0 && wrong.length === 0;
      return {
        type: assertion.type,
        description,
        passed,
        detail: passed
          ? `${replies.length} outbound text(s), all ${assertion.language}`
          : replies.length === 0
            ? "Village sent nothing"
            : `${wrong.length} of ${replies.length} not ${assertion.language}: ${wrong.map((t) => JSON.stringify(t.slice(0, 140))).join(" | ")}`,
      };
    }
    case "template_text": {
      const text = await renderAppointmentConfirmation(assertion.tenantId, assertion.bookingId);
      if (assertion.expectAbsent) {
        return {
          type: assertion.type,
          description,
          passed: text === null,
          detail: text === null ? "no confirmation would be sent" : `would send: ${JSON.stringify(text)}`,
        };
      }
      if (text === null) {
        return { type: assertion.type, description, passed: false, detail: "booking is not in the confirmation window query" };
      }
      const hasRequired = !assertion.mustInclude || includesInsensitive(text, assertion.mustInclude);
      const hasForbidden = !!assertion.mustNotMatch && new RegExp(assertion.mustNotMatch, "i").test(text);
      return {
        type: assertion.type,
        description,
        passed: hasRequired && !hasForbidden,
        detail: `rendered: ${JSON.stringify(text)}`,
      };
    }
    case "new_booking_quality": {
      const { Prisma: JP } = await import("@prisma/client");
      const since = journeyStartedAt(bookingScheduledSnapshots);
      const rows = await prisma.$queryRaw<
        Array<{
          id: string;
          quoted_amount_cents: number | null;
          city: string | null;
          zip: string | null;
          service_inactive: boolean | null;
        }>
      >(JP.sql`
        SELECT b.id, b.quoted_amount_cents, b.city, b.zip,
               (ps.id IS NOT NULL AND (ps.is_active = false OR ps.deleted_at IS NOT NULL)) AS service_inactive
        FROM public.bookings b
        LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
        WHERE b.provider_profile_id = ${assertion.tenantId}::uuid
          AND b.created_at >= ${since}
      `);
      const problems = rows.flatMap((r) => [
        ...(r.quoted_amount_cents == null ? [`${r.id}: no price`] : []),
        ...(r.service_inactive ? [`${r.id}: deleted or inactive service`] : []),
        ...(r.zip === "00000" || r.city === "—" ? [`${r.id}: placeholder address`] : []),
      ]);
      const passed = rows.length > 0 && problems.length === 0;
      return {
        type: assertion.type,
        description,
        passed,
        detail: rows.length === 0 ? "no booking was created" : problems.join("; ") || `${rows.length} new booking(s) look right`,
      };
    }
    case "invoices_since_start": {
      const { Prisma: JP } = await import("@prisma/client");
      const since = journeyStartedAt(bookingScheduledSnapshots);
      const rows = await prisma.$queryRaw<
        Array<{ invoice_number: string; status: string; total_cents: number; paid_at: Date | null }>
      >(JP.sql`
        SELECT invoice_number, status::text AS status, total_cents, paid_at
        FROM public.invoices
        WHERE provider_profile_id = ${assertion.tenantId}::uuid
          AND created_at >= ${since}
          AND customer_name ILIKE ${"%" + assertion.customerNameLike + "%"}
        ORDER BY created_at
      `);
      const open = rows.filter((r) => r.status !== "cancelled");
      const paid = rows.filter((r) => r.status === "paid" || r.paid_at != null);
      const failures: string[] = [];
      if (assertion.expectOpen != null && open.length !== assertion.expectOpen) {
        failures.push(`open invoices ${open.length}, expected ${assertion.expectOpen}`);
      }
      if (
        assertion.expectOpenTotalCents != null &&
        !open.every((r) => r.total_cents === assertion.expectOpenTotalCents)
      ) {
        failures.push(`open totals ${open.map((r) => r.total_cents).join(",")}, expected ${assertion.expectOpenTotalCents}`);
      }
      if (assertion.expectPaid != null && paid.length !== assertion.expectPaid) {
        failures.push(`paid invoices ${paid.length}, expected ${assertion.expectPaid}`);
      }
      return {
        type: assertion.type,
        description,
        passed: failures.length === 0,
        detail:
          failures.join("; ") ||
          rows.map((r) => `${r.invoice_number} ${r.status} ${r.total_cents}`).join(", ") ||
          "no invoices created",
      };
    }
    case "thread_outbound_since_start": {
      const { Prisma: JP } = await import("@prisma/client");
      const since = journeyStartedAt(bookingScheduledSnapshots);
      const rows = await prisma.$queryRaw<Array<{ count: bigint }>>(JP.sql`
        SELECT COUNT(*)::bigint AS count
        FROM comms.messages
        WHERE conversation_id = ${assertion.conversationId}::uuid
          AND direction = 'outbound'::comms."MessageDirection"
          AND created_at >= ${since}
      `);
      const count = Number(rows[0]?.count ?? 0);
      const min = assertion.min ?? 0;
      const max = assertion.max ?? Number.POSITIVE_INFINITY;
      return {
        type: assertion.type,
        description,
        passed: count >= min && count <= max,
        detail: `outbound in thread since start=${count}, expected ${min} to ${max === Number.POSITIVE_INFINITY ? "∞" : max}`,
      };
    }
    default: {
      const _exhaustive: never = assertion;
      void _exhaustive;
      return { type: "unknown", description, passed: false, detail: "Unknown assertion type" };
    }
  }
}
