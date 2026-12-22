import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetOrCreateMapLink = vi.hoisted(() => vi.fn());
const mockLoadPrefs = vi.hoisted(() => vi.fn());

vi.mock("@/lib/lead-alerts/map-link", () => ({
  getOrCreateMapLink: mockGetOrCreateMapLink,
}));
vi.mock("@/lib/lead-alerts/load-lead-alert-prefs", () => ({
  loadLeadAlertPrefs: mockLoadPrefs,
}));

import {
  buildStorefrontLeadAlert,
  composeLeadAlertText,
  leadAlertMapQuery,
  type LeadAlertFields,
} from "@/lib/lead-alerts/build-storefront-lead-alert";
import { DEFAULT_LEAD_ALERT_PREFS } from "@/lib/lead-alerts/lead-alert-prefs";

const MAP = "https://go.example.com/m/abcdEFGH23";
const opts = { tenantId: "t1", language: "en" as const };

const structured: LeadAlertFields = {
  customerName: "Sarah Mitchell",
  customerPhoneE164: "+14045550142",
  customerEmail: null,
  details: {
    service: "house wash, 2 stories",
    estimate: { lowCents: 45000, highCents: 58500 },
    address: { line1: "742 Ponce de Leon Ave NE", city: "Atlanta", state: "GA", zip: "30306" },
    source: { kind: "ad", label: "Instagram ad", campaign: "spring-house-wash" },
  },
  parsedBody: { service: "General inquiry", note: "Instant quote: $450 to $585. House wash" },
  instantQuote: { estimate: "$450 to $585", services: ["house siding"] },
  customerReplyQueued: true,
  consentSms: true,
  photoCount: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetOrCreateMapLink.mockResolvedValue(MAP);
  mockLoadPrefs.mockResolvedValue({ ...DEFAULT_LEAD_ALERT_PREFS });
});

describe("buildStorefrontLeadAlert", () => {
  it("renders the full card from structured fields with a short map link", async () => {
    expect(await buildStorefrontLeadAlert(structured, opts)).toBe(
      "New lead: house wash, 2 stories. Sarah M. (404) 555-0142. 742 Ponce de Leon Ave NE, Atlanta. " +
        "From Instagram ad (spring-house-wash). I'm texting Sarah a $450 to $585 estimate and your next open times.\n" +
        `Map: ${MAP}`,
    );
    expect(mockLoadPrefs).toHaveBeenCalledWith("t1");
    expect(mockGetOrCreateMapLink).toHaveBeenCalledWith(
      "t1",
      "742 Ponce de Leon Ave NE, Atlanta, GA 30306",
    );
  });

  it("does not mint a map link the owner will not see", async () => {
    mockLoadPrefs.mockResolvedValue({ ...DEFAULT_LEAD_ALERT_PREFS, mapLink: false });
    await buildStorefrontLeadAlert(structured, opts);
    mockLoadPrefs.mockResolvedValue({ ...DEFAULT_LEAD_ALERT_PREFS, format: "one_line" });
    const oneLine = await buildStorefrontLeadAlert(structured, opts);
    expect(mockGetOrCreateMapLink).not.toHaveBeenCalled();
    expect(oneLine).toBe("New lead: house wash, 2 stories · Sarah M. · (404) 555-0142 · Atlanta");
  });

  it("sends the alert without a map line when the link cannot be made", async () => {
    mockGetOrCreateMapLink.mockResolvedValue(null);
    expect(await buildStorefrontLeadAlert(structured, opts)).not.toContain("Map:");
  });

  it("passes a footer through", async () => {
    const text = await buildStorefrontLeadAlert(structured, { ...opts, footer: "Footer line." });
    expect(text.endsWith("\nFooter line.")).toBe(true);
  });
});

describe("composeLeadAlertText", () => {
  const compose = (fields: Partial<LeadAlertFields>) =>
    composeLeadAlertText({ ...structured, ...fields }, { language: "en", mapUrl: MAP });

  it("defaults to the full card when no prefs are passed", () => {
    expect(compose({})).toContain(`\nMap: ${MAP}`);
  });

  it("formats the estimate from cents when the instant quote string is missing", () => {
    expect(compose({ instantQuote: null, customerReplyQueued: false })).toContain(
      "Estimate shown: $450 to $585 (not texted).",
    );
  });

  it("tells the owner to call a lead ad lead Vinny held back, and never when a text went out", () => {
    const held = compose({
      instantQuote: null,
      details: { ...structured.details!, estimate: undefined },
      customerReplyQueued: false,
      consentSms: false,
      textingHeld: "not_ticked",
    });
    expect(held).toContain("didn't tick the texting box, so I didn't text them.");
    const sent = compose({
      instantQuote: null,
      details: { ...structured.details!, estimate: undefined },
      customerReplyQueued: true,
      textingHeld: "not_ticked",
    });
    expect(sent).not.toContain("texting box");
  });

  it("says why the estimate was not texted when the customer did not consent", () => {
    expect(compose({ customerReplyQueued: false, consentSms: false })).toContain(
      "Estimate shown: $450 to $585 (not texted, no consent to texts).",
    );
  });

  it("falls back to today's body parsing for an old quiz payload", () => {
    expect(
      compose({
        details: null,
        instantQuote: { estimate: "$450 to $585", services: ["house siding", "driveway"] },
      }),
    ).toBe(
      "New lead: house siding, driveway. Sarah M. (404) 555-0142. " +
        "I'm texting Sarah a $450 to $585 estimate and your next open times.",
    );
  });

  it("falls back to today's body parsing for an old message-form payload", () => {
    expect(
      compose({
        details: null,
        instantQuote: null,
        customerReplyQueued: false,
        customerEmail: "dana@example.com",
        customerName: "Dana",
        parsedBody: { service: "General inquiry", note: "Do you have time this week?" },
        photoCount: 1,
      }),
    ).toBe(
      "New lead. Dana (404) 555-0142, dana@example.com. 1 photo attached.\n" +
        'Note: "Do you have time this week?"',
    );
  });

  it("keeps a real service name from the old two-line body", () => {
    const text = compose({
      details: null,
      instantQuote: null,
      customerReplyQueued: false,
      parsedBody: { service: "Retaining Wall Construction", note: "Drainage on the left side" },
    });
    expect(text).toMatch(/^New lead: Retaining Wall Construction\./);
    expect(text).toContain('Note: "Drainage on the left side"');
  });

  it("uses the customer's own message, not the quiz summary, as the note", () => {
    const text = compose({ details: { ...structured.details, message: "Back gate is unlocked" } });
    expect(text).toContain('Note: "Back gate is unlocked"');
    expect(text).not.toContain("Instant quote:");
  });
});

describe("leadAlertMapQuery", () => {
  it("only asks for a map when the full card shows one", () => {
    expect(leadAlertMapQuery(structured.details, DEFAULT_LEAD_ALERT_PREFS)).toBe(
      "742 Ponce de Leon Ave NE, Atlanta, GA 30306",
    );
    expect(
      leadAlertMapQuery(structured.details, { ...DEFAULT_LEAD_ALERT_PREFS, format: "one_line" }),
    ).toBeNull();
    expect(leadAlertMapQuery(null, DEFAULT_LEAD_ALERT_PREFS)).toBeNull();
  });
});
