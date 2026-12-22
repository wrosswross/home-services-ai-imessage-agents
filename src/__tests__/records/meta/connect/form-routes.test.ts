// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/records/lib/anthropic", () => ({
  anthropic: { messages: { create: vi.fn() } },
  VILLAGE_MODEL: "claude-haiku-5-5",
  VILLAGE_THINKING: { type: "disabled" },
}));
const { routeFindMany, routeUpsert, serviceFind } = vi.hoisted(() => ({
  routeFindMany: vi.fn(),
  routeUpsert: vi.fn(),
  serviceFind: vi.fn(),
}));
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    metaFormRoute: { findMany: routeFindMany, upsert: routeUpsert },
    providerService: { findMany: serviceFind },
  },
}));

import { syncFormRoutes } from "@/records/lib/meta/connect/form-routes";

const form = {
  id: "f1",
  name: "Fall cleanup form",
  status: "ACTIVE",
  questions: [{ key: "zip_code", type: "ZIP", label: "Zip code", options: [] }],
};
const args = { connectionId: "conn1", providerProfileId: "prof1", pageId: "p1", pageToken: "t" };
const match = vi.fn(async () => ({ questionMap: {}, answerServiceMap: {} }));

describe("syncFormRoutes: questions and the texting box", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeFindMany.mockResolvedValue([]);
    serviceFind.mockResolvedValue([]);
    routeUpsert.mockResolvedValue({ id: "r1" });
  });

  it("stores the questions and the checkbox that asks to text", async () => {
    await syncFormRoutes(args, {
      fetchForms: async () => [form],
      fetchCheckboxes: async () => [
        { key: "terms", text: "I agree to the terms" },
        { key: "sms_ok", text: "Ridgeline can text me about this request" },
      ],
      match,
    });
    const call = routeUpsert.mock.calls[0]![0];
    expect(call.create).toMatchObject({
      questions: form.questions,
      textingBoxKey: "sms_ok",
      hasTextingCheckbox: true,
    });
    expect(call.update).toMatchObject({ textingBoxKey: "sms_ok", hasTextingCheckbox: true });
    expect(call.update.textingBoxReadAt).toBeInstanceOf(Date);
  });

  it("marks a form with no texting box", async () => {
    await syncFormRoutes(args, {
      fetchForms: async () => [form],
      fetchCheckboxes: async () => [],
      match,
    });
    expect(routeUpsert.mock.calls[0]![0].update).toMatchObject({
      textingBoxKey: null,
      hasTextingCheckbox: false,
    });
  });

  it("keeps what the row had when Meta won't say", async () => {
    await syncFormRoutes(args, {
      fetchForms: async () => [form],
      fetchCheckboxes: async () => null,
      match,
    });
    const update = routeUpsert.mock.calls[0]![0].update;
    expect(update).not.toHaveProperty("textingBoxKey");
    expect(update).not.toHaveProperty("hasTextingCheckbox");
    expect(update).not.toHaveProperty("textingBoxReadAt");
  });
});

describe("syncFormRoutes: Meta changes a matched form's questions", () => {
  const oldQuestions = [
    { key: "zip_code", type: "ZIP", label: "Zip code", options: [] },
    {
      key: "which_service",
      type: "CUSTOM",
      label: "Which service?",
      options: [
        { key: "a", value: "Leaf cleanup" },
        { key: "b", value: "Mulch" },
      ],
    },
    { key: "when", type: "CUSTOM", label: "When?", options: [] },
  ];
  const prior = {
    formId: "f1",
    enabled: true,
    questionsHash: "old-hash",
    questions: oldQuestions,
    // The owner fixed "When?" from skip to timing, and Mulch to service s2.
    questionMap: { zip_code: "zip", which_service: "service", when: "timing" },
    answerServiceMap: { "leaf cleanup": "s1", mulch: "s2" },
    mappedBy: "owner",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    serviceFind.mockResolvedValue([]);
    routeUpsert.mockResolvedValue({ id: "r1" });
    routeFindMany.mockResolvedValue([prior]);
  });

  it("keeps the owner's fixes on unchanged questions and sends Vinny only the new one", async () => {
    const changed = {
      ...form,
      questions: [
        ...oldQuestions,
        { key: "notes", type: "CUSTOM", label: "Anything else?", options: [] },
      ],
    };
    const vinny = vi.fn(async (_args: { questions: Array<{ key: string }> }) => ({
      questionMap: { notes: "note" as const, when: "skip" as const },
      answerServiceMap: {},
    }));
    await syncFormRoutes(args, {
      fetchForms: async () => [changed],
      fetchCheckboxes: async () => null,
      match: vinny,
    });
    expect(vinny).toHaveBeenCalledTimes(1);
    expect(vinny.mock.calls[0]![0].questions.map((q) => q.key)).toEqual(["notes"]);
    const update = routeUpsert.mock.calls[0]![0].update;
    expect(update.questionMap).toEqual({
      zip_code: "zip",
      which_service: "service",
      when: "timing",
      notes: "note",
    });
    expect(update.answerServiceMap).toEqual({ "leaf cleanup": "s1", mulch: "s2" });
    expect(update.mappedBy).toBe("owner");
    expect(update.questionsHash).not.toBe("old-hash");
  });

  it("re-matches a question whose wording changed, and drops answers no longer on the form", async () => {
    const changed = {
      ...form,
      questions: [
        oldQuestions[0]!,
        {
          key: "which_service",
          type: "CUSTOM",
          label: "What can we help with?",
          options: [
            { key: "a", value: "Leaf cleanup" },
            { key: "c", value: "Gutters" },
          ],
        },
        oldQuestions[2]!,
      ],
    };
    const vinny = vi.fn(async (_args: { questions: Array<{ key: string }> }) => ({
      questionMap: { which_service: "service" as const },
      answerServiceMap: { "leaf cleanup": "s9", gutters: "s3" },
    }));
    await syncFormRoutes(args, {
      fetchForms: async () => [changed],
      fetchCheckboxes: async () => null,
      match: vinny,
    });
    expect(vinny.mock.calls[0]![0].questions.map((q) => q.key)).toEqual(["which_service"]);
    const update = routeUpsert.mock.calls[0]![0].update;
    expect(update.questionMap.when).toBe("timing");
    // The owner's answer for one still on the form stays; Mulch is gone.
    expect(update.answerServiceMap).toEqual({ "leaf cleanup": "s1", gutters: "s3" });
  });

  it("doesn't call Vinny when only an unchanged question's order or a removal changed", async () => {
    const vinny = vi.fn();
    await syncFormRoutes(args, {
      fetchForms: async () => [{ ...form, questions: [oldQuestions[2]!, oldQuestions[0]!] }],
      fetchCheckboxes: async () => null,
      match: vinny,
    });
    expect(vinny).not.toHaveBeenCalled();
    expect(routeUpsert.mock.calls[0]![0].update.questionMap).toEqual({
      zip_code: "zip",
      when: "timing",
    });
  });

  it("keeps the row as it was when the re-match fails, so the next sync tries again", async () => {
    const vinny = vi.fn(async () => {
      throw new Error("overloaded");
    });
    await syncFormRoutes(args, {
      fetchForms: async () => [
        {
          ...form,
          questions: [
            ...oldQuestions,
            { key: "notes", type: "CUSTOM", label: "Notes", options: [] },
          ],
        },
      ],
      fetchCheckboxes: async () => null,
      match: vinny,
    });
    const update = routeUpsert.mock.calls[0]![0].update;
    expect(update).not.toHaveProperty("questionMap");
    expect(update).not.toHaveProperty("questionsHash");
    expect(update).not.toHaveProperty("questions");
  });
});
