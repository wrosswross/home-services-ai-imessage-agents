import { describe, expect, it } from "vitest";

import {
  composeInstantQuoteHoldChangeReply,
  composeInstantQuoteHoldFollowUp,
  composeInstantQuoteReply,
  joinServiceList,
} from "@/lib/instant-quote/compose-reply";

describe("composeInstantQuoteReply", () => {
  it("texts as the business with the estimate and two open times", () => {
    expect(
      composeInstantQuoteReply({
        customerName: "Dana Smith",
        businessName: "Peachtree Pressure Washing",
        estimate: "$450 to $585",
        openTimeLabels: ["Thursday at 9 AM", "Saturday at 10 AM"],
      }),
    ).toBe(
      "Hi Dana, it's Peachtree Pressure Washing. Your instant quote estimate is $450 to $585. " +
        "We'll confirm the exact price when we see the job. " +
        "I have Thursday at 9 AM or Saturday at 10 AM open. Would either of those work for your schedule?",
    );
  });

  it("offers a single time when only one is open", () => {
    const body = composeInstantQuoteReply({
      customerName: "Dana",
      businessName: "Oakhurst Lawn & Landscape",
      estimate: "$60",
      openTimeLabels: ["tomorrow at 8 AM"],
    });
    expect(body).toContain(
      "I have tomorrow at 8 AM open. Does that work for your schedule?",
    );
  });

  it("asks for a day when the calendar has nothing open", () => {
    const body = composeInstantQuoteReply({
      customerName: "",
      businessName: null,
      estimate: "$150 to $200",
      openTimeLabels: [],
    });
    expect(body).toBe(
      "Hi there. Your instant quote estimate is $150 to $200. " +
        "We'll confirm the exact price when we see the job. What day works best for your schedule?",
    );
  });

  it("never uses an em dash", () => {
    const body = composeInstantQuoteReply({
      customerName: "Dana",
      businessName: "Ponce Mobile Detailing",
      estimate: "$120 to $160",
      openTimeLabels: ["Friday at 1:30 PM", "Saturday at 9 AM"],
    });
    expect(body).not.toContain("—");
  });

  it("lists the services the customer picked", () => {
    expect(
      composeInstantQuoteReply({
        customerName: "Dana",
        businessName: "Peachtree Pressure Washing",
        estimate: "$450 to $585",
        openTimeLabels: ["Monday at 9 AM", "Tuesday at 9 AM"],
        services: ["house siding", "driveway", "deck"],
      }),
    ).toBe(
      "Hi Dana, it's Peachtree Pressure Washing. We got your quote request for house siding, driveway, and deck. " +
        "Your estimate is $450 to $585. We'll confirm the exact price when we see the job. " +
        "I have Monday at 9 AM or Tuesday at 9 AM open. Would either of those work for your schedule?",
    );
  });

  it("confirms the time the customer booked online and never asks them to pick one", () => {
    const body = composeInstantQuoteReply({
      customerName: "Dana Smith",
      businessName: "Peachtree Pressure Washing",
      estimate: "$450 to $585",
      openTimeLabels: [],
      services: ["house siding", "driveway", "deck"],
      heldTimeLabel: "Tuesday at 9 AM",
    });
    expect(body).toBe(
      "Hi Dana, it's Peachtree Pressure Washing. We got your quote request for house siding, driveway, and deck. " +
        "Your estimate is $450 to $585. You picked Tuesday at 9 AM online, so that time is set aside for you. " +
        "We'll text you once it's confirmed, and we'll confirm the exact price when we see the job.",
    );
    expect(body).not.toContain("—");
  });

  it("offers no times next to a held time, even if the caller passes some", () => {
    const body = composeInstantQuoteReply({
      customerName: "Dana",
      businessName: "Peachtree",
      estimate: "$450 to $585",
      openTimeLabels: ["Monday at 9 AM", "Wednesday at 9 AM"],
      heldTimeLabel: "Tuesday at 9 AM",
    });
    expect(body).not.toContain("Monday");
    expect(body).not.toContain("Wednesday");
    expect(body).not.toMatch(/\?/);
  });

  it("confirms a hold without services from an older village deploy", () => {
    expect(
      composeInstantQuoteReply({
        customerName: null,
        businessName: null,
        estimate: "$60",
        openTimeLabels: [],
        heldTimeLabel: "Friday at 1:30 PM",
      }),
    ).toBe(
      "Hi there. We got your quote request. Your estimate is $60. You picked Friday at 1:30 PM online, " +
        "so that time is set aside for you. We'll text you once it's confirmed, and we'll confirm the exact " +
        "price when we see the job.",
    );
  });
});

describe("joinServiceList", () => {
  it("joins with commas and a final and", () => {
    expect(joinServiceList([])).toBe("");
    expect(joinServiceList(["roof"])).toBe("roof");
    expect(joinServiceList(["patio", "roof"])).toBe("patio and roof");
    expect(joinServiceList(["a", " ", "b", "c"])).toBe("a, b, and c");
  });
});

describe("composeInstantQuoteHoldFollowUp", () => {
  it("confirms the online pick and closes the text path", () => {
    expect(
      composeInstantQuoteHoldFollowUp({
        customerName: "Dana Smith",
        heldTimeLabel: "Tuesday at 9 AM",
      }),
    ).toBe(
      "Thanks, Dana. You picked Tuesday at 9 AM online, so that time is set aside for you and " +
        "there's no need to pick one here. We'll text you once it's confirmed.",
    );
  });
});

describe("composeInstantQuoteHoldChangeReply", () => {
  it("keeps the held time and says the other one is only being checked", () => {
    const body = composeInstantQuoteHoldChangeReply({
      customerName: "Dana Smith",
      heldTimeLabel: "Tuesday at 8 AM",
      requestedTimeLabel: "Wednesday at 1 PM",
    });
    expect(body).toBe(
      "Thanks, Dana. You already have Tuesday at 8 AM set aside with us, so we didn't book a second time. " +
        "We'll check whether Wednesday at 1 PM works instead and text you to confirm.",
    );
    expect(body).not.toContain("—");
  });
});

describe("composeInstantQuoteReply without an estimate", () => {
  it("says the request came in, a price is coming, and asks one question", () => {
    const body = composeInstantQuoteReply({
      customerName: "Dana Smith",
      businessName: "Affordable 925 Service",
      openTimeLabels: ["Thu 9am", "Fri 2pm"],
      services: ["lawn mowing"],
    });
    expect(body).toBe(
      "Hi Dana, it's Affordable 925 Service. " +
        "Thanks for asking about lawn mowing. What day of the week works best for you?",
    );
    expect(body).not.toContain("—");
    expect(body.match(/\?/g)).toHaveLength(1);
  });

  it("confirms an online pick without a price", () => {
    expect(
      composeInstantQuoteReply({
        customerName: null,
        businessName: "Affordable 925 Service",
        estimate: "  ",
        openTimeLabels: [],
        heldTimeLabel: "Tuesday at 9 AM",
      }),
    ).toBe(
      "Hi there, it's Affordable 925 Service. We got your request. You picked Tuesday at 9 AM online, " +
        "so that time is set aside for you. We'll text you a price and confirm the time soon.",
    );
  });
});

describe("composeInstantQuoteReply for a contact form message", () => {
  it("says the message came in, with no price or question", () => {
    const body = composeInstantQuoteReply({
      customerName: "Ada Lovelace",
      businessName: "Maestro Lawn",
      openTimeLabels: ["Thu 9am"],
    });
    expect(body).toBe(
      "Hi Ada, it's Maestro Lawn. We got your message and will text you back soon.",
    );
    expect(body).not.toContain("?");
  });
});

describe("composeInstantQuoteReply with walkthrough pricing", () => {
  const base = {
    customerName: "Dana Smith",
    businessName: "EnviroPro Landscaping",
    openTimeLabels: [] as string[],
  };

  it("offers a walkthrough instead of a price by text", () => {
    expect(
      composeInstantQuoteReply({
        ...base,
        services: ["landscape design"],
        walkthrough: true,
      }),
    ).toBe(
      "Hi Dana, it's EnviroPro Landscaping. We got your request for landscape design. " +
        "We'll set up a quick walkthrough to see the job and give you a price. What day works best for you?",
    );
  });

  it("confirms a picked time as the walkthrough", () => {
    expect(
      composeInstantQuoteReply({
        ...base,
        services: ["landscape design"],
        walkthrough: true,
        heldTimeLabel: "Tuesday at 9 AM",
      }),
    ).toBe(
      "Hi Dana, it's EnviroPro Landscaping. We got your request for landscape design. " +
        "You picked Tuesday at 9 AM online for a walkthrough, so that time is set aside for you. " +
        "We'll see the job then and give you a price. We'll text you once the time is confirmed.",
    );
  });

  it("names the services the estimate leaves out", () => {
    const mixed = {
      ...base,
      estimate: "$45",
      services: ["mowing"],
      unpricedServices: ["landscape design"],
      openTimeLabels: ["Thursday at 9 AM"],
    };
    expect(composeInstantQuoteReply({ ...mixed, walkthrough: true })).toBe(
      "Hi Dana, it's EnviroPro Landscaping. We got your quote request for mowing. Your estimate is $45. " +
        "We'll price landscape design after a walkthrough. " +
        "We'll confirm the exact price when we see the job. " +
        "I have Thursday at 9 AM open. Does that work for your schedule?",
    );
    expect(composeInstantQuoteReply(mixed)).toContain(
      "Your estimate is $45. We'll text you a price for landscape design. ",
    );
  });

  it("leaves every text unchanged without the new fields", () => {
    const old = { ...base, services: ["lawn mowing"] };
    expect(composeInstantQuoteReply(old)).toBe(
      "Hi Dana, it's EnviroPro Landscaping. " +
        "Thanks for asking about lawn mowing. What day of the week works best for you?",
    );
    expect(composeInstantQuoteReply({ ...old, walkthrough: false })).toBe(
      composeInstantQuoteReply(old),
    );
  });
});
