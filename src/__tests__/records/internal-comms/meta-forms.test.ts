// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { listFormChecks, fixFormMatch, undoFormFix } = vi.hoisted(() => ({
  listFormChecks: vi.fn(),
  fixFormMatch: vi.fn(),
  undoFormFix: vi.fn(),
}));
vi.mock("@/records/lib/meta/connect/form-fix-store", () => ({ listFormChecks, fixFormMatch, undoFormFix }));

import {
  fixMetaFormForTenant,
  listMetaFormsForTenant,
  undoMetaFormFixForTenant,
} from "@/records/lib/internal-comms/meta-forms";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const tenant = { providerProfileId: PROFILE, userId: "u1", timezone: null };
const FIX_ID = "9a7b6c5d-4e3f-4a1b-8c9d-0e1f2a3b4c5d";

describe("internal meta-forms (the fix in chat)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("META_LEAD_ADS_PROVIDER_PROFILE_IDS", PROFILE);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("answers 404 for a business off the rollout list, without reading anything", async () => {
    vi.stubEnv("META_LEAD_ADS_PROVIDER_PROFILE_IDS", "");
    expect((await listMetaFormsForTenant(tenant)).status).toBe(404);
    expect((await fixMetaFormForTenant(tenant, {})).status).toBe(404);
    expect((await undoMetaFormFixForTenant(tenant, { fixId: FIX_ID })).status).toBe(404);
    expect(listFormChecks).not.toHaveBeenCalled();
  });

  it("lists the forms with Vinny's matches", async () => {
    listFormChecks.mockResolvedValue({ connectionId: "conn1", forms: [{ formId: "f1" }] });
    const out = await listMetaFormsForTenant(tenant);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ contractVersion: 1, ok: true, forms: [{ formId: "f1" }] });
  });

  it("saves a fix by the owner and returns its id for Undo", async () => {
    listFormChecks.mockResolvedValue({ connectionId: "conn1", forms: [] });
    fixFormMatch.mockResolvedValue({ ok: true, fixId: FIX_ID, form: { formId: "f1" } });
    const out = await fixMetaFormForTenant(tenant, {
      formId: "f1",
      change: { kind: "answer", answer: "Mulch", serviceId: null },
    });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ fixId: FIX_ID });
    expect(fixFormMatch).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: PROFILE,
        connectionId: "conn1",
        actorName: null,
      }),
    );
  });

  it("rejects a malformed fix", async () => {
    const out = await fixMetaFormForTenant(tenant, { formId: "f1", change: { kind: "question" } });
    expect(out.status).toBe(400);
    expect(fixFormMatch).not.toHaveBeenCalled();
  });

  it("says why an Undo can't go through", async () => {
    undoFormFix.mockResolvedValue({ ok: false, reason: "state_changed" });
    const out = await undoMetaFormFixForTenant(tenant, { fixId: FIX_ID });
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ reason: "state_changed" });
  });
});
