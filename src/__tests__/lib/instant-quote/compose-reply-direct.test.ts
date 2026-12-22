import { describe, expect, it } from "vitest";

import {
  composeDirectInstantQuoteReply,
  composeMoveToGroupLine,
} from "@/lib/instant-quote/compose-reply";

const BASE = {
  customerName: "Sarah Jones",
  ownerFirstName: "Reed",
  businessName: "Clearwater Pro Wash",
  estimate: "$450 to $585",
};

describe("composeDirectInstantQuoteReply", () => {
  it("reads as the business, signed by the owner, price first, two times", () => {
    expect(
      composeDirectInstantQuoteReply({
        ...BASE,
        services: ["house wash"],
        openTimeLabels: ["Thu 9am", "Fri 2pm"],
      }),
    ).toBe(
      "Hi Sarah, it's Clearwater Pro Wash (Reed's assistant). Your house wash runs $450 to $585. Reed has Thu 9am or Fri 2pm open. Want one?",
    );
  });

  it("handles several services, one time, and no times", () => {
    expect(
      composeDirectInstantQuoteReply({
        ...BASE,
        services: ["house siding", "driveway"],
        openTimeLabels: ["Thu 9am"],
      }),
    ).toBe(
      "Hi Sarah, it's Clearwater Pro Wash (Reed's assistant). Your house siding and driveway run $450 to $585. Reed has Thu 9am open. Does that work?",
    );
    expect(
      composeDirectInstantQuoteReply({ ...BASE, openTimeLabels: [] }),
    ).toBe(
      "Hi Sarah, it's Clearwater Pro Wash (Reed's assistant). Your estimate is $450 to $585. What day works for you?",
    );
  });

  it("keeps the held-time wording in the owner's voice and offers no times", () => {
    const body = composeDirectInstantQuoteReply({
      ...BASE,
      services: ["house wash"],
      openTimeLabels: ["Thu 9am", "Fri 2pm"],
      heldTimeLabel: "Tuesday at 9 AM",
    });
    expect(body).toBe(
      "Hi Sarah, it's Clearwater Pro Wash (Reed's assistant). Your house wash runs $450 to $585. " +
        "You picked Tuesday at 9 AM online, so that time is set aside for you. " +
        "I'll text you once it's confirmed. The exact price gets set when we see the job.",
    );
    expect(body).not.toContain("Thu 9am");
  });

  it("falls back gracefully without an owner name or business", () => {
    expect(
      composeDirectInstantQuoteReply({
        ...BASE,
        ownerFirstName: null,
        openTimeLabels: [],
      }),
    ).toMatch(/^Hi Sarah, it's Clearwater Pro Wash\. /);
    expect(
      composeDirectInstantQuoteReply({
        ...BASE,
        businessName: null,
        openTimeLabels: [],
      }),
    ).toMatch(/^Hi Sarah, it's Reed's assistant\. /);
  });

  it("never says Village and has no em dashes", () => {
    const body = composeDirectInstantQuoteReply({
      ...BASE,
      openTimeLabels: ["Thu 9am", "Fri 2pm"],
    });
    expect(body).not.toMatch(/village/i);
    expect(body).not.toContain("—");
  });
});

describe("composeMoveToGroupLine", () => {
  const who = {
    ownerFirstName: "Reed",
    businessName: "Clearwater Pro Wash",
  };

  it("one short line per trigger", () => {
    expect(
      composeMoveToGroupLine({
        ...who,
        trigger: "time_picked",
        timeLabel: "Thu 9am",
      }),
    ).toBe(
      "Adding Reed from Clearwater Pro Wash so you two can lock in Thu 9am.",
    );
    expect(composeMoveToGroupLine({ ...who, trigger: "time_picked" })).toBe(
      "Adding Reed from Clearwater Pro Wash so you two can lock it in.",
    );
    expect(
      composeMoveToGroupLine({ ...who, trigger: "customer_asked_for_person" }),
    ).toBe(
      "Adding Reed from Clearwater Pro Wash so you two can talk directly.",
    );
    expect(composeMoveToGroupLine({ ...who, trigger: "owner_asked" })).toBe(
      "Adding Reed from Clearwater Pro Wash so you two can talk directly.",
    );
  });
});

describe("composeDirectInstantQuoteReply without an estimate", () => {
  it("names the owner as the one texting the price", () => {
    expect(
      composeDirectInstantQuoteReply({
        customerName: "Sarah",
        ownerFirstName: "Sterling",
        businessName: "Affordable 925 Service",
        openTimeLabels: ["Thu 9am"],
        services: ["lawn mowing", "mulch"],
      }),
    ).toBe(
      "Hi Sarah, it's Affordable 925 Service (Sterling's assistant). " +
        "Thanks for asking about lawn mowing and mulch. What day of the week works best for you?",
    );
  });

  it("a contact form message makes no price or scheduling promise", () => {
    expect(
      composeDirectInstantQuoteReply({
        customerName: "Sarah",
        ownerFirstName: null,
        businessName: "Affordable 925 Service",
        openTimeLabels: [],
      }),
    ).toBe(
      "Hi Sarah, it's Affordable 925 Service. Got your message. We'll text you back soon.",
    );
    expect(
      composeDirectInstantQuoteReply({
        customerName: "Sarah",
        ownerFirstName: "Sterling",
        businessName: "Affordable 925 Service",
        openTimeLabels: [],
      }),
    ).toBe(
      "Hi Sarah, it's Affordable 925 Service (Sterling's assistant). Got your message. Sterling will text you back soon.",
    );
  });
});

describe("composeDirectInstantQuoteReply with walkthrough pricing", () => {
  const base = {
    customerName: "Dana Smith",
    ownerFirstName: "Dirk",
    businessName: "EnviroPro Landscaping",
    openTimeLabels: [] as string[],
  };

  it("says the owner will set up a walkthrough", () => {
    expect(
      composeDirectInstantQuoteReply({
        ...base,
        services: ["landscape design"],
        walkthrough: true,
      }),
    ).toBe(
      "Hi Dana, it's EnviroPro Landscaping (Dirk's assistant). Got your request for landscape design. " +
        "Dirk will set up a quick walkthrough to see the job and give you a price. What day works for you?",
    );
  });

  it("confirms a picked time as the walkthrough", () => {
    expect(
      composeDirectInstantQuoteReply({
        ...base,
        services: ["landscape design"],
        walkthrough: true,
        heldTimeLabel: "Tuesday at 9 AM",
      }),
    ).toBe(
      "Hi Dana, it's EnviroPro Landscaping (Dirk's assistant). Got your request for landscape design. " +
        "You picked Tuesday at 9 AM online for a walkthrough, so that time is set aside for you. " +
        "Dirk will see the job then and give you a price. I'll text you once the time is confirmed.",
    );
  });

  it("names the unpriced services after the price", () => {
    expect(
      composeDirectInstantQuoteReply({
        ...base,
        estimate: "$45",
        services: ["mowing"],
        unpricedServices: ["landscape design"],
        walkthrough: true,
      }),
    ).toBe(
      "Hi Dana, it's EnviroPro Landscaping (Dirk's assistant). Your mowing runs $45. " +
        "Dirk will price landscape design after a walkthrough. What day works for you?",
    );
  });
});

// The board's first reply to a new lead (Leads 2).
describe("composeDirectInstantQuoteReply, first reply on the leads board", () => {
  it("matches the drawn text, with the street", () => {
    expect(
      composeDirectInstantQuoteReply({
        customerName: "Priya Shah",
        ownerFirstName: "Jordan",
        businessName: "Ridgeline Lawn & Wash",
        openTimeLabels: [],
        services: ["mowing every 2 weeks"],
        addressLine1: "31 Brook Ln",
      }),
    ).toBe(
      "Hi Priya, it's Ridgeline Lawn & Wash (Jordan's assistant). Thanks for asking about mowing every 2 weeks at 31 Brook Ln. What day of the week works best for you?",
    );
  });
});

describe("composeDirectInstantQuoteReply, service names mid-sentence", () => {
  it("reads 'house wash', not 'House Wash'", () => {
    expect(
      composeDirectInstantQuoteReply({
        customerName: "Tom",
        ownerFirstName: "Jordan",
        businessName: "Ridgeline Lawn & Wash",
        openTimeLabels: [],
        services: ["House Wash", "HVAC Tune-up"],
      }),
    ).toBe(
      "Hi Tom, it's Ridgeline Lawn & Wash (Jordan's assistant). Thanks for asking about house wash and HVAC tune-up. What day of the week works best for you?",
    );
  });
});

