import { describe, expect, it } from "vitest";

import type { QboCustomer, QboItem } from "@/records/lib/quickbooks/entities";
import {
  customerNameCandidates,
  emailsOf,
  itemNameCandidates,
  linkedCustomerQboIds,
  matchCustomer,
  matchCustomers,
  matchItem,
  normalizePhone,
  sanitizeQboName,
  type VillageCustomer,
} from "@/records/lib/quickbooks/match";
import {
  customerCreateBody,
  customerHash,
  customerUpdateBody,
  hashFieldsPart,
  hashNamePart,
  itemCreateBody,
  qboRequestId,
} from "@/records/lib/quickbooks/payloads";

const village = (over: Partial<VillageCustomer> = {}): VillageCustomer => ({
  id: "c1",
  name: "Lisa Park",
  email: null,
  phone: null,
  addressLine1: null,
  city: null,
  state: null,
  zip: null,
  ...over,
});

const qbo = (over: Partial<QboCustomer> & { id: string }): QboCustomer => ({
  syncToken: "0",
  displayName: "Someone",
  email: null,
  phones: [],
  city: null,
  line1: null,
  ...over,
});

describe("customer matching (email, then phone, then exact name)", () => {
  it("email wins, case and spaces ignored, and a QuickBooks field may hold several", () => {
    const rows = [
      qbo({ id: "1", displayName: "L. Park", email: "billing@x.example.com, Lisa.Park@example.com" }),
      qbo({ id: "2", displayName: "Lisa Park" }),
    ];
    const match = matchCustomer(village({ email: " lisa.park@example.com " }), rows);
    expect(match).toMatchObject({ kind: "matched", method: "email", qbo: { id: "1" } });
    expect(emailsOf("a@x.example.com; b@y.example.com")).toEqual(["a@x.example.com", "b@y.example.com"]);
  });

  it("phone by digits only, with a US leading 1 dropped", () => {
    expect(normalizePhone("+1 (404) 555-0161")).toBe("4045550161");
    expect(normalizePhone("555")).toBeNull();
    const rows = [qbo({ id: "7", phones: ["404.555.0161"] })];
    expect(matchCustomer(village({ phone: "(404) 555-0161" }), rows)).toMatchObject({
      kind: "matched",
      method: "phone",
    });
  });

  it("an exact name only when one customer has it; two go to the owner", () => {
    const one = [qbo({ id: "1", displayName: "lisa  park" })];
    expect(matchCustomer(village(), one)).toMatchObject({ kind: "matched", method: "name" });
    const two = [
      qbo({ id: "1", displayName: "Lisa Park", city: "Brookhaven" }),
      qbo({ id: "2", displayName: "Lisa Park", city: "Sandy Springs" }),
    ];
    const match = matchCustomer(village({ phone: "4045550161" }), two);
    expect(match.kind).toBe("check");
    expect(match.kind === "check" && match.candidates.map((c) => c.id)).toEqual(["1", "2"]);
  });

  it("two QuickBooks customers sharing an email go to the owner, not the first", () => {
    const rows = [qbo({ id: "1", email: "fam@x.example.com" }), qbo({ id: "2", email: "fam@x.example.com" })];
    expect(matchCustomer(village({ email: "fam@x.example.com" }), rows).kind).toBe("check");
  });

  it("nothing in common: a new customer", () => {
    expect(matchCustomer(village(), [qbo({ id: "1", displayName: "Omar Haddad" })])).toEqual({
      kind: "new",
    });
  });

  it("two Village customers claiming one QuickBooks customer by name both ask", () => {
    const rows = [qbo({ id: "9", displayName: "Mike Chen" })];
    const results = matchCustomers(
      [village({ id: "a", name: "Mike Chen" }), village({ id: "b", name: "Mike Chen" })],
      rows,
    );
    expect(results.get("a")?.kind).toBe("check");
    expect(results.get("b")?.kind).toBe("check");
  });

  it("two Village customers sharing an email with one QuickBooks customer both ask", () => {
    const rows = [qbo({ id: "9", displayName: "Lisa Park", email: "lisa@example.com" })];
    const results = matchCustomers(
      [
        village({ id: "a", email: "lisa@example.com" }),
        village({ id: "b", name: "Lisa P.", email: "LISA@example.com" }),
      ],
      rows,
    );
    expect(results.get("a")?.kind).toBe("check");
    expect(results.get("b")?.kind).toBe("check");
  });

  it("a QuickBooks customer already linked to another Village customer asks", () => {
    const rows = [qbo({ id: "9", displayName: "Lisa Park", phones: ["404-555-0161"] })];
    const results = matchCustomers(
      [village({ id: "b", phone: "(404) 555-0161" })],
      rows,
      linkedCustomerQboIds([{ villageKind: "customer", qboId: "9" }]),
    );
    expect(results.get("b")).toEqual({ kind: "check", candidates: [rows[0]] });
  });

  it("a name clash adds the city, then the street, then a number", () => {
    expect(
      customerNameCandidates(village({ city: "Sandy Springs", addressLine1: "12 Oak St" })),
    ).toEqual([
      "Lisa Park",
      "Lisa Park, Sandy Springs",
      "Lisa Park, 12 Oak St",
      "Lisa Park (2)",
      "Lisa Park (3)",
    ]);
    expect(sanitizeQboName("Lawn:\tfront\nyard")).toBe("Lawn front yard");
  });
});

describe("item matching", () => {
  const items: QboItem[] = [{ id: "5", syncToken: "0", name: "House Wash", type: "Service" }];
  it("matches by name, case ignored; colons can't be in a QuickBooks name", () => {
    expect(matchItem("house wash", items)?.id).toBe("5");
    expect(matchItem("Roof soft wash", items)).toBeNull();
    expect(itemNameCandidates("Lawn: front")).toEqual([
      "Lawn front",
      "Lawn front (2)",
      "Lawn front (3)",
    ]);
  });
});

describe("payloads", () => {
  const customer = village({
    email: "lisa@example.com",
    phone: "4045550161",
    city: "Brookhaven",
    state: "GA",
  });

  it("create sends only what Village has", () => {
    expect(customerCreateBody(customer, "Lisa Park")).toEqual({
      DisplayName: "Lisa Park",
      PrimaryEmailAddr: { Address: "lisa@example.com" },
      PrimaryPhone: { FreeFormNumber: "4045550161" },
      BillAddr: { City: "Brookhaven", CountrySubDivisionCode: "GA" },
    });
    expect(customerCreateBody(village(), "Lisa Park")).toEqual({ DisplayName: "Lisa Park" });
  });

  it("update is sparse with the SyncToken, and names only when asked", () => {
    expect(customerUpdateBody(village(), { qboId: "58", syncToken: "3" }, null)).toEqual({
      Id: "58",
      SyncToken: "3",
      sparse: true,
    });
    expect(
      customerUpdateBody(village(), { qboId: "58", syncToken: "3" }, "Lisa Kim"),
    ).toMatchObject({ DisplayName: "Lisa Kim" });
  });

  it("the hash keeps the name apart from the contact fields", () => {
    const before = customerHash(customer);
    const emailEdit = customerHash({ ...customer, email: "new@example.com" });
    const rename = customerHash({ ...customer, name: "Lisa Kim" });
    expect(before).toHaveLength(64);
    expect(hashNamePart(emailEdit)).toBe(hashNamePart(before));
    expect(hashFieldsPart(emailEdit)).not.toBe(hashFieldsPart(before));
    expect(hashNamePart(rename)).not.toBe(hashNamePart(before));
    expect(hashFieldsPart(rename)).toBe(hashFieldsPart(before));
  });

  it("requestid is deterministic and under Intuit's 50 characters", () => {
    const a = qboRequestId(["conn", "realm", "customer", "c1", "Lisa Park"]);
    expect(a).toBe(qboRequestId(["conn", "realm", "customer", "c1", "Lisa Park"]));
    expect(a).not.toBe(qboRequestId(["conn", "realm", "customer", "c1", "Lisa Park, Brookhaven"]));
    expect(a.length).toBeLessThanOrEqual(50);
  });

  it("items are Service items to the income account picked at connect", () => {
    expect(
      itemCreateBody("House wash", "79", { description: "Full house", priceCents: 24000 }),
    ).toEqual({
      Name: "House wash",
      Type: "Service",
      IncomeAccountRef: { value: "79" },
      Description: "Full house",
      UnitPrice: 240,
    });
  });
});
