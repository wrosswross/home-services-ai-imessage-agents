// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { create, findUnique, update } = vi.hoisted(() => ({
  create: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@/records/lib/prisma", () => ({ prisma: { metaLeadReceipt: { create, findUnique, update } } }));

import { Prisma } from "@/records/db/client";

import { recordMetaLeadReceipt } from "@/records/lib/meta/lead-receipts";
import type { MetaLead } from "@/records/lib/meta/lead-ads";

const change = { leadgenId: "lg_1", pageId: "page_1", formId: "f_1", adId: null };
const lead: MetaLead = {
  id: "lg_1",
  createdTime: null,
  fieldData: [],
  adId: "ad_1",
  adName: "Hey Bill",
  adsetId: "adset_1",
  adsetName: "Broad",
  campaignId: "camp_1",
  campaignName: "Spring",
  formId: null,
  platform: "fb",
  isOrganic: false,
  disclaimerResponses: [],
};

const duplicate = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "6",
  });

const emptyRow = {
  isTest: false,
  connectionId: null,
  pageId: "page_1",
  formId: "f_1",
  adId: null,
  adsetId: null,
  campaignId: null,
  campaignName: null,
  adName: null,
  platform: null,
  textingBoxTicked: null,
  textingHeld: null,
  formName: null,
  answers: null,
  providerLeadId: null,
  legacyLeadId: null,
};

describe("recordMetaLeadReceipt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue({ id: "r_1" });
    update.mockResolvedValue({ id: "r_1" });
  });

  it("creates one receipt per leadgen id with the lead's fields", async () => {
    await recordMetaLeadReceipt({
      change,
      lead,
      connectionId: null,
      isTest: false,
      providerLeadId: "plead_1",
      legacyLeadId: "lead_1",
    });
    expect(create.mock.calls[0]![0].data).toEqual({
      leadgenId: "lg_1",
      connectionId: null,
      pageId: "page_1",
      formId: "f_1",
      adId: "ad_1",
      adsetId: "adset_1",
      campaignId: "camp_1",
      campaignName: "Spring",
      adName: "Hey Bill",
      platform: "fb",
      isTest: false,
      textingBoxTicked: null,
      textingHeld: null,
      formName: null,
      providerLeadId: "plead_1",
      legacyLeadId: "lead_1",
      receivedVia: "webhook",
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps the form's name, every answer and why Vinny held back, for the lead sheet", async () => {
    await recordMetaLeadReceipt({
      change,
      lead,
      connectionId: "conn_1",
      isTest: false,
      textingBoxTicked: false,
      textingHeld: "not_ticked",
      formName: "Fall cleanup form",
      answers: [{ question: "Zip code", answer: "30338" }],
    });
    expect(create.mock.calls[0]![0].data).toMatchObject({
      textingBoxTicked: false,
      textingHeld: "not_ticked",
      formName: "Fall cleanup form",
      answers: [{ question: "Zip code", answer: "30338" }],
    });
  });

  it("writes a receipt from the webhook change alone when the lead was not fetched", async () => {
    await recordMetaLeadReceipt({ change, lead: null, connectionId: "conn_1", isTest: false });
    expect(create.mock.calls[0]![0].data).toMatchObject({
      leadgenId: "lg_1",
      connectionId: "conn_1",
      pageId: "page_1",
      formId: "f_1",
      adId: null,
      campaignName: null,
    });
  });

  it("fills only the empty fields on a later write, never overwriting", async () => {
    create.mockRejectedValue(duplicate());
    findUnique.mockResolvedValue({ ...emptyRow, connectionId: "conn_1" });
    await recordMetaLeadReceipt({
      change,
      lead,
      connectionId: "conn_other",
      isTest: false,
      providerLeadId: "plead_1",
      legacyLeadId: "lead_1",
    });
    expect(update.mock.calls[0]![0]).toMatchObject({
      where: { leadgenId: "lg_1" },
      data: {
        adId: "ad_1",
        adsetId: "adset_1",
        campaignId: "camp_1",
        campaignName: "Spring",
        adName: "Hey Bill",
        platform: "fb",
        providerLeadId: "plead_1",
        legacyLeadId: "lead_1",
      },
    });
    expect(update.mock.calls[0]![0].data).not.toHaveProperty("connectionId");
    expect(update.mock.calls[0]![0].data).not.toHaveProperty("pageId");
  });

  it("does nothing on a repeat write with nothing new", async () => {
    create.mockRejectedValue(duplicate());
    findUnique.mockResolvedValue({ ...emptyRow });
    await recordMetaLeadReceipt({ change, lead: null, connectionId: null, isTest: false });
    expect(update).not.toHaveBeenCalled();
  });

  it("never throws when the write fails", async () => {
    create.mockRejectedValue(new Error("relation does not exist"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      recordMetaLeadReceipt({ change, lead, connectionId: "conn_1", isTest: true }),
    ).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
