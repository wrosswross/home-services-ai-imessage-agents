// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { entities, db } = vi.hoisted(() => ({
  entities: { listQboCustomers: vi.fn(), listQboItems: vi.fn() },
  db: {
    links: [] as Record<string, unknown>[],
    customers: [] as Record<string, unknown>[],
    services: [] as Record<string, unknown>[],
  },
}));
vi.mock("@/records/lib/quickbooks/entities", () => entities);
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    quickBooksConnection: {
      findUniqueOrThrow: vi.fn(async () => ({
        id: "conn1",
        realmId: "r1",
        providerProfileId: "p1",
        providerProfile: { timezone: "America/New_York" },
      })),
    },
    customer: { findMany: vi.fn(async () => db.customers) },
    providerService: { findMany: vi.fn(async () => db.services) },
    servicePackage: { findMany: vi.fn(async () => []) },
    addOn: { findMany: vi.fn(async () => []) },
    quickBooksLink: { findMany: vi.fn(async () => db.links) },
  },
}));

import { buildQuickBooksPreview } from "@/records/lib/quickbooks/preview";

const c = (id: string, name: string, email: string | null = null) => ({
  id,
  name,
  email,
  phone: null,
  addressLine1: null,
  city: null,
  state: null,
  zip: null,
});
const q = (
  id: string,
  displayName: string,
  email: string | null = null,
  city: string | null = null,
) => ({
  id,
  syncToken: "0",
  displayName,
  email,
  phones: [],
  city,
  line1: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.links = [];
  db.customers = [
    c("a", "Dana Whitfield", "dana@x.example.com"),
    c("b", "Lisa Park"),
    c("d", "Sam Ortega"),
  ];
  db.services = [
    { id: "s1", name: "House wash", description: null, basePriceCents: 0 },
    { id: "s2", name: "Roof soft wash", description: null, basePriceCents: 0 },
  ];
  entities.listQboCustomers.mockResolvedValue([
    q("1", "Dana W.", "dana@x.example.com"),
    q("2", "Lisa Park", "lisa.park@example.com", "Brookhaven"),
    q("3", "Lisa Park", null, "Sandy Springs"),
  ]);
  entities.listQboItems.mockResolvedValue([
    { id: "5", syncToken: "0", name: "House wash", type: "Service" },
  ]);
});

describe("buildQuickBooksPreview", () => {
  it("found, new and to check, for customers and services", async () => {
    const preview = await buildQuickBooksPreview({
      connectionId: "conn1",
      syncFrom: new Date("2026-11-01T00:00:00Z"),
    });
    expect(preview.customers).toMatchObject({ total: 3, found: 1, created: 1 });
    expect(preview.customers.toCheck).toEqual([
      {
        customerId: "b",
        name: "Lisa Park",
        phone: null,
        email: null,
        candidates: [
          { id: "2", name: "Lisa Park", email: "lisa.park@example.com", city: "Brookhaven" },
          { id: "3", name: "Lisa Park", email: null, city: "Sandy Springs" },
        ],
      },
    ]);
    expect(preview.services).toEqual({ total: 2, found: 1, created: 1 });
  });

  it("the owner's picks count, and nothing is read when everything is linked", async () => {
    db.customers = [c("b", "Lisa Park")];
    db.services = [];
    db.links = [{ villageKind: "customer", villageId: "b", qboId: null, matchMethod: "owner_new" }];
    const preview = await buildQuickBooksPreview({
      connectionId: "conn1",
      syncFrom: new Date("2026-11-01T00:00:00Z"),
    });
    expect(preview.customers).toMatchObject({ total: 1, found: 0, created: 1, toCheck: [] });
    expect(entities.listQboCustomers).not.toHaveBeenCalled();
    expect(entities.listQboItems).not.toHaveBeenCalled();
  });
});
