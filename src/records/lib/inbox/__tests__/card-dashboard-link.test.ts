import { describe, expect, it } from "vitest";

import {
  cardRefHref,
  cardScreenHref,
  resolveCardDashboardHref,
  threadCardKindToEntityKind,
} from "@/records/lib/inbox/card-dashboard-link";

describe("resolveCardDashboardHref", () => {
  it("links quotes to the in-shell quote editor sheet", () => {
    expect(resolveCardDashboardHref("quote", "abc-123")).toBe(
      "/dashboard/quotes?sheet=quote&mode=edit&id=abc-123",
    );
  });

  it("links invoices to the in-shell invoice editor sheet", () => {
    expect(resolveCardDashboardHref("invoice", "inv-1")).toBe(
      "/dashboard/invoices?sheet=invoice&mode=edit&id=inv-1",
    );
  });

  it("links bookings to the calendar job sheet", () => {
    expect(resolveCardDashboardHref("booking", "job-9")).toBe(
      "/dashboard/calendar?sheet=job&mode=edit&id=job-9",
    );
  });

  it("returns null when entity id is missing", () => {
    expect(resolveCardDashboardHref("quote", null)).toBeNull();
    expect(resolveCardDashboardHref("quote", "")).toBeNull();
    expect(resolveCardDashboardHref(null, "abc")).toBeNull();
  });
});

describe("threadCardKindToEntityKind", () => {
  it("maps schedule cards to booking entities", () => {
    expect(threadCardKindToEntityKind("schedule")).toBe("booking");
  });

  it("returns null for review cards", () => {
    expect(threadCardKindToEntityKind("review")).toBeNull();
  });
});

describe("cardRefHref (card contract v1 route map)", () => {
  it("links records by entity and id", () => {
    expect(cardRefHref({ entity: "quote", id: "q-1" })).toBe(
      "/dashboard/quotes?sheet=quote&mode=edit&id=q-1",
    );
    expect(cardRefHref({ entity: "invoice", id: "inv-1" })).toBe(
      "/dashboard/invoices?sheet=invoice&mode=edit&id=inv-1",
    );
    expect(cardRefHref({ entity: "booking", id: "b-1" })).toBe(
      "/dashboard/calendar?sheet=job&mode=edit&id=b-1",
    );
  });

  it("opens a job in the calendar job sheet, since a job is a booking", () => {
    expect(cardRefHref({ entity: "job", id: "b-2" })).toBe(
      "/dashboard/calendar?sheet=job&mode=edit&id=b-2",
    );
  });

  it("encodes ids so model output cannot add query params", () => {
    expect(cardRefHref({ entity: "quote", id: "q-1&sheet=x" })).toBe(
      "/dashboard/quotes?sheet=quote&mode=edit&id=q-1%26sheet%3Dx",
    );
  });

  it("opens a customer's dossier over the Customers list", () => {
    expect(cardRefHref({ entity: "customer", id: "c-1" })).toBe(
      "/analytics?tab=customers&customer=c-1",
    );
  });

  it("gives no link for unknown entities or missing ids", () => {
    expect(cardRefHref({ entity: "expense" as never, id: "e-1" })).toBeNull();
    expect(cardRefHref({ entity: "constructor" as never, id: "e-1" })).toBeNull();
    expect(cardRefHref({ entity: "quote", id: "  " })).toBeNull();
    expect(cardRefHref(null)).toBeNull();
  });
});

describe("cardScreenHref", () => {
  it("links whole screens", () => {
    expect(cardScreenHref({ screen: "money" })).toBe("/dashboard/money");
    expect(cardScreenHref({ screen: "calendar" })).toBe("/dashboard/calendar");
    expect(cardScreenHref({ screen: "quotes" })).toBe("/dashboard/quotes");
    expect(cardScreenHref({ screen: "invoices" })).toBe("/dashboard/invoices");
    expect(cardScreenHref({ screen: "customers" })).toBe("/analytics?tab=customers");
    expect(cardScreenHref({ screen: "analytics" })).toBe("/analytics");
    expect(cardScreenHref({ screen: "analytics_leads" })).toBe("/analytics?tab=leads");
  });

  it("gives no link for an unknown screen", () => {
    expect(cardScreenHref({ screen: "settings" as never })).toBeNull();
    expect(cardScreenHref(undefined)).toBeNull();
  });
});
