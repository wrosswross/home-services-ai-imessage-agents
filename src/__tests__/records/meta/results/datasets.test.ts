// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({ findConnection: vi.fn(), updateConnection: vi.fn() }));
vi.mock("@/records/lib/prisma", () => ({
  prisma: { metaPageConnection: { findUnique: h.findConnection, update: h.updateConnection } },
}));

import {
  chooseDataset,
  listReachableDatasets,
  lookUpDataset,
  pickDataset,
} from "@/records/lib/meta/results/datasets";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => {
  h.findConnection.mockReset();
  h.updateConnection.mockReset();
  h.findConnection.mockResolvedValue({
    id: "conn1",
    adsTokenCiphertext: "enc",
    datasetId: null,
    datasetLookup: null,
  });
});

describe("chooseDataset", () => {
  it("picks only one CRM dataset by itself", () => {
    expect(chooseDataset([{ id: "1", name: "CRM", isCrm: true }])).toEqual({
      lookup: "found",
      dataset: { id: "1", name: "CRM", isCrm: true },
    });
    expect(chooseDataset([{ id: "1", name: "Web", isCrm: false }]).lookup).toBe("pick");
    expect(chooseDataset([]).lookup).toBe("none");
    const two = chooseDataset([
      { id: "2", name: "Web", isCrm: false },
      { id: "1", name: "CRM", isCrm: true },
    ]);
    expect(two.lookup === "pick" && two.datasets.map((d) => d.id)).toEqual(["1", "2"]);
  });
});

describe("listReachableDatasets", () => {
  it("reads each shared ad account's adspixels, without repeats or unavailable ones", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("me/adaccounts"))
        return ok({
          data: [
            { id: "act_1", name: "A" },
            { id: "act_2", name: "B" },
          ],
        });
      if (url.includes("act_1/adspixels"))
        return ok({ data: [{ id: "9", name: "Ridgeline CRM", is_crm: true }] });
      return ok({
        data: [
          { id: "9", name: "Ridgeline CRM", is_crm: true },
          { id: "8", name: "Old", is_unavailable: true },
        ],
      });
    });
    const list = await listReachableDatasets("tok", fetchImpl as unknown as typeof fetch);
    expect(list).toEqual([{ id: "9", name: "Ridgeline CRM", isCrm: true }]);
    const url = String(fetchImpl.mock.calls[1]![0]);
    expect(url).toContain("/v27.0/act_1/adspixels?");
    expect(url).toContain("fields=id%2Cname%2Cis_crm%2Cis_unavailable");
  });
});

describe("lookUpDataset", () => {
  it("stores Village's own pick", async () => {
    const result = await lookUpDataset("conn1", {
      decrypt: () => "tok",
      list: async () => [{ id: "9", name: "CRM", isCrm: true }],
    });
    expect(result).toMatchObject({ lookup: "found", datasetId: "9" });
    expect(h.updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          datasetId: "9",
          datasetName: "CRM",
          datasetLookup: "found",
        }),
      }),
    );
  });

  it("says no ad account without a stored ads token", async () => {
    h.findConnection.mockResolvedValue({ id: "conn1", adsTokenCiphertext: null, datasetId: null });
    expect((await lookUpDataset("conn1")).lookup).toBe("no_ad_account");
  });

  it("keeps the owner's pick while it is still reachable", async () => {
    h.findConnection.mockResolvedValue({
      id: "conn1",
      adsTokenCiphertext: "enc",
      datasetId: "2",
      datasetLookup: "picked",
    });
    const result = await lookUpDataset("conn1", {
      decrypt: () => "tok",
      list: async () => [
        { id: "1", name: "A", isCrm: true },
        { id: "2", name: "B", isCrm: false },
      ],
    });
    expect(result).toMatchObject({ lookup: "picked", datasetId: "2" });
  });

  it("accepts a pick only from the reachable list", async () => {
    const list = async () => [
      { id: "1", name: "A", isCrm: true },
      { id: "2", name: "B", isCrm: false },
    ];
    expect(await pickDataset("conn1", "3", { decrypt: () => "tok", list })).toBe(false);
    expect(await pickDataset("conn1", "2", { decrypt: () => "tok", list })).toBe(true);
    expect(h.updateConnection).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ datasetId: "2", datasetLookup: "picked" }),
      }),
    );
  });
});
