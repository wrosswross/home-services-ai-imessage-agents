import { describe, it, expect } from "vitest";

import { buildProviderSystemPrompt, tierLabel } from "@/agents/provider/system-prompt";

const BASE_CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "provider" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

const SNAPSHOT = {
  providerProfileId: "tenant-1",
  businessName: "Patel Plumbing",
  ownerFirstName: "Drew",
  ownerLastName: "Patel",
  ownerPhone: "+14045550100",
  zip: "30301",
  city: "Atlanta",
  state: "GA",
  serviceAreaZips: ["30301", "30309"],
  tier: "STARTING",
  ratingAvg: 4.8,
  ratingCount: 42,
  jobsCompleted: 87,
  isAvailable: true,
  acceptsOnlinePayment: true,
};

// Joins the two returned blocks so existing "does this text exist anywhere"
// assertions still read naturally without caring which block it landed in.
function fullText(blocks: ReturnType<typeof buildProviderSystemPrompt>): string {
  return blocks.map((b) => b.text).join("");
}

describe("buildProviderSystemPrompt", () => {
  it("returns exactly two blocks: static (cached) and dynamic (uncached)", () => {
    const blocks = buildProviderSystemPrompt(BASE_CTX, null, null, null);
    expect(blocks).toHaveLength(2);
  });

  it("block 0 is the static prompt with an ephemeral cache_control", () => {
    const blocks = buildProviderSystemPrompt(BASE_CTX, null, null, null);
    expect(blocks[0]!.type).toBe("text");
    expect(blocks[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(blocks[0]!.text).toContain("ops assistant");
    // Block 0 must not contain any per-turn dynamic content.
    expect(blocks[0]!.text).not.toContain("## Provider on file");
  });

  it("block 1 has NO cache_control and carries the dynamic tail", () => {
    const blocks = buildProviderSystemPrompt(
      BASE_CTX,
      { firstName: "Drew", lastName: "Patel" },
      SNAPSHOT,
      null,
      "sms",
      { now: new Date("2026-05-31T16:00:00.000Z"), timezone: "America/New_York" },
    );
    expect(blocks[1]!.cache_control).toBeUndefined();
    expect(blocks[1]!.text).toContain("Patel Plumbing");
    expect(blocks[1]!.text).toContain("Plan: Free");
    expect(blocks[1]!.text).toContain("## Clock (authoritative for scheduling)");
  });

  it("contains all hard-constraint phrases verbatim", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain(
      "Do NOT invent customer names, phone numbers, addresses, prices, quote tokens, or invoice numbers.",
    );
    expect(prompt).toContain(
      "Do NOT discuss data belonging to any other provider.",
    );
    expect(prompt).toContain(
      "Do NOT send arbitrary messages to customers.",
    );
    expect(prompt).toContain(
      "Do NOT estimate market rates or industry pricing.",
    );
    expect(prompt).toContain(
      "Do NOT diagnose job site issues or recommend fixes.",
    );
    expect(prompt).toContain("Do NOT claim to be a human.");
  });

  it("writes quotes and invoices in English whatever language the provider speaks", () => {
    const english = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(english).toContain("## Document language: English by default");
    expect(english).toContain("ALWAYS written in English by default");
    expect(english).toContain("Do not ask which language to use.");

    const spanish = fullText(
      buildProviderSystemPrompt(BASE_CTX, null, null, null, "sms", undefined, {
        preferredLanguage: "es",
      }),
    );
    expect(spanish).toContain("MUST be in Spanish");
    expect(spanish).toContain("Quotes and invoices stay in English");
    expect(spanish).toContain("only when the provider explicitly asks");
  });

  it("shows how a good exchange sounds, from the conversations Avery reviewed", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain("## How a good exchange sounds");
    // Act first, then one question.
    expect(prompt).toContain("Moved Chris to 2pm. Want me to let him know, or is he already good with that time?");
    // Spanish owner, English invoice, paid-or-send and the number in one message.
    expect(prompt).toContain("¿Ya te pagó, o se la mando? Si se la mando, pásame su celular.");
    // A person's help is offered as interest, with Avery named.
    expect(prompt).toContain("I can contact Avery to see if he can make you door hangers or flyers");
    expect(prompt).toContain("I can set up a time for you with Avery to walk you through it.");
    expect(prompt).toContain("Would that be of interest?");
    // The wording Avery rejected is gone from the prompt.
    expect(prompt).not.toContain("we can design and order 1,000 door hangers for $30");
    expect(prompt).not.toContain("ask what they want it to say");
  });

  it("tells Vinny how to speak to a customer: I to introduce itself, we for the business", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain("I am Jimmy's new assistant");
    expect(prompt).toContain("we have rescheduled your lawn mowing");
    expect(prompt).toContain("ask them to pay the provider directly");
  });

  it("a send request sends, with a one-minute hold", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain("Quotes and invoices: a send request sends");
    expect(prompt).toContain("Mention cancel only when the tool result tells you to");
    expect(prompt).toContain("send_payment_reminder");
    expect(prompt).toContain("NEVER send a text-only quote or invoice summary");
    expect(prompt).toContain("call send_quote or send_invoice");
    expect(prompt).toContain("do NOT include the Link URL");
    expect(prompt).toContain("👍");
    expect(prompt).toContain("customerPhone / customerEmail");
    expect(prompt).toContain("Never invent a last name");
    expect(prompt).toContain("which email should get the receipt");
    expect(prompt).toContain("Do not ask \"what's the name\" first");
    expect(prompt).toContain("If ## Implied customer appears below");
  });

  it("injects the implied customer block into the dynamic prompt", () => {
    const prompt = fullText(
      buildProviderSystemPrompt(BASE_CTX, null, null, null, "sms", undefined, {
        impliedCustomerBlock:
          "## Implied customer\nKaren Williams (last customer who spoke in the group thread).",
      }),
    );
    expect(prompt).toContain("## Implied customer");
    expect(prompt).toContain("Karen Williams");
  });

  it("keys honesty off OK: and FAILED: prefixes", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain('starts with "OK:"');
    expect(prompt).toContain('starts with "FAILED:"');
  });

  it("no longer contains the old placeholder about writing tools", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).not.toContain("those tools arrive next phase");
  });

  it("contains 'ops assistant' in the identity line", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain("ops assistant");
  });

  it("renders business name when snapshot is provided", () => {
    const prompt = fullText(
      buildProviderSystemPrompt(BASE_CTX, { firstName: "Drew", lastName: "Patel" }, SNAPSHOT, null),
    );
    expect(prompt).toContain("Patel Plumbing");
    expect(prompt).toContain("Drew Patel");
    expect(prompt).toContain("Atlanta");
  });

  it("renders the no-profile sentence when snapshot is null", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain(
      "No public.provider_profiles row is linked to this account yet",
    );
  });

  it("does not render the snapshot block when snapshot is null", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).not.toContain("Business:");
    expect(prompt).not.toContain("Tier:");
  });

  it("includes collected facts when present", () => {
    const prompt = fullText(
      buildProviderSystemPrompt(
        BASE_CTX,
        null,
        SNAPSHOT,
        { collectedFacts: { preferred_sign_off: "— Drew" }, activeNeed: null },
      ),
    );
    expect(prompt).toContain("preferred sign off");
    expect(prompt).toContain("— Drew");
  });

  it("rating renders with review count", () => {
    const prompt = fullText(
      buildProviderSystemPrompt(
        BASE_CTX,
        { firstName: "Drew", lastName: null },
        SNAPSHOT,
        null,
      ),
    );
    expect(prompt).toMatch(/4\.8.*42 review/);
  });

  it("contains the Memory section", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain("## Memory");
    expect(prompt).toContain("acknowledge it naturally");
  });

  it("includes scheduling clock when provided", () => {
    const prompt = fullText(
      buildProviderSystemPrompt(
        BASE_CTX,
        null,
        SNAPSHOT,
        null,
        "sms",
        { now: new Date("2026-05-31T16:00:00.000Z"), timezone: "America/New_York" },
      ),
    );
    expect(prompt).toContain("## Clock (authoritative for scheduling)");
    expect(prompt).toContain("America/New_York");
  });

  it("contains calendar invite tool guidance", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain("reschedule_calendar_invite");
    expect(prompt).toContain("cancel_calendar_invite");
    expect(prompt).toContain("lock_standing_plan");
    expect(prompt).toContain("move_booked_job");
    expect(prompt).toMatch(/customerName/i);
    expect(prompt).toMatch(/booked job is mark_job_status/i);
  });

  it("contains relay_to_customer mention", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain("relay_to_customer");
    expect(prompt).toContain("Relaying messages to customers");
  });

  it("guides the provider through one to-do item at a time", () => {
    const prompt = fullText(buildProviderSystemPrompt(BASE_CTX, null, null, null));
    expect(prompt).toContain("Today's to-do list (guided session");
    expect(prompt).toContain("Call get_todo_list");
    expect(prompt).toContain(
      'only when the dynamic channel block says "## Channel: In-app chat"',
    );
    expect(prompt).toContain("do not call focus_todo_item");
    expect(prompt).toContain("Work ONE item at a time");
    expect(prompt).toContain("call focus_todo_item");
    expect(prompt).toContain("call update_todo_item");
    expect(prompt).toContain("Do not offer a third choice");
  });
});

describe("booking page by text: what Vinny can and cannot do", () => {
  const prompt = buildProviderSystemPrompt(BASE_CTX, null, null, null)[0]!.text;
  const section = prompt.slice(
    prompt.indexOf("## Booking page setup and changes"),
    prompt.indexOf("## Calendar invites"),
  );

  it("no longer claims the whole booking page can be done by text", () => {
    expect(prompt).not.toContain("whole booking page by text");
    expect(section).toContain(
      "services and prices, where they work, headline and description, hours, logo, before and after job photos, and their review link",
    );
  });

  it("routes a Google or Yelp review link to update_email_settings and asks for a one-sentence confirm", () => {
    const line = section.split("\n").find((l) => l.startsWith("- Review link"));
    expect(line).toBeDefined();
    expect(line).toContain("here's my Google review link");
    expect(line).toContain("Yelp");
    expect(line).toContain("update_email_settings with reviewUrl");
    expect(line).toContain("confirm in one sentence");
    expect(line).toContain("Never file a review link as a client note");
  });

  it("routes before and after photos to add_job_photos, and has Vinny ask which is which", () => {
    const line = section.split("\n").find((l) => l.startsWith("- Job photos"));
    expect(line).toBeDefined();
    expect(line).toContain("add_job_photos");
    expect(line).toContain("You cannot see the photos");
    expect(line).toContain("which photo it has as the before and which as the after");
    expect(section).toContain("set_logo, add_job_photos and remove_job_photos follow the same two steps");
  });

  it("never lets Vinny say a photo is on the page without an OK result", () => {
    expect(section).toContain(
      "never say a photo is on their booking page, saved as their logo, or in their portfolio unless the set_logo or add_job_photos result starts with OK",
    );
    expect(section).toContain("Saving a photo as a client note does not put it on the page");
  });

  it("sends banner, service photos, add-ons and the instant quote form to the right place in the app", () => {
    expect(section).toContain("done in the app");
    expect(section).toContain(
      "- Banner or cover photo: Booking page > Profile picture, header & intro.",
    );
    // The logo (profile picture) and headline are done by text, so they are not sent to the app.
    expect(section).not.toContain("profile picture, intro");
    expect(section).toContain("- A photo on a service, and add-ons: Booking page > Services & pricing.");
    expect(section).toContain("- Instant quote form: Booking page > Distribution > Embed.");
    expect(section).toContain("Booking page > Portfolio");
  });

  it("keeps the house style: no em or en dashes in the section", () => {
    expect(section).not.toMatch(/[\u2014\u2013]/);
  });
});

describe("tierLabel", () => {
  it("uses the names owners see on the billing page (Free / Lite / Pro)", () => {
    expect(tierLabel("FREE")).toBe("Free");
    expect(tierLabel("GROWTH")).toBe("Lite");
    expect(tierLabel("SCALE")).toBe("Pro");
  });

  it("maps legacy ProviderTier enum values to the same step", () => {
    expect(tierLabel("STARTING")).toBe("Free");
    expect(tierLabel("RUNNING")).toBe("Lite");
    expect(tierLabel("SCALING")).toBe("Pro");
    expect(tierLabel("ADVERTISING")).toBe("Pro");
  });

  it("labels beta accounts whatever their stored tier", () => {
    expect(tierLabel("FREE", "beta")).toBe("Beta (every Pro feature at no charge)");
    expect(tierLabel("FREE", "stripe")).toBe("Free");
    expect(tierLabel("FREE", null)).toBe("Free");
  });

  it("falls back to a title-cased best effort for unknown values", () => {
    expect(tierLabel("some_new_tier")).toBe("Some New Tier");
  });
});
