import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { mapLink: { findUnique: mockFindUnique, create: mockCreate } },
}));

import {
  generateMapLinkCode,
  getOrCreateMapLink,
  googleMapsSearchUrl,
  isMapLinkCode,
  mapLinkUrl,
  normalizeMapQuery,
  resolveMapLink,
} from "@/lib/lead-alerts/map-link";

const TENANT = "11111111-1111-4111-8111-111111111111";
const ADDRESS = "742 Ponce de Leon Ave NE, Atlanta, GA 30306";

const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "6",
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUnique.mockResolvedValue(null);
  mockCreate.mockImplementation(async ({ data }: { data: { code: string } }) => ({
    code: data.code,
  }));
});

describe("codes and URLs", () => {
  it("generates 10-character unambiguous codes", () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateMapLinkCode()));
    expect(codes.size).toBe(200);
    for (const code of codes) {
      expect(isMapLinkCode(code)).toBe(true);
      expect(code).not.toMatch(/[0O1lI]/);
    }
  });

  it("rejects malformed codes", () => {
    expect(isMapLinkCode("short")).toBe(false);
    expect(isMapLinkCode("../../etc/x")).toBe(false);
  });

  it("builds a short link and a Google Maps search URL", () => {
    expect(mapLinkUrl("abcdEFGH23", "https://go.example.com/")).toBe(
      "https://go.example.com/m/abcdEFGH23",
    );
    expect(googleMapsSearchUrl(ADDRESS)).toBe(
      "https://www.google.com/maps/search/?api=1&query=742+Ponce+de+Leon+Ave+NE%2C+Atlanta%2C+GA+30306",
    );
  });

  it("normalizes queries and refuses URLs", () => {
    expect(normalizeMapQuery("  742  Ponce\nde Leon ")).toBe("742 Ponce de Leon");
    expect(normalizeMapQuery("ab")).toBeNull();
    expect(normalizeMapQuery("https://evil.example.com")).toBeNull();
  });
});

describe("getOrCreateMapLink", () => {
  it("creates a short link the first time", async () => {
    const url = await getOrCreateMapLink(TENANT, ADDRESS);
    expect(url).toMatch(/\/m\/[A-Za-z2-9]{10}$/);
    expect(url!.length).toBeLessThan(60);
    expect(mockCreate).toHaveBeenCalledWith({
      data: { tenantId: TENANT, query: ADDRESS, code: expect.any(String) },
      select: { code: true },
    });
  });

  it("reuses the existing link for the same address", async () => {
    mockFindUnique.mockResolvedValueOnce({ code: "abcdEFGH23" });
    expect(await getOrCreateMapLink(TENANT, ADDRESS)).toMatch(/\/m\/abcdEFGH23$/);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("returns the winner's link when a concurrent alert created it first", async () => {
    mockCreate.mockRejectedValueOnce(uniqueViolation());
    mockFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ code: "zzzzEFGH23" });
    expect(await getOrCreateMapLink(TENANT, ADDRESS)).toMatch(/\/m\/zzzzEFGH23$/);
  });

  it("retries with a new code on a code collision", async () => {
    mockCreate.mockRejectedValueOnce(uniqueViolation());
    expect(await getOrCreateMapLink(TENANT, ADDRESS)).toMatch(/\/m\//);
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it("returns null instead of throwing when the database fails", async () => {
    mockFindUnique.mockRejectedValueOnce(new Error("db down"));
    expect(await getOrCreateMapLink(TENANT, ADDRESS)).toBeNull();
  });

  it("returns null for an unusable address without touching the database", async () => {
    expect(await getOrCreateMapLink(TENANT, " ")).toBeNull();
    expect(mockFindUnique).not.toHaveBeenCalled();
  });
});

describe("resolveMapLink", () => {
  it("resolves a known code to a Google Maps URL", async () => {
    mockFindUnique.mockResolvedValueOnce({ query: ADDRESS });
    expect(await resolveMapLink("abcdEFGH23")).toBe(googleMapsSearchUrl(ADDRESS));
    expect(mockFindUnique).toHaveBeenCalledWith({
      where: { code: "abcdEFGH23" },
      select: { query: true },
    });
  });

  it("returns null for unknown or malformed codes", async () => {
    expect(await resolveMapLink("abcdEFGH23")).toBeNull();
    expect(await resolveMapLink("bad")).toBeNull();
    expect(mockFindUnique).toHaveBeenCalledTimes(1);
  });
});
