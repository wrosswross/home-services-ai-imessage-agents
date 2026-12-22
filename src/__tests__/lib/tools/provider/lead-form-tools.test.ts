// The owner fixes a lead form's match in chat, with
// Undo.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listMetaForms: vi.fn(),
  fixMetaForm: vi.fn(),
  undoMetaFormFix: vi.fn(),
}));

vi.mock("@/lib/context", () => ({
  requireCtx: () => ({ tenantId: "tenant-A", conversationId: "conv-owner" }),
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));
vi.mock("@/lib/village/meta-forms-client", async (orig) => ({
  ...(await orig<typeof import("@/lib/village/meta-forms-client")>()),
  listMetaForms: mocks.listMetaForms,
  fixMetaForm: mocks.fixMetaForm,
  undoMetaFormFix: mocks.undoMetaFormFix,
}));
vi.mock("@/lib/tools/shared/card-copy", async (orig) => ({
  ...(await orig<typeof import("@/lib/tools/shared/card-copy")>()),
  loadCardLanguage: async () => "en",
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { fixLeadFormMatch } from "@/lib/tools/provider/meta-forms/fix-lead-form-match";
import { getLeadFormMatches } from "@/lib/tools/provider/meta-forms/get-lead-form-matches";
import { undoLeadFormFix } from "@/lib/tools/provider/meta-forms/undo-lead-form-fix";
import { decodeFormFixUndoRef } from "@/lib/tools/provider/meta-forms/undo-ref";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";
import type { MetaFormView } from "@/lib/village/meta-forms-client";

type Handler = { handler: (i: unknown, o: unknown) => Promise<unknown> };
const run = async (tool: unknown, input: unknown) =>
  normalizeToolHandlerResult(await (tool as Handler).handler(input, {}));

const FIX_ID = "9a7b6c5d-4e3f-4a1b-8c9d-0e1f2a3b4c5d";
const MULCH = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const form = (mulch: string | null): MetaFormView => ({
  formId: "881204",
  formName: "Fall cleanup",
  questions: [
    { key: "street_address", label: "Street address", target: "address", byKey: true },
    { key: "help", label: "What do you need help with?", target: "service", byKey: false },
  ],
  answers: [
    {
      answer: "Mulch",
      serviceId: mulch,
      serviceName: mulch ? "Mulch install" : null,
    },
  ],
  services: [{ id: MULCH, name: "Mulch install" }],
});

beforeEach(() => vi.clearAllMocks());

describe("get_lead_form_matches", () => {
  it("lists each form's matches with the ids the fix takes", async () => {
    mocks.listMetaForms.mockResolvedValue({ ok: true, forms: [form(null)] });
    const out = await run(getLeadFormMatches, {});
    expect(out.text).toContain('Form "Fall cleanup" [formId: 881204]');
    expect(out.text).toContain('Answer "Mulch" -> not linked to a service');
    expect(out.text).toContain(`Mulch install [serviceId: ${MULCH}]`);
    expect(out.text).toContain("standard address field, can't change");
  });

  it("says so when the business has no Meta lead ads", async () => {
    mocks.listMetaForms.mockResolvedValue({ ok: false, code: "not_found", error: "x", body: {} });
    expect((await run(getLeadFormMatches, {})).text).toContain("no Meta lead ads connected");
  });
});

describe("fix_lead_form_match", () => {
  it("fixes one answer and returns a card with Undo naming that fix", async () => {
    mocks.fixMetaForm.mockResolvedValue({ ok: true, fixId: FIX_ID, form: form(MULCH) });
    const out = await run(fixLeadFormMatch, { formId: "881204", answer: "Mulch", serviceId: MULCH });
    expect(mocks.fixMetaForm).toHaveBeenCalledWith(
      "tenant-A",
      { formId: "881204", change: { kind: "answer", answer: "Mulch", serviceId: MULCH } },
      expect.stringMatching(/^comms:meta\.form_fix:/),
    );
    expect(out.text).toContain("Mulch answers on the Fall cleanup form now go to Mulch install.");
    const ui = out.ui as { kind: string; id?: string; quickReply?: { label: string; prompt: string } };
    expect(ui.kind).toBe("record");
    expect(ui.id).toBeUndefined();
    expect(ui.quickReply?.label).toBe("Undo");
    expect(decodeFormFixUndoRef(ui.quickReply!.prompt)).toBe(FIX_ID);
    expect(ui.quickReply!.prompt).not.toMatch(/[–—]/);
  });

  it("asks for a complete fix instead of guessing", async () => {
    const out = await run(fixLeadFormMatch, { formId: "881204", answer: "Mulch" });
    expect(out.text).toContain("Nothing was changed");
    expect(mocks.fixMetaForm).not.toHaveBeenCalled();
  });

  it("explains a refusal in plain words", async () => {
    mocks.fixMetaForm.mockResolvedValue({
      ok: false,
      code: "invalid",
      status: 409,
      error: "address_by_key",
      body: { reason: "address_by_key" },
    });
    const out = await run(fixLeadFormMatch, {
      formId: "881204",
      questionKey: "street_address",
      target: "note",
    });
    expect(out.text).toContain("standard address fields");
  });
});

describe("undo_lead_form_fix", () => {
  it("takes back exactly the fix the card named", async () => {
    mocks.undoMetaFormFix.mockResolvedValue({ ok: true, form: form(null) });
    const out = await run(undoLeadFormFix, { ref: `Undo that form fix. [form-fix-undo:${FIX_ID}]` });
    expect(mocks.undoMetaFormFix).toHaveBeenCalledWith("tenant-A", FIX_ID, expect.any(String));
    expect(out.text).toContain("Undone: Fall cleanup is back to how it was.");
  });

  it("changes nothing when the form moved on", async () => {
    mocks.undoMetaFormFix.mockResolvedValue({
      ok: false,
      code: "invalid",
      status: 409,
      error: "state_changed",
      body: { reason: "state_changed" },
    });
    const out = await run(undoLeadFormFix, { ref: `[form-fix-undo:${FIX_ID}]` });
    expect(out.text).toContain("Nothing was changed");
  });

  it("refuses an unreadable reference", async () => {
    const out = await run(undoLeadFormFix, { ref: "undo" });
    expect(out.text).toContain("can't be read");
    expect(mocks.undoMetaFormFix).not.toHaveBeenCalled();
  });
});
