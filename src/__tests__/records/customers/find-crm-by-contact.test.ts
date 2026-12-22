// Separate customers can share an email or phone (PR #240). The oldest owns
// the contact, unless a name is given and exactly one of them has it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.fn();
const findMany = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    customer: {
      findFirst: (...a: unknown[]) => findFirst(...a),
      findMany: (...a: unknown[]) => findMany(...a),
    },
  },
}));
vi.mock("@/records/lib/comms/server", () => ({ signedCommsFetch: vi.fn() }));

import { contactNameMatches, findCrmByContact } from "@/records/lib/customers/dossier";

const row = (id: string, name: string) => ({ id, name, email: "home@example.com", phone: null });
// Oldest first, as the query orders them.
const WALTER = row("c1", "Walter Reyes");
const CAROLINE = row("c2", "Caroline Reyes");
const BILLY = row("c3", "Billy R Test");

describe("findCrmByContact", () => {
  beforeEach(() => {
    findFirst.mockReset();
    findMany.mockReset();
  });

  it("keeps the oldest match when no name is given", async () => {
    findFirst.mockResolvedValue(WALTER);
    const result = await findCrmByContact("p1", { phone: null, email: "home@example.com" });
    expect(result).toBe(WALTER);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    );
    expect(findMany).not.toHaveBeenCalled();
  });

  it("picks the one contact match whose name matches, ignoring case", async () => {
    findMany.mockResolvedValue([WALTER, CAROLINE, BILLY]);
    const result = await findCrmByContact("p1", {
      phone: null,
      email: "home@example.com",
      name: "caroline REYES",
    });
    expect(result).toBe(CAROLINE);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        // Only this provider's customers: another tenant's namesake never wins.
        where: expect.objectContaining({ providerProfileId: "p1" }),
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    );
  });

  it("matches on first and last name when one side has a middle name", async () => {
    findMany.mockResolvedValue([WALTER, row("c4", "Caroline Ann Reyes")]);
    const result = await findCrmByContact("p1", {
      phone: null,
      email: "home@example.com",
      name: "Caroline Reyes",
    });
    expect(result?.id).toBe("c4");
  });

  it("keeps the oldest when no contact match has the name", async () => {
    findMany.mockResolvedValue([WALTER, CAROLINE]);
    const result = await findCrmByContact("p1", {
      phone: null,
      email: "home@example.com",
      name: "Someone Else",
    });
    expect(result).toBe(WALTER);
  });

  it("keeps the oldest when more than one contact match has the name", async () => {
    findMany.mockResolvedValue([WALTER, CAROLINE, row("c5", "caroline reyes")]);
    const result = await findCrmByContact("p1", {
      phone: null,
      email: "home@example.com",
      name: "Caroline Reyes",
    });
    expect(result).toBe(WALTER);
  });

  it("returns null with no contact match", async () => {
    findMany.mockResolvedValue([]);
    const result = await findCrmByContact("p1", {
      phone: null,
      email: "x@example.com",
      name: "A B",
    });
    expect(result).toBeNull();
  });

  it("does not query without a phone or email", async () => {
    const result = await findCrmByContact("p1", { phone: null, email: null, name: "A B" });
    expect(result).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("contactNameMatches", () => {
  it.each([
    ["Walter Reyes", "walter reyes", true],
    ["  Walter   Reyes ", "Walter Reyes", true],
    ["Ms. Georgia Whitfield", "Georgia Whitfield", true],
    ["Georgia Ann Whitfield", "Georgia Whitfield", true],
    ["Georgia", "Georgia Whitfield", false],
    ["Bob Reyes", "Robert Reyes", false],
    ["O’Brien Kelly", "o'brien kelly", true],
    ["Олена Коваль", "олена коваль", true],
    ["Олена Коваль", "Олена Шевченко", false],
    ["José Núñez", "Jose Nunez", true],
    ["Georgia Smith", "Georgia Whitfield", false],
    ["", "Georgia Whitfield", false],
  ])("%s vs %s -> %s", (given, saved, expected) => {
    expect(contactNameMatches(given, saved)).toBe(expected);
  });
});
