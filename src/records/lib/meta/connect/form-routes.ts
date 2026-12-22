import "server-only";

import type { Prisma } from "@/records/db/client";

import { anthropic, VILLAGE_MODEL, VILLAGE_THINKING } from "@/records/lib/anthropic";
import { prisma } from "@/records/lib/prisma";
import {
  fetchFormDisclaimerCheckboxes,
  fetchLeadForms,
  type MetaLeadForm,
} from "@/records/lib/meta/connect/graph";
import { textingBoxKeyFrom } from "@/records/lib/meta/lead-ads";
import {
  addressMapByKey,
  keptMatches,
  matchFormQuestionsWithVinny,
  questionsForVinny,
  questionsHash,
  storedQuestions,
  type AnswerServiceMap,
  type QuestionMap,
} from "@/records/lib/meta/connect/form-match";

/**
 * meta_form_routes for a connected Page (decision 6): every active form comes
 * in, archived forms start off, new forms join on, and the connector can
 * switch one off. A form already on the connection keeps its switch. Vinny
 * matches a form's questions only when it is new or its questions hash
 * changed, and then only the new or changed questions: every other match,
 * the owner's fixes included, stays. A failed first match keeps the
 * address-only map and no hash; a failed re-match keeps the row as it was.
 * Either way the next sync tries again; it never blocks the connection.
 */

export type FormRouteView = {
  formId: string;
  formName: string;
  enabled: boolean;
  archived: boolean;
  questionMap: QuestionMap;
};

type SyncDeps = {
  fetchForms?: (pageId: string, pageToken: string) => Promise<MetaLeadForm[]>;
  fetchCheckboxes?: (
    formId: string,
    pageToken: string,
  ) => Promise<Array<{ key: string | null; text: string | null }> | null>;
  match?: typeof matchFormQuestionsWithVinny;
};

export async function syncFormRoutes(
  args: { connectionId: string; providerProfileId: string; pageId: string; pageToken: string },
  deps: SyncDeps = {},
): Promise<FormRouteView[]> {
  const forms = await (deps.fetchForms ?? fetchLeadForms)(args.pageId, args.pageToken);
  const match = deps.match ?? matchFormQuestionsWithVinny;
  const fetchCheckboxes = deps.fetchCheckboxes ?? fetchFormDisclaimerCheckboxes;

  const [existing, services] = await Promise.all([
    prisma.metaFormRoute.findMany({
      where: { connectionId: args.connectionId },
      select: {
        formId: true,
        enabled: true,
        questionsHash: true,
        questionMap: true,
        answerServiceMap: true,
        questions: true,
        mappedBy: true,
      },
    }),
    prisma.providerService.findMany({
      where: { providerProfileId: args.providerProfileId, isActive: true },
      select: { id: true, name: true },
      orderBy: { sortOrder: "asc" },
      take: 60,
    }),
  ]);
  const byForm = new Map(existing.map((row) => [row.formId, row]));

  const views: FormRouteView[] = [];
  for (const form of forms) {
    const archived = form.status !== "ACTIVE";
    const prior = byForm.get(form.id);
    const hash = questionsHash(form.questions);
    let questionMap = (prior?.questionMap ?? {}) as QuestionMap;
    let mapUpdate: {
      questionMap: Prisma.InputJsonValue;
      answerServiceMap: Prisma.InputJsonValue;
      questionsHash: string | null;
      mappedBy: "vinny" | "owner" | null;
      mappedAt: Date | null;
    } | null = null;
    let keepOldQuestions = false;

    if (!prior || prior.questionsHash !== hash) {
      const byKey = addressMapByKey(form.questions);
      // Meta changed a matched form's questions: keep every match (the
      // owner's fixes included) for a question whose key and wording are
      // unchanged, and send Vinny only the new or changed ones.
      const priorQuestions = storedQuestions(prior?.questions);
      const kept =
        prior && priorQuestions.length > 0
          ? keptMatches(priorQuestions, form.questions, {
              questionMap: (prior.questionMap ?? {}) as QuestionMap,
              answerServiceMap: (prior.answerServiceMap ?? {}) as AnswerServiceMap,
              matched: prior.questionsHash !== null,
            })
          : null;
      const toMatch = kept ? kept.toMatch : form.questions;
      let answerServiceMap: AnswerServiceMap = {};
      let matched = false;
      try {
        const vinny =
          kept && questionsForVinny(toMatch).length === 0
            ? { questionMap: {}, answerServiceMap: {} }
            : await match(
                { formName: form.name, questions: toMatch, services },
                { messages: anthropic.messages, model: VILLAGE_MODEL, thinking: VILLAGE_THINKING },
              );
        questionMap = { ...vinny.questionMap, ...(kept?.questionMap ?? {}), ...byKey };
        answerServiceMap = { ...vinny.answerServiceMap, ...(kept?.answerServiceMap ?? {}) };
        matched = true;
      } catch (err) {
        console.error("[meta-connect] Vinny could not match form questions", {
          formId: form.id,
          err: String(err).slice(0, 200),
        });
        questionMap = byKey;
      }
      if (matched || !kept) {
        mapUpdate = {
          questionMap,
          answerServiceMap,
          questionsHash: matched ? hash : null,
          // A fix the owner made still stands, so the row stays theirs.
          mappedBy: matched
            ? prior?.mappedBy === "owner" && kept && Object.keys(kept.questionMap).length > 0
              ? "owner"
              : "vinny"
            : null,
          mappedAt: matched ? new Date() : null,
        };
      } else {
        // A failed re-match keeps the row as it was (the owner's fixes, the
        // old hash and the old questions), so the next sync diffs again.
        questionMap = (prior?.questionMap ?? {}) as QuestionMap;
        keepOldQuestions = true;
      }
    }

    // The texting box (decision 13): read every sync, since a checkbox can be
    // added without changing the questions. Unknown keeps what the row had.
    const checkboxes = await fetchCheckboxes(form.id, args.pageToken).catch(() => null);
    const textingBox =
      checkboxes === null
        ? {}
        : (() => {
            const key = textingBoxKeyFrom(checkboxes);
            return {
              textingBoxKey: key,
              hasTextingCheckbox: key !== null,
              textingBoxReadAt: new Date(),
            };
          })();
    const questions = form.questions as unknown as Prisma.InputJsonValue;

    const enabled = prior ? prior.enabled : !archived;
    await prisma.metaFormRoute.upsert({
      where: { connectionId_formId: { connectionId: args.connectionId, formId: form.id } },
      create: {
        connectionId: args.connectionId,
        formId: form.id,
        formName: form.name,
        enabled,
        questions,
        ...textingBox,
        ...(mapUpdate ?? {}),
      },
      update: {
        formName: form.name,
        ...(keepOldQuestions ? {} : { questions }),
        ...textingBox,
        ...(mapUpdate ?? {}),
      },
      select: { id: true },
    });
    views.push({ formId: form.id, formName: form.name, enabled, archived, questionMap });
  }
  return views;
}

/** The forms on a connection, for the drawer and the connect page. */
export async function listFormRoutes(connectionId: string) {
  return prisma.metaFormRoute.findMany({
    where: { connectionId },
    orderBy: { createdAt: "asc" },
    select: { formId: true, formName: true, enabled: true, questionMap: true },
  });
}

/** The connector switches a form on or off. Returns false when the form isn't on this connection. */
export async function setFormRouteEnabled(args: {
  connectionId: string;
  formId: string;
  enabled: boolean;
}): Promise<boolean> {
  const result = await prisma.metaFormRoute.updateMany({
    where: { connectionId: args.connectionId, formId: args.formId },
    data: { enabled: args.enabled },
  });
  return result.count > 0;
}

/**
 * The route the lead path reads for a connected Page's form. Null on no row
 * or any failure: a form Village hasn't seen yet comes in (new forms join on).
 */
export async function findFormRouteForLead(connectionId: string, formId: string) {
  try {
    return await prisma.metaFormRoute.findUnique({
      where: { connectionId_formId: { connectionId, formId } },
      select: {
        formName: true,
        enabled: true,
        questionMap: true,
        answerServiceMap: true,
        questions: true,
        textingBoxKey: true,
        textingBoxReadAt: true,
      },
    });
  } catch (err) {
    console.error("[meta-leadgen] form route lookup failed; lead comes in unmapped", {
      formId,
      err: String(err).slice(0, 200),
    });
    return null;
  }
}
