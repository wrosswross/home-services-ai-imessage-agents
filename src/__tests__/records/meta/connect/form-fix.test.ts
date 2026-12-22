// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  applyFormFix,
  buildFormCheckView,
  canonicalMaps,
  pickerTargetOf,
} from "@/records/lib/meta/connect/form-fix";
import type { MetaFormQuestion } from "@/records/lib/meta/connect/graph";

const questions: MetaFormQuestion[] = [
  { key: "full_name", type: "FULL_NAME", label: null, options: [] },
  { key: "street_address", type: "STREET_ADDRESS", label: "Street address", options: [] },
  { key: "zip_code", type: "ZIP", label: "Zip code", options: [] },
  {
    key: "help",
    type: "CUSTOM",
    label: "What do you need help with?",
    options: [
      { key: "a", value: "Leaf cleanup" },
      { key: "b", value: "Gutter cleaning" },
      { key: "c", value: "Mulch" },
    ],
  },
  { key: "when", type: "CUSTOM", label: "When would you like it done?", options: [] },
  { key: "heard", type: "CUSTOM", label: "How did you hear about us?", options: [] },
];
const maps = {
  questionMap: {
    street_address: "address_line1" as const,
    zip_code: "zip" as const,
    help: "service" as const,
    when: "timing" as const,
    heard: "skip" as const,
  },
  answerServiceMap: { "leaf cleanup": "svc_leaf", mulch: null },
};
const services = [
  { id: "svc_leaf", name: "Fall leaf cleanup" },
  { id: "svc_mulch", name: "Mulch install" },
];
const serviceIds = new Set(["svc_leaf", "svc_mulch"]);

describe("buildFormCheckView (Check questions)", () => {
  it("lists every question but name, phone and email, with Vinny's match", () => {
    const view = buildFormCheckView({
      formId: "f1",
      formName: "Fall cleanup form",
      questions,
      maps,
      services,
    });
    expect(view.questions).toEqual([
      { key: "street_address", label: "Street address", target: "address", byKey: true },
      { key: "zip_code", label: "Zip code", target: "address", byKey: true },
      { key: "help", label: "What do you need help with?", target: "service", byKey: false },
      { key: "when", label: "When would you like it done?", target: "timing", byKey: false },
      { key: "heard", label: "How did you hear about us?", target: "skip", byKey: false },
    ]);
  });

  it("lists each answer to a service question and where it goes, Not linked when nowhere", () => {
    const view = buildFormCheckView({ formId: "f1", formName: "F", questions, maps, services });
    expect(view.answers).toEqual([
      { answer: "Leaf cleanup", serviceId: "svc_leaf", serviceName: "Fall leaf cleanup" },
      { answer: "Gutter cleaning", serviceId: null, serviceName: null },
      { answer: "Mulch", serviceId: null, serviceName: null },
    ]);
  });

  it("treats a service that left the menu as not linked", () => {
    const view = buildFormCheckView({ formId: "f1", formName: "F", questions, maps, services: [] });
    expect(view.answers[0]).toEqual({ answer: "Leaf cleanup", serviceId: null, serviceName: null });
  });
});

describe("applyFormFix", () => {
  it("links an answer to a service and changes nothing else", () => {
    const out = applyFormFix({
      maps,
      questions,
      serviceIds,
      change: { kind: "answer", answer: "Mulch", serviceId: "svc_mulch" },
    });
    expect(out).toEqual({
      ok: true,
      maps: {
        questionMap: maps.questionMap,
        answerServiceMap: { "leaf cleanup": "svc_leaf", mulch: "svc_mulch" },
      },
    });
  });

  it("refuses a service that isn't on the business's menu", () => {
    expect(
      applyFormFix({
        maps,
        questions,
        serviceIds,
        change: { kind: "answer", answer: "Mulch", serviceId: "svc_x" },
      }),
    ).toEqual({ ok: false, reason: "unknown_service" });
  });

  it("refuses an answer fix when no question asks for a service", () => {
    expect(
      applyFormFix({
        maps: { questionMap: { help: "skip" }, answerServiceMap: {} },
        questions,
        serviceIds,
        change: { kind: "answer", answer: "Mulch", serviceId: "svc_mulch" },
      }),
    ).toEqual({ ok: false, reason: "no_service_question" });
  });

  it("re-points a question: Address is the whole address, Skip drops it", () => {
    const address = applyFormFix({
      maps,
      questions,
      serviceIds,
      change: { kind: "question", key: "heard", target: "address" },
    });
    expect(address.ok && address.maps.questionMap.heard).toBe("full_address");
    const skip = applyFormFix({
      maps,
      questions,
      serviceIds,
      change: { kind: "question", key: "when", target: "skip" },
    });
    expect(skip.ok && skip.maps.questionMap.when).toBe("skip");
  });

  it("never changes a standard address question or a contact question", () => {
    expect(
      applyFormFix({
        maps,
        questions,
        serviceIds,
        change: { kind: "question", key: "zip_code", target: "note" },
      }),
    ).toEqual({ ok: false, reason: "address_by_key" });
    expect(
      applyFormFix({
        maps,
        questions,
        serviceIds,
        change: { kind: "question", key: "full_name", target: "note" },
      }),
    ).toEqual({ ok: false, reason: "unknown_question" });
    expect(
      applyFormFix({
        maps,
        questions,
        serviceIds,
        change: { kind: "question", key: "nope", target: "note" },
      }),
    ).toEqual({ ok: false, reason: "unknown_question" });
  });

  it("says unchanged when the pick is what it already is", () => {
    expect(
      applyFormFix({
        maps,
        questions,
        serviceIds,
        change: { kind: "question", key: "help", target: "service" },
      }),
    ).toEqual({ ok: false, reason: "unchanged" });
    expect(
      applyFormFix({
        maps,
        questions,
        serviceIds,
        change: { kind: "answer", answer: "leaf cleanup!", serviceId: "svc_leaf" },
      }),
    ).toEqual({ ok: false, reason: "unchanged" });
  });
});

describe("helpers", () => {
  it("reads every address part as Address", () => {
    expect(pickerTargetOf("city")).toBe("address");
    expect(pickerTargetOf(undefined)).toBe("skip");
  });

  it("compares maps whatever their key order", () => {
    expect(
      canonicalMaps({ questionMap: { a: "note", b: "skip" }, answerServiceMap: { x: null } }),
    ).toBe(canonicalMaps({ questionMap: { b: "skip", a: "note" }, answerServiceMap: { x: null } }));
  });
});
