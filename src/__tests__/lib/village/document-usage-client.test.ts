import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { COMMS_INTERNAL_SECRET: "s".repeat(32) } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/village/owner-base-url", () => ({ villageOwnerBaseUrl: () => "https://v.test" }));

import { claimDocumentUsage } from "@/lib/village/document-usage-client";

const INPUT = { providerProfileId: "p1", kind: "quote" as const, documentId: "q1" };
const json = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

afterEach(() => vi.unstubAllGlobals());

describe("claimDocumentUsage", () => {
  it("posts the document to Village and allows the send", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(200, { allowed: true }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await claimDocumentUsage(INPUT)).toEqual({ allowed: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://v.test/api/internal/comms/document-usage");
    expect(JSON.parse(String(init.body))).toEqual(INPUT);
  });

  it("returns the count and reset date when the month is used up", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        json(200, { allowed: false, used: 10, included: 10, resetsOn: "2026-12-01T00:00:00.000Z" }),
      ),
    );
    expect(await claimDocumentUsage(INPUT)).toEqual({
      allowed: false,
      used: 10,
      included: 10,
      resetsOn: "2026-12-01T00:00:00.000Z",
    });
  });

  it("lets the send through when Village is down, slow or has no such route yet", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect(await claimDocumentUsage(INPUT)).toEqual({ allowed: true });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(404, { error: "Not found" })));
    expect(await claimDocumentUsage(INPUT)).toEqual({ allowed: true });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(500, null)));
    expect(await claimDocumentUsage(INPUT)).toEqual({ allowed: true });
  });
});
