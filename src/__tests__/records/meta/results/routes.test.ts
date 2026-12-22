// @vitest-environment node

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  connFind: vi.fn(),
  connUpdate: vi.fn(),
  requireMetaOwner: vi.fn(),
  ownerView: vi.fn(),
  pickDataset: vi.fn(),
  lookUpDataset: vi.fn(),
  queue: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: { metaPageConnection: { findUnique: h.connFind, update: h.connUpdate } },
}));
vi.mock("@/records/lib/meta/connect/auth", () => ({ requireMetaOwner: h.requireMetaOwner }));
vi.mock("@/records/lib/meta/connect/owner-state", () => ({ getMetaOwnerView: h.ownerView }));
vi.mock("@/records/lib/meta/results/datasets", () => ({
  pickDataset: h.pickDataset,
  lookUpDataset: h.lookUpDataset,
}));
vi.mock("@/records/lib/meta/results/queue", () => ({ queueMetaResults: h.queue }));

import { GET as datasets } from "@/app/api/meta/connection/datasets/route";
import { PATCH } from "@/app/api/meta/connection/route";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const patch = (body: unknown) =>
  PATCH(
    new NextRequest("https://village.example.com/api/meta/connection", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("META_LEAD_ADS_PROVIDER_PROFILE_IDS", PROFILE);
  vi.stubEnv("META_CAPI_ENABLED", "true");
  h.requireMetaOwner.mockResolvedValue({ providerProfileId: PROFILE, firstName: "Jordan" });
  h.ownerView.mockResolvedValue({ state: "connected" });
  h.connFind.mockResolvedValue({
    id: "conn1",
    sendResults: false,
    status: "active",
    datasetId: null,
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("PATCH /api/meta/connection, results", () => {
  it("switches results on from now and nudges a send", async () => {
    const res = await patch({ sendResults: true });
    expect(res.status).toBe(200);
    const data = h.connUpdate.mock.calls[0]![0].data;
    expect(data.sendResults).toBe(true);
    expect(data.resultsSince).toBeInstanceOf(Date);
    expect(h.queue).toHaveBeenCalledWith(PROFILE, "owner");
  });

  it("switches results off without a send", async () => {
    h.connFind.mockResolvedValue({ id: "conn1", sendResults: true });
    await patch({ sendResults: false });
    expect(h.connUpdate.mock.calls[0]![0].data).toEqual({ sendResults: false });
    expect(h.queue).not.toHaveBeenCalled();
  });

  it("is 404 while META_CAPI_ENABLED is off", async () => {
    vi.stubEnv("META_CAPI_ENABLED", "");
    expect((await patch({ sendResults: true })).status).toBe(404);
    expect(h.connUpdate).not.toHaveBeenCalled();
    // Who Vinny texts first still saves.
    expect((await patch({ textingMode: "checkbox" })).status).toBe(200);
  });

  it("takes a dataset only when Village can reach it", async () => {
    h.pickDataset.mockResolvedValueOnce(false);
    expect((await patch({ datasetId: "123" })).status).toBe(400);
    h.pickDataset.mockResolvedValueOnce(true);
    expect((await patch({ datasetId: "123" })).status).toBe(200);
    expect(h.pickDataset).toHaveBeenLastCalledWith("conn1", "123");
    expect((await patch({ datasetId: "act_1; drop" })).status).toBe(400);
  });

  it("rejects an empty change", async () => {
    expect((await patch({})).status).toBe(400);
  });
});

describe("GET /api/meta/connection/datasets", () => {
  it("lists ids and names only, and sends what is due once Village found the dataset", async () => {
    h.lookUpDataset.mockResolvedValue({
      lookup: "found",
      datasetId: "9",
      datasets: [{ id: "9", name: "Ridgeline CRM", isCrm: true }],
    });
    const res = await datasets();
    expect(await res.json()).toEqual({
      datasets: [{ id: "9", name: "Ridgeline CRM" }],
      datasetId: "9",
      view: { state: "connected" },
    });
    expect(h.queue).toHaveBeenCalledWith(PROFILE, "owner");
  });

  it("is 404 while the feature is off", async () => {
    vi.stubEnv("META_CAPI_ENABLED", "0");
    expect((await datasets()).status).toBe(404);
    expect(h.lookUpDataset).not.toHaveBeenCalled();
  });
});
