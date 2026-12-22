import "server-only";

import type { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import {
  storedQuestions,
  type AnswerServiceMap,
  type QuestionMap,
} from "@/records/lib/meta/connect/form-match";
import {
  applyFormFix,
  buildFormCheckView,
  canonicalMaps,
  type FormCheckView,
  type FormFixChange,
  type FormMaps,
} from "@/records/lib/meta/connect/form-fix";

/**
 * Reads and writes behind the "Check questions" picker (connect page) and the
 * owner's fix in chat (the messaging side, through /api/internal/comms/meta-forms).
 * Every fix writes a form_fixed event with the maps before and after, and its
 * id is what Undo names. Undo puts back exactly that change, and refuses when
 * the form's matches moved on since.
 */

const ROUTE_SELECT = {
  formId: true,
  formName: true,
  questions: true,
  questionMap: true,
  answerServiceMap: true,
} as const;

type RouteRow = {
  formId: string;
  formName: string;
  questions: Prisma.JsonValue;
  questionMap: Prisma.JsonValue;
  answerServiceMap: Prisma.JsonValue;
};

const mapsOf = (row: Pick<RouteRow, "questionMap" | "answerServiceMap">): FormMaps => ({
  questionMap: (row.questionMap ?? {}) as QuestionMap,
  answerServiceMap: (row.answerServiceMap ?? {}) as AnswerServiceMap,
});

async function loadServices(providerProfileId: string) {
  return prisma.providerService.findMany({
    where: { providerProfileId, isActive: true },
    select: { id: true, name: true },
    orderBy: { sortOrder: "asc" },
    take: 60,
  });
}

const viewOf = (row: RouteRow, services: Array<{ id: string; name: string }>): FormCheckView =>
  buildFormCheckView({
    formId: row.formId,
    formName: row.formName,
    questions: storedQuestions(row.questions),
    maps: mapsOf(row),
    services,
  });

/** One form's picker view, or null when the form isn't on this connection. */
export async function loadFormCheck(args: {
  providerProfileId: string;
  connectionId: string;
  formId: string;
}): Promise<FormCheckView | null> {
  const [row, services] = await Promise.all([
    prisma.metaFormRoute.findUnique({
      where: { connectionId_formId: { connectionId: args.connectionId, formId: args.formId } },
      select: ROUTE_SELECT,
    }),
    loadServices(args.providerProfileId),
  ]);
  return row ? viewOf(row, services) : null;
}

/** The business's forms that bring leads in (switched on), for Vinny in chat. Null when not connected. */
export async function listFormChecks(
  providerProfileId: string,
): Promise<{ connectionId: string; forms: FormCheckView[] } | null> {
  const connection = await prisma.metaPageConnection.findUnique({
    where: { providerProfileId },
    select: { id: true },
  });
  if (!connection) return null;
  const [rows, services] = await Promise.all([
    prisma.metaFormRoute.findMany({
      where: { connectionId: connection.id, enabled: true },
      orderBy: { createdAt: "asc" },
      select: ROUTE_SELECT,
      take: 20,
    }),
    loadServices(providerProfileId),
  ]);
  return { connectionId: connection.id, forms: rows.map((row) => viewOf(row, services)) };
}

export type FixFormOutcome =
  | { ok: true; fixId: string | null; form: FormCheckView }
  | {
      ok: false;
      reason:
        | "not_found"
        | "unknown_question"
        | "address_by_key"
        | "unknown_service"
        | "no_service_question"
        | "unchanged";
    };

/** One fix, saved at once (the picker saves on tap). */
export async function fixFormMatch(args: {
  providerProfileId: string;
  connectionId: string;
  formId: string;
  change: FormFixChange;
  /** Who made it, as the owner should read it; null for the owner. */
  actorName: string | null;
}): Promise<FixFormOutcome> {
  const [row, services] = await Promise.all([
    prisma.metaFormRoute.findUnique({
      where: { connectionId_formId: { connectionId: args.connectionId, formId: args.formId } },
      select: ROUTE_SELECT,
    }),
    loadServices(args.providerProfileId),
  ]);
  if (!row) return { ok: false, reason: "not_found" };
  const before = mapsOf(row);
  const result = applyFormFix({
    maps: before,
    questions: storedQuestions(row.questions),
    serviceIds: new Set(services.map((s) => s.id)),
    change: args.change,
  });
  if (!result.ok) return result;

  await prisma.metaFormRoute.update({
    where: { connectionId_formId: { connectionId: args.connectionId, formId: args.formId } },
    data: {
      questionMap: result.maps.questionMap,
      answerServiceMap: result.maps.answerServiceMap,
      // A person's fix stands until Meta shows new questions (the hash).
      mappedBy: "owner",
      mappedAt: new Date(),
    },
    select: { id: true },
  });
  const event = await prisma.metaConnectionEvent
    .create({
      data: {
        providerProfileId: args.providerProfileId,
        connectionId: args.connectionId,
        kind: "form_fixed",
        actorName: args.actorName?.slice(0, 200) ?? null,
        detail: {
          formId: args.formId,
          formName: row.formName,
          change: args.change,
          before,
          after: result.maps,
        } as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    })
    .catch((err: unknown) => {
      // The fix stands; only its Undo is lost.
      console.error("[meta-connect] fix not logged", { err: String(err).slice(0, 200) });
      return null;
    });
  return {
    ok: true,
    fixId: event?.id ?? null,
    form: viewOf({ ...row, ...result.maps }, services),
  };
}

export type UndoFormFixOutcome =
  | { ok: true; form: FormCheckView }
  | { ok: false; reason: "not_found" | "already_undone" | "state_changed" };

/** Undo one fix: the maps go back to exactly what they were before it. */
export async function undoFormFix(args: {
  providerProfileId: string;
  fixId: string;
}): Promise<UndoFormFixOutcome> {
  const fix = await prisma.metaConnectionEvent.findFirst({
    where: { id: args.fixId, providerProfileId: args.providerProfileId, kind: "form_fixed" },
    select: { connectionId: true, detail: true },
  });
  const detail = (fix?.detail ?? null) as {
    formId?: unknown;
    before?: FormMaps;
    after?: FormMaps;
    undoOf?: unknown;
  } | null;
  if (
    !fix?.connectionId ||
    !detail ||
    typeof detail.formId !== "string" ||
    !detail.before ||
    !detail.after ||
    detail.undoOf
  ) {
    return { ok: false, reason: "not_found" };
  }
  const connectionId = fix.connectionId;
  const formId = detail.formId;

  const later = await prisma.metaConnectionEvent.findMany({
    where: { connectionId, kind: "form_fixed" },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { detail: true },
  });
  if (later.some((e) => (e.detail as { undoOf?: unknown } | null)?.undoOf === args.fixId)) {
    return { ok: false, reason: "already_undone" };
  }

  const [row, services] = await Promise.all([
    prisma.metaFormRoute.findUnique({
      where: { connectionId_formId: { connectionId, formId } },
      select: ROUTE_SELECT,
    }),
    loadServices(args.providerProfileId),
  ]);
  if (!row) return { ok: false, reason: "not_found" };
  if (canonicalMaps(mapsOf(row)) !== canonicalMaps(detail.after)) {
    return { ok: false, reason: "state_changed" };
  }
  await prisma.metaFormRoute.update({
    where: { connectionId_formId: { connectionId, formId } },
    data: {
      questionMap: detail.before.questionMap,
      answerServiceMap: detail.before.answerServiceMap,
      mappedBy: "owner",
      mappedAt: new Date(),
    },
    select: { id: true },
  });
  await recordMetaConnectionEvent({
    providerProfileId: args.providerProfileId,
    connectionId,
    kind: "form_fixed",
    detail: {
      formId,
      formName: row.formName,
      undoOf: args.fixId,
      before: detail.after,
      after: detail.before,
    } as unknown as Prisma.InputJsonValue,
  });
  return { ok: true, form: viewOf({ ...row, ...detail.before }, services) };
}
