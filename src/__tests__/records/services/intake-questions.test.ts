import { describe, it, expect } from "vitest";
import {
  INTAKE_QUESTIONS_MAX,
  normalizeTag,
  slugifyQuestionKey,
  summarizeIntakeAnswers,
  tagForAnswer,
  validateIntakeAnswers,
  validateIntakeConfigForType,
  validateTagOnAnswerForType,
  type IntakeQuestionLite,
} from "@/records/lib/services/intake-questions";

function question(overrides: Partial<IntakeQuestionLite>): IntakeQuestionLite {
  return {
    key: "question",
    label: "Question",
    type: "text",
    config: {},
    tagOnAnswer: {},
    isRequired: false,
    archivedAt: null,
    ...overrides,
  };
}

describe("slugifyQuestionKey", () => {
  it("derives a stable key from a provider label", () => {
    expect(slugifyQuestionKey("How dirty is your car?")).toBe("how-dirty-is-your-car");
  });

  it("falls back when the label has no usable characters", () => {
    expect(slugifyQuestionKey("!!!")).toBe("question");
  });

  it("never exceeds the 60-char column limit", () => {
    expect(slugifyQuestionKey("a".repeat(200)).length).toBeLessThanOrEqual(60);
  });
});

describe("normalizeTag", () => {
  it("lowercases and collapses whitespace so tags match across surfaces", () => {
    expect(normalizeTag("  Piano   Move ")).toBe("piano move");
  });
});

describe("validateIntakeConfigForType", () => {
  it("defaults a rating question to a 1-5 scale", () => {
    const result = validateIntakeConfigForType("rating", {});
    expect(result).toEqual({ ok: true, config: { max: 5 } });
  });

  it("allows a 10-point scale but nothing else", () => {
    expect(validateIntakeConfigForType("rating", { max: 10 }).ok).toBe(true);
    expect(validateIntakeConfigForType("rating", { max: 7 }).ok).toBe(false);
  });

  it("keeps rating endpoint labels when provided", () => {
    const result = validateIntakeConfigForType("rating", {
      max: 5,
      lowLabel: "Barely dirty",
      highLabel: "Very dirty",
    });
    expect(result).toEqual({
      ok: true,
      config: { max: 5, lowLabel: "Barely dirty", highLabel: "Very dirty" },
    });
  });

  it("defaults text questions to a 300-character limit", () => {
    const result = validateIntakeConfigForType("text", {});
    expect(result).toEqual({ ok: true, config: { maxLength: 300 } });
  });

  it("rejects an out-of-range text limit", () => {
    expect(validateIntakeConfigForType("text", { maxLength: 0 }).ok).toBe(false);
    expect(validateIntakeConfigForType("text", { maxLength: 5000 }).ok).toBe(false);
  });

  it("strips unknown keys rather than persisting the raw body", () => {
    const result = validateIntakeConfigForType("boolean", { sneaky: "value" });
    expect(result).toEqual({ ok: true, config: {} });
  });
});

describe("validateTagOnAnswerForType", () => {
  it("treats an empty rule as never tagging", () => {
    expect(validateTagOnAnswerForType("boolean", {})).toEqual({ ok: true, tagOnAnswer: {} });
  });

  it("normalizes a boolean tag rule", () => {
    const result = validateTagOnAnswerForType("boolean", { whenTrue: "Piano Move" });
    expect(result).toEqual({ ok: true, tagOnAnswer: { whenTrue: "piano move" } });
  });

  it("requires both a threshold and a tag for rating rules", () => {
    expect(validateTagOnAnswerForType("rating", { whenAtLeast: 4, tag: "heavy soil" }).ok).toBe(
      true,
    );
    expect(validateTagOnAnswerForType("rating", { whenAtLeast: 4 }).ok).toBe(false);
    expect(validateTagOnAnswerForType("rating", { tag: "heavy soil" }).ok).toBe(false);
  });

  it("refuses to tag from free text, which has no reliable mapping", () => {
    const result = validateTagOnAnswerForType("text", { whenTrue: "piano move" });
    expect(result.ok).toBe(false);
  });

  it("rejects a tag longer than the 40-char limit", () => {
    const result = validateTagOnAnswerForType("boolean", { whenTrue: "x".repeat(41) });
    expect(result.ok).toBe(false);
  });
});

describe("tagForAnswer", () => {
  it("applies the true-branch tag on a yes answer", () => {
    const q = question({ type: "boolean", tagOnAnswer: { whenTrue: "piano move" } });
    expect(tagForAnswer(q, true)).toBe("piano move");
    expect(tagForAnswer(q, false)).toBeNull();
  });

  it("applies a distinct false-branch tag when configured", () => {
    const q = question({
      type: "boolean",
      tagOnAnswer: { whenTrue: "has pets", whenFalse: "no pets" },
    });
    expect(tagForAnswer(q, false)).toBe("no pets");
  });

  it("applies a rating tag only at or above the threshold", () => {
    const q = question({
      type: "rating",
      config: { max: 5 },
      tagOnAnswer: { whenAtLeast: 4, tag: "heavy soil" },
    });
    expect(tagForAnswer(q, 3)).toBeNull();
    expect(tagForAnswer(q, 4)).toBe("heavy soil");
    expect(tagForAnswer(q, 5)).toBe("heavy soil");
  });
});

describe("validateIntakeAnswers", () => {
  it("rejects an unknown key", () => {
    const result = validateIntakeAnswers([], { mystery: "value" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("mystery");
  });

  it("accepts an empty submission when nothing is required", () => {
    const result = validateIntakeAnswers([question({ key: "pets" })], {});
    expect(result).toEqual({ ok: true, answers: {}, tags: [] });
  });

  it("errors when a required question is unanswered", () => {
    const result = validateIntakeAnswers(
      [question({ key: "pets", isRequired: true, label: "Do you have pets on site?" })],
      {},
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("Do you have pets on site?");
  });

  it("treats whitespace-only text as unanswered for required checks", () => {
    const result = validateIntakeAnswers(
      [question({ key: "aerated", type: "text", isRequired: true })],
      { aerated: "   " },
    );
    expect(result.ok).toBe(false);
  });

  it("treats a false boolean as a real answer, not a blank", () => {
    const result = validateIntakeAnswers(
      [question({ key: "piano", type: "boolean", isRequired: true })],
      { piano: false },
    );
    expect(result).toEqual({ ok: true, answers: { piano: false }, tags: [] });
  });

  it("enforces the rating scale from config", () => {
    const q = question({ key: "dirty", type: "rating", config: { max: 5 } });
    expect(validateIntakeAnswers([q], { dirty: 5 }).ok).toBe(true);
    expect(validateIntakeAnswers([q], { dirty: 6 }).ok).toBe(false);
    expect(validateIntakeAnswers([q], { dirty: 0 }).ok).toBe(false);
    expect(validateIntakeAnswers([q], { dirty: 2.5 }).ok).toBe(false);
  });

  it("enforces the text length limit from config", () => {
    const q = question({ key: "notes", type: "text", config: { maxLength: 10 } });
    expect(validateIntakeAnswers([q], { notes: "short" }).ok).toBe(true);
    expect(validateIntakeAnswers([q], { notes: "x".repeat(11) }).ok).toBe(false);
  });

  it("rejects a mistyped answer", () => {
    const q = question({ key: "piano", type: "boolean" });
    expect(validateIntakeAnswers([q], { piano: "yes" }).ok).toBe(false);
  });

  it("drops answers for archived questions instead of erroring", () => {
    const result = validateIntakeAnswers([question({ key: "retired", archivedAt: new Date() })], {
      retired: "old answer",
    });
    expect(result).toEqual({ ok: true, answers: {}, tags: [] });
  });

  it("derives routing tags from the answers that trigger them", () => {
    const result = validateIntakeAnswers(
      [
        question({ key: "piano", type: "boolean", tagOnAnswer: { whenTrue: "piano move" } }),
        question({
          key: "dirty",
          type: "rating",
          config: { max: 5 },
          tagOnAnswer: { whenAtLeast: 4, tag: "heavy soil" },
        }),
        question({ key: "notes", type: "text" }),
      ],
      { piano: true, dirty: 5, notes: "Third floor walk-up" },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.answers).toEqual({ piano: true, dirty: 5, notes: "Third floor walk-up" });
    expect(result.tags.sort()).toEqual(["heavy soil", "piano move"]);
  });

  it("does not tag when the triggering answer is absent", () => {
    const result = validateIntakeAnswers(
      [question({ key: "piano", type: "boolean", tagOnAnswer: { whenTrue: "piano move" } })],
      { piano: false },
    );
    expect(result).toEqual({ ok: true, answers: { piano: false }, tags: [] });
  });

  it("dedupes tags when two questions map to the same label", () => {
    const result = validateIntakeAnswers(
      [
        question({ key: "a", type: "boolean", tagOnAnswer: { whenTrue: "Heavy Lift" } }),
        question({ key: "b", type: "boolean", tagOnAnswer: { whenTrue: "heavy lift" } }),
      ],
      { a: true, b: true },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tags).toEqual(["heavy lift"]);
  });
});

describe("INTAKE_QUESTIONS_MAX", () => {
  it("is the agreed per-service cap of three", () => {
    expect(INTAKE_QUESTIONS_MAX).toBe(3);
  });
});

describe("photo questions", () => {
  const photo = question({ key: "photos", label: "Share a few photos", type: "photo" });

  it("has no settings and can't tag jobs", () => {
    expect(validateIntakeConfigForType("photo", { anything: 1 })).toEqual({ ok: true, config: {} });
    expect(validateTagOnAnswerForType("photo", { whenTrue: "x" }).ok).toBe(false);
    expect(validateTagOnAnswerForType("photo", {})).toEqual({ ok: true, tagOnAnswer: {} });
  });

  it("stores the count of photos the booking actually carries, whatever the client sent", () => {
    const result = validateIntakeAnswers([photo], { photos: 6 }, { photoCount: 2 });
    expect(result).toEqual({ ok: true, answers: { photos: 2 }, tags: [] });
  });

  it("records nothing for an optional photo question with no photos", () => {
    expect(validateIntakeAnswers([photo], {}, { photoCount: 0 })).toEqual({
      ok: true,
      answers: {},
      tags: [],
    });
  });

  it("requires at least one photo when the question is required", () => {
    const required = { ...photo, isRequired: true };
    const result = validateIntakeAnswers([required], {}, { photoCount: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/required/);
    expect(validateIntakeAnswers([required], {}, { photoCount: 1 }).ok).toBe(true);
  });

  it("rejects a photo count outside 0 to 6 when no booking count is given", () => {
    expect(validateIntakeAnswers([photo], { photos: 7 }).ok).toBe(false);
    expect(validateIntakeAnswers([photo], { photos: "3" }).ok).toBe(false);
  });
});

describe("summarizeIntakeAnswers", () => {
  const questions = [
    question({ key: "car", label: "Year, make and model?", type: "text" }),
    question({ key: "dirty", label: "How dirty?", type: "rating", config: { max: 10 } }),
    question({ key: "pets", label: "Any pet hair?", type: "boolean" }),
    question({ key: "photos", label: "Share a few photos", type: "photo" }),
  ];

  it("turns saved answers into labeled rows in question order", () => {
    expect(
      summarizeIntakeAnswers(questions, { photos: 3, pets: false, dirty: 7, car: " 2019 Tahoe " }),
    ).toEqual([
      { key: "car", label: "Year, make and model?", answer: "2019 Tahoe" },
      { key: "dirty", label: "How dirty?", answer: "7 out of 10" },
      { key: "pets", label: "Any pet hair?", answer: "No" },
      { key: "photos", label: "Share a few photos", answer: "3 photos" },
    ]);
  });

  it("says 1 photo, skips blanks and unknown keys, and tolerates bad data", () => {
    expect(summarizeIntakeAnswers(questions, { photos: 1, car: "  ", stray: "x" })).toEqual([
      { key: "photos", label: "Share a few photos", answer: "1 photo" },
    ]);
    expect(summarizeIntakeAnswers(questions, null)).toEqual([]);
    expect(summarizeIntakeAnswers(questions, ["x"])).toEqual([]);
  });
});
