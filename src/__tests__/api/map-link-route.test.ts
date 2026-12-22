import { beforeEach, describe, expect, it, vi } from "vitest";

const mockResolve = vi.hoisted(() => vi.fn());
vi.mock("@/lib/lead-alerts/map-link", () => ({ resolveMapLink: mockResolve }));

import { GET } from "@/app/m/[code]/route";

const call = (code: string) =>
  GET(new Request(`http://localhost/m/${code}`), { params: Promise.resolve({ code }) });

beforeEach(() => {
  mockResolve.mockReset();
});

describe("GET /m/[code]", () => {
  it("redirects a known code to Google Maps", async () => {
    const target = "https://www.google.com/maps/search/?api=1&query=742+Ponce";
    mockResolve.mockResolvedValue(target);
    const res = await call("abcdEFGH23");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(target);
    expect(res.headers.get("cache-control")).toContain("private");
  });

  it("404s an unknown code", async () => {
    mockResolve.mockResolvedValue(null);
    expect((await call("abcdEFGH23")).status).toBe(404);
  });

  it("503s when the lookup fails", async () => {
    mockResolve.mockRejectedValue(new Error("db down"));
    expect((await call("abcdEFGH23")).status).toBe(503);
  });
});
