import { describe, expect, it, vi } from "vitest";

import {
  addressMapByKey,
  applyFormRoute,
  matchFormQuestionsWithVinny,
  matchedTargets,
  normalizeAnswer,
  questionsForVinny,
  questionsHash,
  sanitizeVinnyMatch,
} from "@/records/lib/meta/connect/form-match";
import type { MetaFormQuestion } from "@/records/lib/meta/connect/graph";

const q = (
  key: string,
  type = "CUSTOM",
  label: string | null = null,
  options: string[] = [],
): MetaFormQuestion => ({
  key,
  type,
  label,
  options: options.map((value) => ({ key: null, value })),
});

const questions = [
  q("full_name", "FULL_NAME"),
  q("phone_number", "PHONE"),
  q("street_address", "STREET_ADDRESS"),
  q("zip_code", "ZIP"),
  q("what_service_do_you_need?", "CUSTOM", "What service do you need?", ["Leaf cleanup", "Mulch"]),
  q("when_do_you_need_it?", "CUSTOM", "When do you need it?"),
  q("how_did_you_hear_about_us?", "CUSTOM", "How did you hear about us?"),
];

describe("questionsHash", () => {
  it("is stable for the same questions and changes when a question changes", () => {
    expect(questionsHash(questions)).toBe(questionsHash([...questions]));
    const changed = [
      ...questions.slice(0, -1),
      q("how_did_you_hear_about_us?", "CUSTOM", "Where did you hear about us?"),
    ];
    expect(questionsHash(changed)).not.toBe(questionsHash(questions));
  });
});

describe("address by key and what Vinny reads", () => {
  it("maps standard address questions by key, with no guessing", () => {
    expect(addressMapByKey(questions)).toEqual({
      street_address: "address_line1",
      zip_code: "zip",
    });
  });
  it("never sends contact or standard address questions to Vinny", () => {
    expect(questionsForVinny(questions).map((x) => x.key)).toEqual([
      "what_service_do_you_need?",
      "when_do_you_need_it?",
      "how_did_you_hear_about_us?",
    ]);
  });
});

describe("sanitizeVinnyMatch", () => {
  it("keeps real keys, allowed targets and the business's own service ids only", () => {
    const vinnyQs = questionsForVinny(questions);
    const out = sanitizeVinnyMatch(
      {
        questions: [
          { key: "what_service_do_you_need?", target: "service" },
          { key: "when_do_you_need_it?", target: "timing" },
          { key: "made_up", target: "note" },
          { key: "how_did_you_hear_about_us?", target: "address_line1" },
        ],
        answers: [
          {
            question_key: "what_service_do_you_need?",
            answer: "Leaf cleanup",
            service_id: "svc_leaf",
          },
          {
            question_key: "what_service_do_you_need?",
            answer: "Mulch",
            service_id: "svc_invented",
          },
          { question_key: "when_do_you_need_it?", answer: "Soon", service_id: "svc_leaf" },
        ],
      },
      vinnyQs,
      new Set(["svc_leaf"]),
    );
    expect(out.questionMap).toEqual({
      "what_service_do_you_need?": "service",
      "when_do_you_need_it?": "timing",
    });
    expect(out.answerServiceMap).toEqual({ "leaf cleanup": "svc_leaf", mulch: null });
  });
});

describe("applyFormRoute", () => {
  const route = {
    questionMap: {
      "what_service_do_you_need?": "service" as const,
      "when_do_you_need_it?": "timing" as const,
      street_address: "address_line1" as const,
    },
    answerServiceMap: { [normalizeAnswer("Leaf cleanup")]: "svc_leaf", mulch: null },
  };
  const names = new Map([["svc_leaf", "Fall leaf cleanup"]]);

  it("names the menu service in the customer's text and reads timing", () => {
    const out = applyFormRoute(
      [
        { name: "what_service_do_you_need?", values: ["leaf_cleanup"] },
        { name: "when_do_you_need_it?", values: ["next_2_weeks"] },
      ],
      route,
      names,
    );
    expect(out).toMatchObject({
      services: ["Fall leaf cleanup"],
      customerServices: ["Fall leaf cleanup"],
      timing: "Next 2 weeks",
    });
  });

  it("an unlinked long answer stays with the owner, never the customer's text", () => {
    const out = applyFormRoute(
      [
        {
          name: "what_service_do_you_need?",
          values: ["I need the whole backyard redone with new sod and plants"],
        },
      ],
      route,
      names,
    );
    expect(out?.services).toHaveLength(1);
    expect(out?.customerServices).toEqual([]);
  });

  it("returns null when the map holds only the standard address", () => {
    expect(
      applyFormRoute(
        [{ name: "street_address", values: ["1 Main"] }],
        { questionMap: { street_address: "address_line1" }, answerServiceMap: {} },
        names,
      ),
    ).toBeNull();
  });

  it("matchedTargets says what the connect page lists", () => {
    expect(matchedTargets(route.questionMap)).toEqual(["service", "address", "timing"]);
  });
});

describe("matchFormQuestionsWithVinny", () => {
  it("makes one forced tool call with thinking as given and sanitizes the result", async () => {
    const create = vi.fn(async () => ({
      content: [
        {
          type: "tool_use",
          name: "match_form_questions",
          input: {
            questions: [{ key: "what_service_do_you_need?", target: "service" }],
            answers: [
              {
                question_key: "what_service_do_you_need?",
                answer: "Leaf cleanup",
                service_id: "svc_leaf",
              },
            ],
          },
        },
      ],
    }));
    const out = await matchFormQuestionsWithVinny(
      {
        formName: "Fall cleanup form",
        questions,
        services: [{ id: "svc_leaf", name: "Fall leaf cleanup" }],
      },
      { messages: { create } as never, model: "claude-haiku-5-5", thinking: { type: "disabled" } },
    );
    expect(create).toHaveBeenCalledTimes(1);
    const args = (create.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(args.tool_choice).toEqual({ type: "tool", name: "match_form_questions" });
    expect(args.thinking).toEqual({ type: "disabled" });
    expect(String(JSON.stringify(args.messages))).not.toContain("phone_number");
    expect(out.questionMap).toEqual({ "what_service_do_you_need?": "service" });
  });

  it("skips the call when the form has only standard questions", async () => {
    const create = vi.fn();
    const out = await matchFormQuestionsWithVinny(
      { formName: "x", questions: questions.slice(0, 4), services: [] },
      { messages: { create } as never, model: "m", thinking: { type: "disabled" } },
    );
    expect(create).not.toHaveBeenCalled();
    expect(out.questionMap).toEqual({});
  });
});
