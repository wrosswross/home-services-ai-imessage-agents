import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLookupCustomerFromCrm = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockFindExistingCustomerProfileId = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomerFromCrm: mockLookupCustomerFromCrm,
  lookupCustomer: mockLookupCustomer,
  findExistingCustomerProfileId: mockFindExistingCustomerProfileId,
}));

import {
  hydrateCrmContact,
  displayCrmName,
  formatCrmAddress,
  needsContactLines,
  missingContactSendHint,
} from "@/lib/tools/provider/crm-contact-hydrate";

const crmPriya = {
  customerProfileId: null,
  crmCustomerId: "crm-priya",
  userId: null,
  firstName: "Priya",
  lastName: "Shah",
  phone: "+14045550101",
  email: "priya@example.com",
  addressLine1: "12 Oak St",
  city: "Atlanta",
  state: "GA",
  zip: "30309",
  bookingsWithThisProvider: 0,
  lastBookingAt: null,
  lastInvoiceStatus: null,
  clientNote: null,
  source: "crm" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLookupCustomerFromCrm.mockResolvedValue([]);
  mockLookupCustomer.mockResolvedValue([]);
  mockFindExistingCustomerProfileId.mockResolvedValue(null);
});

describe("hydrateCrmContact", () => {
  it("links contact info + the existing customer record on a single CRM name match", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([crmPriya]);
    mockFindExistingCustomerProfileId.mockResolvedValueOnce("cp-priya");

    const result = await hydrateCrmContact({
      tenantId: "tenant-A",
      customerName: "Priya",
      documentLabel: "invoice",
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("unreachable");

    // The CRM customer id is linked (the existing customer record)...
    expect(result.customerId).toBe("crm-priya");
    // ...and so is the reachable customer_profile resolved by that contact info.
    expect(result.customerProfileId).toBe("cp-priya");
    // Contact fields are hydrated from the CRM match, not left blank.
    expect(result.customerEmail).toBe("priya@example.com");
    expect(result.customerPhone).toBe("+14045550101");
    expect(result.customerAddress).toBe("12 Oak St, Atlanta, GA 30309");
    expect(result.hasReachableChannel).toBe(true);
    expect(result.crmMatched).toBe(true);

    // The profile lookup used the CRM-resolved contact, not caller-supplied
    // values (there were none: this proves the CRM data actually flowed
    // through instead of being silently dropped).
    expect(mockFindExistingCustomerProfileId).toHaveBeenCalledWith({
      email: "priya@example.com",
      phone: "+14045550101",
    });
  });

  it("prefers explicitly-provided contact fields over the CRM match", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([crmPriya]);
    mockFindExistingCustomerProfileId.mockResolvedValueOnce("cp-override");

    const result = await hydrateCrmContact({
      tenantId: "tenant-A",
      customerName: "Priya",
      customerEmail: "override@example.com",
      customerPhone: "+14045559999",
      customerAddress: "99 Custom Ave",
      documentLabel: "quote",
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("unreachable");
    expect(result.customerId).toBe("crm-priya"); // still links the matched record
    expect(result.customerEmail).toBe("override@example.com");
    expect(result.customerPhone).toBe("+14045559999");
    expect(result.customerAddress).toBe("99 Custom Ave");
  });

  it("returns ambiguous with a disambiguation message on multiple CRM matches", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([
      { ...crmPriya, crmCustomerId: "c1", lastName: "Shah" },
      { ...crmPriya, crmCustomerId: "c2", lastName: "Sharma" },
    ]);

    const result = await hydrateCrmContact({
      tenantId: "tenant-A",
      customerName: "Priya",
      documentLabel: "invoice",
    });

    expect(result.status).toBe("ambiguous");
    if (result.status !== "ambiguous") throw new Error("unreachable");
    expect(result.message).toContain("Priya Shah");
    expect(result.message).toContain("Priya Sharma");
    expect(mockFindExistingCustomerProfileId).not.toHaveBeenCalled();
  });

  it("returns ok with no linkage when there is no CRM match at all", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([]);

    const result = await hydrateCrmContact({
      tenantId: "tenant-A",
      customerName: "Brand New Customer",
      documentLabel: "invoice",
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("unreachable");
    expect(result.customerId).toBeNull();
    expect(result.crmMatched).toBe(false);
    expect(result.hasReachableChannel).toBe(false);
  });

  it("uses a unique operational lookup when CRM has no row", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      {
        customerProfileId: "cp-karen",
        crmCustomerId: null,
        userId: "u-karen",
        firstName: "Karen",
        lastName: "Williams",
        phone: "+14045550199",
        email: "karen@example.com",
        addressLine1: "142 Maple Ave",
        city: "Atlanta",
        state: "GA",
        zip: "30301",
        bookingsWithThisProvider: 3,
        lastBookingAt: null,
        lastInvoiceStatus: "paid",
        clientNote: null,
        source: "booking",
      },
    ]);
    mockFindExistingCustomerProfileId.mockResolvedValueOnce("cp-karen");

    const result = await hydrateCrmContact({
      tenantId: "tenant-A",
      customerName: "Karen Williams",
      documentLabel: "invoice",
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("unreachable");
    expect(result.crmMatched).toBe(false);
    expect(result.customerPhone).toBe("+14045550199");
    expect(result.customerEmail).toBe("karen@example.com");
    expect(result.hasReachableChannel).toBe(true);
    expect(result.customerProfileId).toBe("cp-karen");
  });

  it("never mints a shadow customer_profile — only resolves an existing one", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([crmPriya]);
    mockFindExistingCustomerProfileId.mockResolvedValueOnce(null);

    const result = await hydrateCrmContact({
      tenantId: "tenant-A",
      customerName: "Priya",
      documentLabel: "invoice",
    });

    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("unreachable");
    expect(result.customerId).toBe("crm-priya");
    expect(result.customerProfileId).toBeNull();
  });
});

describe("formatCrmAddress", () => {
  it("joins line1, city/state, and zip", () => {
    expect(formatCrmAddress(crmPriya)).toBe("12 Oak St, Atlanta, GA 30309");
  });

  it("returns null when no address fields are present", () => {
    expect(
      formatCrmAddress({ ...crmPriya, addressLine1: null, city: null, state: null, zip: null }),
    ).toBeNull();
  });
});

describe("displayCrmName", () => {
  it("joins first and last name", () => {
    expect(displayCrmName(crmPriya)).toBe("Priya Shah");
  });

  it("falls back to Unknown when both names are missing", () => {
    expect(displayCrmName({ ...crmPriya, firstName: null, lastName: null })).toBe("Unknown");
  });
});

describe("needsContactLines", () => {
  it("tells the caller the draft is ready to send when reachable", () => {
    const lines = needsContactLines({ crmMatched: true, hasReachableChannel: true });
    expect(lines.join(" ")).toMatch(/review, edit, and send/i);
  });

  it("asks for contact info on a CRM match with no channel", () => {
    const lines = needsContactLines({ crmMatched: true, hasReachableChannel: false });
    expect(lines.join(" ")).toMatch(/update_customer_contact/);
    expect(lines.join(" ")).toMatch(/ask the customer/i);
  });

  it("asks for contact info when there was no CRM match either", () => {
    const lines = needsContactLines({ crmMatched: false, hasReachableChannel: false });
    expect(lines.join(" ")).toMatch(/no email or phone on this draft/i);
    expect(lines.join(" ")).toMatch(/relay_to_customer/);
    expect(lines.join(" ")).toMatch(/which email should get the receipt/i);
  });
});

describe("missingContactSendHint", () => {
  it("tells the agent to text the known customer for an email", () => {
    const hinted = missingContactSendHint(
      "FAILED: Cannot send invoice — no customer email or phone on file.",
    );
    expect(hinted).toMatch(/relay_to_customer/);
    expect(hinted).toMatch(/which email should get the receipt/i);
  });

  it("leaves unrelated send errors alone", () => {
    const reason = "FAILED: could not send the invoice (timeout)";
    expect(missingContactSendHint(reason)).toBe(reason);
  });
});
