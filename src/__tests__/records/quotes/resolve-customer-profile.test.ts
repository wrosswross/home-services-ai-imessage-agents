import { beforeEach, describe, expect, it, vi } from "vitest";

const userFindFirst = vi.fn();
const userCreate = vi.fn();
const customerProfileCreate = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    user: { findFirst: userFindFirst, create: userCreate },
    customerProfile: { create: customerProfileCreate },
  },
}));

describe("resolveCustomerProfileId — strict phone normalization (comms parity)", () => {
  beforeEach(() => {
    vi.resetModules();
    [userFindFirst, userCreate, customerProfileCreate].forEach((m) => m.mockReset());
  });

  it("normalizes a loosely-formatted phone before using it to look up an existing user", async () => {
    userFindFirst.mockResolvedValueOnce({
      id: "u-existing",
      customerProfile: { id: "cp-existing" },
    });

    const { resolveCustomerProfileId } = await import("@/records/lib/quotes/resolve-customer-profile");
    const result = await resolveCustomerProfileId({
      customerName: "Jane Doe",
      customerEmail: null,
      customerPhone: "(404) 555-0101",
    });

    expect(result).toBe("cp-existing");
    expect(userFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ phone: "+14045550101" }] },
      }),
    );
  });

  it("persists the strictly-normalized phone (not the raw input) on a newly-minted shadow user", async () => {
    userFindFirst.mockResolvedValueOnce(null);
    userCreate.mockResolvedValueOnce({ customerProfile: { id: "cp-new" } });

    const { resolveCustomerProfileId } = await import("@/records/lib/quotes/resolve-customer-profile");
    const result = await resolveCustomerProfileId({
      customerName: "Jane Doe",
      customerEmail: "jane@example.com",
      customerPhone: "404.555.0101",
    });

    expect(result).toBe("cp-new");
    expect(userCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ phone: "+14045550101" }),
      }),
    );
  });

  // BEHAVIOR CHANGE: previously any non-empty trimmed string was used as-is
  // (e.g. "not-a-phone" would have been stored verbatim on User.phone). Now a
  // phone that fails strict E.164 normalization is treated as absent, so a
  // request with only garbage phone + no email can no longer create/link a
  // profile (this function's contract already allows degrading to null).
  it("treats an unnormalizable phone as absent instead of storing it verbatim", async () => {
    const { resolveCustomerProfileId } = await import("@/records/lib/quotes/resolve-customer-profile");
    const result = await resolveCustomerProfileId({
      customerName: "Jane Doe",
      customerEmail: null,
      customerPhone: "not-a-phone",
    });

    expect(result).toBeNull();
    expect(userFindFirst).not.toHaveBeenCalled();
  });

  it("still resolves via email alone when the phone is garbage", async () => {
    userFindFirst.mockResolvedValueOnce({
      id: "u-existing",
      customerProfile: { id: "cp-existing" },
    });

    const { resolveCustomerProfileId } = await import("@/records/lib/quotes/resolve-customer-profile");
    const result = await resolveCustomerProfileId({
      customerName: "Jane Doe",
      customerEmail: "jane@example.com",
      customerPhone: "not-a-phone",
    });

    expect(result).toBe("cp-existing");
    expect(userFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ email: "jane@example.com" }] },
      }),
    );
  });
});
