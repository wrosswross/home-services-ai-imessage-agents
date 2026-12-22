// The conversation bar for anything a customer or owner reads:
// people text Village like they'd text a person, so copy never asks them to
// type a keyword ("Reply WILL", "Reply YES"). The agents understand plain
// replies. STOP and START stay: carriers require them for opt out and back in.
//
// This scans every source file, so new copy fails here before it ships.
// An exception needs a reason in ALLOWED below, decided on purpose.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { defaultDocumentSmsCaption } from "@/lib/inbox/document-sms-body";
import { withAutopayOffLink } from "@/lib/inbox/send-document";
import {
  invoiceEmailOpening,
  receiptEmailOpening,
} from "@/lib/documents/document-email-opening";
import { buildReminderBodies } from "@/inngest/functions/payment-reminder";
import { renewalTaskCopy } from "@/lib/renewals/renewal-needs-you";
import {
  CHANGE_OR_END_LINE,
  renewalAskText,
  renewalOfferText,
  renewalReminderText,
  renewalYesReply,
  type RenewalCopyInput,
} from "@/lib/renewals/renewal-copy";
import {
  PLAN_OFFER_NO_REPLY,
  planOfferAskText,
  planOfferYesReply,
  type PlanOfferAskInput,
} from "@/lib/plan-offers/plan-offer-copy";
import {
  composePlanApprovalReceipt,
  PLAN_RECEIPT_IN_HOME_LINE,
  receiptCopyIsTruthful,
} from "@/lib/present/approval-receipt-copy";
import {
  CHANGE_OR_END_LINE as ROUTE_CHANGE_OR_END_LINE,
  dayAheadText,
  requestAllowedReply,
  requestFitReply,
  requestKeptReply,
  routeRequestTaskCopy,
} from "@/lib/route-moves/route-copy";
import { composeDirectInstantQuoteReply, composeInstantQuoteReply } from "@/lib/instant-quote/compose-reply";
import { composeLeadNudge } from "@/lib/leads/nudge-copy";

const ROOT = join(__dirname, "..", "..", "..");
const SKIP_DIRS = new Set(["__tests__", "node_modules", "generated"]);

// "Reply YES", "reply with WILL", "text JOIN", "Text us HELP". Lowercase words
// and STOP/START (carrier rules) don't count; SILENT is a model control token.
// SQL casts ("::text NOT NULL") and status words ("text NOT delivered") aren't asks.
const KEYWORD_ASK =
  /(?<![:.\w])(?:[Rr]eply|[Tt]ext|[Ss]end)\s+(?:us\s+|me\s+|with\s+|back\s+)?["'“]?(?!(?:STOP|START|SILENT|NOT|IS|AS|NULL|AND|OR)\b)([A-Z]{2,})\b/;
const DASH = /[–—]/;

// file:line-text substring -> why it's allowed. Keep this short.
const ALLOWED: Array<{ file: string; contains: string; why: string }> = [
  {
    file: "src/agents/homeowner/system-prompt.ts",
    contains: "text JOIN",
    why: "JOIN is the ad keyword that starts provider signup by text; replacing it is a product decision, not a copy fix.",
  },
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIP_DIRS.has(name) ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** String literals only, so code comments and identifiers don't trip it. */
function stringLines(text: string): Array<{ line: number; value: string }> {
  const out: Array<{ line: number; value: string }> = [];
  text.split("\n").forEach((raw, i) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
    for (const m of raw.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) {
      out.push({ line: i + 1, value: m[1] ?? m[2] ?? m[3] ?? "" });
    }
    // Template literals often span lines; a line inside one has no opening quote.
    if (!/["'`]/.test(raw)) out.push({ line: i + 1, value: raw });
  });
  return out;
}

const files = sourceFiles(join(ROOT, "src")).map((path) => ({
  rel: relative(ROOT, path),
  text: readFileSync(path, "utf8"),
}));

describe("customer-facing copy rules", () => {
  it("catches keyword asks and lets plain replies, STOP and SQL through", () => {
    for (const bad of ["Just reply WILL.", "Reply YES and I'll start a group text", "text JOIN to sign up", "Reply with \"DONE\""]) {
      expect(KEYWORD_ASK.test(bad), bad).toBe(true);
    }
    for (const ok of ["Reply STOP to opt out.", "Reply START to opt back in.", "Want me to start a group text with you and Avery?", "b.status::text NOT IN", "text NOT delivered", "Reply with a number:"]) {
      expect(KEYWORD_ASK.test(ok), ok).toBe(false);
    }
  });

  it("never asks people to reply with a keyword", () => {
    const hits: string[] = [];
    for (const { rel, text } of files) {
      for (const { line, value } of stringLines(text)) {
        if (!KEYWORD_ASK.test(value)) continue;
        if (ALLOWED.some((a) => a.file === rel && value.includes(a.contains))) continue;
        hits.push(`${rel}:${line}: ${value.trim().slice(0, 120)}`);
      }
    }
    expect(hits, `Keyword replies found. Ask in plain words instead:\n${hits.join("\n")}`).toEqual([]);
  });

  it("keeps em and en dashes out of agent prompts and first-session copy", () => {
    const hits: string[] = [];
    for (const { rel, text } of files) {
      if (!/^src\/(agents|lib\/first-session)\//.test(rel)) continue;
      for (const { line, value } of stringLines(text)) {
        // A regex or a dash-stripping helper names the characters on purpose.
        if (/\\u201[34]|\[.*[–—].*\]/.test(value)) continue;
        if (DASH.test(value)) hits.push(`${rel}:${line}: ${value.trim().slice(0, 120)}`);
      }
    }
    expect(hits, hits.join("\n")).toEqual([]);
  });

  // Every new customer text gets a case here.
  it("keeps Vinny's quote nudges to one polite question with no stop or cancel wording", () => {
    const texts = [3, 7].flatMap((day) =>
      [
        { customerName: "Tom Reyes", businessName: "Ridgeline Lawn & Wash", services: ["House Wash", "Driveway"] },
        { customerName: null, businessName: null, services: [] },
      ].map((input) => composeLeadNudge({ day: day as 3 | 7, ...input })),
    );
    for (const text of texts) {
      expect(DASH.test(text), text).toBe(false);
      expect(KEYWORD_ASK.test(text), text).toBe(false);
      expect(/\b(stop|cancel|unsubscribe|opt out)\b/i.test(text), text).toBe(false);
      expect(text.split("?").length - 1, text).toBe(1);
    }
  });

  // The first reply to a new lead with no price yet (board Leads 2).
  it("keeps the first lead reply to one question with no keyword, stop or dash", () => {
    const base = { customerName: "Priya Shah", businessName: "Ridgeline Lawn & Wash", openTimeLabels: [], services: ["mowing every 2 weeks"], addressLine1: "31 Brook Ln" };
    const texts = [composeInstantQuoteReply(base), composeDirectInstantQuoteReply({ ...base, ownerFirstName: "Jordan" })];
    for (const text of texts) {
      expect(DASH.test(text), text).toBe(false);
      expect(KEYWORD_ASK.test(text), text).toBe(false);
      expect(/\b(stop|cancel|unsubscribe|opt out)\b/i.test(text), text).toBe(false);
      expect(text.split("?").length - 1, text).toBe(1);
    }
  });
});

// Plan renewal texts are built at send time, so the
// file scan above can't see them. Render every variant and hold each to the
// bar: one question, no keyword, no "stop" or "cancel" wording, no dashes.
describe("plan renewal texts meet the conversation bar", () => {
  const base: RenewalCopyInput = {
    firstName: "Marcus",
    businessName: "Ridgeline Lawn & Wash",
    planName: "Mowing every 2 weeks",
    serviceName: "Mowing",
    firstVisitAt: new Date("2027-03-02T14:00:00Z"),
    newPriceCents: 8900,
    oldPriceCents: 8500,
    respondBy: new Date("2027-02-16T04:59:59Z"),
    timeZone: "America/New_York",
  };
  const variants: RenewalCopyInput[] = [
    base,
    { ...base, newPriceCents: 8500 },
    { ...base, newPriceCents: 8000 },
    { ...base, firstName: null, serviceName: null, planName: "Lawn program" },
  ];
  const texts = [
    ...variants.flatMap((v) => [
      renewalAskText(v),
      renewalReminderText(v),
      renewalOfferText(v),
      renewalOfferText({ ...v, change: { frequency: "weekly", interval: 2 } }),
    ]),
    renewalYesReply({ firstVisitAt: base.firstVisitAt, timeZone: base.timeZone }),
    CHANGE_OR_END_LINE,
  ];

  it.each(texts)("%s", (text) => {
    expect(KEYWORD_ASK.test(text)).toBe(false);
    expect(DASH.test(text)).toBe(false);
    expect(text).not.toMatch(/\b(stop|cancel)\b/i);
    expect((text.match(/\?/g) ?? []).length).toBeLessThanOrEqual(1);
    // New price only.
    expect(text).not.toMatch(/up from|down from/);
  });

  it("keeps the owner's Needs You lines free of dashes", () => {
    const row = { customerName: "Lena Marsh", oldPriceCents: 8500, newPriceCents: 8900 };
    for (const situation of ["change", "price"] as const) {
      const { title, preview } = renewalTaskCopy(row, situation, "Said the new price is too high");
      expect(DASH.test(title) || DASH.test(preview)).toBe(false);
    }
  });
});

// Weekly route texts are built at send time, so the file scan
// above can't see them. Render every variant and hold each to the bar: one
// question, no keyword, no "stop" or "cancel" wording, no dashes.
describe("weekly route texts meet the conversation bar", () => {
  const base = {
    firstName: "Ruth",
    businessName: "Ridgeline Lawn & Wash",
    serviceName: "Mow, edge and blow",
    fromWeekday: 3,
    toWeekday: 1,
  };
  const texts = [
    dayAheadText(base),
    dayAheadText({ ...base, firstName: null, serviceName: "House wash" }),
    dayAheadText({ ...base, serviceName: null, fromWeekday: 1, toWeekday: 4 }),
    dayAheadText({ ...base, startsTomorrow: true }),
    ...[0, 1, 2, 3, 4, 5, 6].flatMap((d) => [
      requestFitReply(d),
      requestAllowedReply(d),
      requestKeptReply({ requestedWeekday: d, keptWeekday: (d + 2) % 7 }),
    ]),
    ROUTE_CHANGE_OR_END_LINE,
  ];

  it.each(texts)("%s", (text) => {
    expect(KEYWORD_ASK.test(text)).toBe(false);
    expect(DASH.test(text)).toBe(false);
    expect(text).not.toMatch(/\b(stop|cancel)\b/i);
    expect((text.match(/\?/g) ?? []).length).toBeLessThanOrEqual(1);
  });

  it("keeps the owner's Needs You lines free of dashes", () => {
    for (const extraMinutes of [25, 0, null]) {
      const copy = routeRequestTaskCopy({ customerName: "Kim Vo", requestedWeekday: 4, currentWeekday: 2, extraMinutes });
      expect(Object.values(copy).some((line) => DASH.test(line))).toBe(false);
    }
  });
});

// The autopay receipt is the visit's one text and is built at send
// time, so the file scan can't see it either.
describe("autopay receipt texts meet the conversation bar", () => {
  const texts = (["4242", null] as const).map((chargedCardLast4) =>
    withAutopayOffLink(
      defaultDocumentSmsCaption({
        kind: "invoice",
        customerName: "Marcus Lee",
        formattedTotal: "$1,234.56",
        invoiceNumber: "VLG-0042",
        isReceipt: true,
        service: "House wash and Roof wash",
        chargedCardLast4,
        businessName: "Ridgeline Lawn & Wash",
      }),
      "https://village.example.com/autopay-off/abc.def",
    ),
  );

  it.each(texts)("%s", (text) => {
    expect(KEYWORD_ASK.test(text)).toBe(false);
    expect(DASH.test(text)).toBe(false);
    expect(text).not.toMatch(/\?/);
    expect(text).toContain("To turn off automatic payments: https://village.example.com/autopay-off/");
    // Every business texts from one shared number: the text says who charged.
    expect(text.startsWith("Ridgeline Lawn & Wash charged $1,234.56 to your card")).toBe(true);
    expect(text).not.toContain("Marcus");
    expect(text).not.toMatch(/for your business/i);
  });
});

// Vinny's plan offer after a one-time job is also
// built at send time. Same bar: one question, no keyword, no "stop" or
// "cancel" wording, no dashes.
describe("plan offer texts meet the conversation bar", () => {
  const base: PlanOfferAskInput = {
    firstName: "Sam",
    businessName: "Ridgeline Lawn & Wash",
    serviceName: "Lawn mowing",
    frequency: "every_2_weeks",
    pricePerVisitCents: 8500,
    seasonStartMonth: 3,
    seasonEndMonth: 11,
    nextSeason: true,
  };
  const texts = [
    planOfferAskText(base),
    planOfferAskText({ ...base, firstName: null, nextSeason: false, seasonStartMonth: null, seasonEndMonth: null }),
    planOfferAskText({ ...base, frequency: "monthly", pricePerVisitCents: 12050 }),
    planOfferYesReply({ streetWeekday: 2, cardAvailable: true, url: "https://village.example.com/p/k3x9" }),
    planOfferYesReply({ streetWeekday: null, cardAvailable: false, url: "https://village.example.com/p/k3x9" }),
    PLAN_OFFER_NO_REPLY,
  ];

  it.each(texts)("%s", (text) => {
    expect(KEYWORD_ASK.test(text)).toBe(false);
    expect(DASH.test(text)).toBe(false);
    expect(text).not.toMatch(/\b(stop|cancel)\b/i);
    expect((text.match(/\?/g) ?? []).length).toBeLessThanOrEqual(1);
  });

  it("asks the board's question", () => {
    expect(planOfferAskText(base)).toBe(
      "Hi Sam, it's Ridgeline Lawn & Wash. Would you like us to take care of your lawn mowing every 2 weeks next season? It's $85 a visit, March to November, and you can skip anytime.",
    );
    expect(planOfferYesReply({ streetWeekday: 2, cardAvailable: true, url: "https://village.example.com/p/k3x9" })).toBe(
      "Great. You can confirm Tuesdays and save a card here: https://village.example.com/p/k3x9",
    );
  });
});

// A plan sign-up's approval receipt reads like a
// person: no totals, no "written quote". A door sale keeps the three-day
// cancellation line, because the Present notice calls this text the
// customer's copy; that line is the one place "cancel" is allowed.
describe("plan sign-up receipts meet the conversation bar", () => {
  const base = {
    serviceName: "Lawn mowing",
    frequency: "every_2_weeks",
    pricePerVisitCents: 8500,
    firstVisitDate: "2027-03-02",
    inHome: false,
    token: "k3x9",
  };
  const texts = [
    composePlanApprovalReceipt(base),
    composePlanApprovalReceipt({ ...base, inHome: true }),
    composePlanApprovalReceipt({ ...base, serviceName: "Mow \u2014 edge \u2013 blow", pricePerVisitCents: 8550 }),
  ];

  it.each(texts)("%s", (text) => {
    expect(KEYWORD_ASK.test(text)).toBe(false);
    expect(DASH.test(text)).toBe(false);
    expect(text.replace(PLAN_RECEIPT_IN_HOME_LINE, "")).not.toMatch(/\b(stop|cancel)\b/i);
    expect(text).not.toMatch(/total|written quote/i);
    expect((text.match(/\?/g) ?? []).length).toBe(0);
    expect(receiptCopyIsTruthful(text)).toBe(true);
  });

  it("reads as the review asked", () => {
    expect(composePlanApprovalReceipt(base)).toBe(
      "You're signed up for lawn mowing every 2 weeks at $85 a visit. First visit Tue, Mar 2. Receipt: https://village.example.com/p/k3x9. To make a change or end your plan, just text us.",
    );
    // The Present screen's notice, word for word.
    expect(composePlanApprovalReceipt({ ...base, inHome: true }).endsWith(
      "just text us. You may cancel additional in-home work within three business days. This copy on your phone is your notice. Contact your provider in writing to cancel.",
    )).toBe(true);
  });
});

// Invoice and receipt texts open like their emails and are
// built at send time: no customer name, no "Thank you for your business!",
// no " - " separator, no keyword, no dashes.
describe("invoice and receipt texts meet the conversation bar", () => {
  const base = {
    kind: "invoice" as const,
    customerName: "Marcus Lee",
    formattedTotal: "$170.00",
    invoiceNumber: "VLG-0042",
    businessName: "Greenline Lawn Care",
  };
  const texts = [
    defaultDocumentSmsCaption({ ...base, service: "House wash" }),
    defaultDocumentSmsCaption({ ...base, service: "House wash and more" }),
    defaultDocumentSmsCaption({ ...base, service: null }),
    defaultDocumentSmsCaption({ ...base, isReceipt: true, service: "House wash" }),
    defaultDocumentSmsCaption({ ...base, isReceipt: true, service: null }),
  ];

  it.each(texts)("%s", (text) => {
    expect(KEYWORD_ASK.test(text)).toBe(false);
    expect(DASH.test(text)).toBe(false);
    expect(text).not.toMatch(/\b(stop|cancel)\b/i);
    expect(text).not.toMatch(/Village/);
    expect(text).not.toContain("Marcus");
    expect(text).not.toContain(" - ");
    expect(text).not.toMatch(/for your business/i);
    expect(text.startsWith("Thank you")).toBe(true);
    // Every business texts from one shared number: the text names who it's from.
    expect(text).toContain("Greenline Lawn Care");
  });
});

// Quote texts: "{business} sent you a quote for {service}:
// {total}", then the link. Built at send time, so the file scan can't see them.
describe("quote texts meet the conversation bar", () => {
  const base = {
    kind: "quote" as const,
    customerName: "Marcus Lee",
    formattedTotal: "$150.00",
    businessName: "Greenline Lawn Care",
  };
  const texts = [
    defaultDocumentSmsCaption({ ...base, service: "House wash" }),
    defaultDocumentSmsCaption({ ...base, service: "House wash and Roof wash" }),
    defaultDocumentSmsCaption({ ...base, service: "House wash and more" }),
    defaultDocumentSmsCaption({ ...base, service: null }),
  ];

  it.each(texts)("%s", (text) => {
    expect(KEYWORD_ASK.test(text)).toBe(false);
    expect(DASH.test(text)).toBe(false);
    expect(text).not.toMatch(/\b(stop|cancel)\b/i);
    expect(text).not.toMatch(/Village/);
    expect(text).not.toContain("Marcus");
    expect(text).not.toContain(" - ");
    expect(text).not.toMatch(/\?/);
    // Every business texts from one shared number: the business comes first.
    expect(text.startsWith("Greenline Lawn Care sent you a quote")).toBe(true);
    expect(text.endsWith(": $150.00")).toBe(true);
  });

  it("reads exactly as approved", () => {
    expect(texts[0]).toBe("Greenline Lawn Care sent you a quote for House wash: $150.00");
    expect(texts[3]).toBe("Greenline Lawn Care sent you a quote: $150.00");
  });
});

// Invoice and receipt emails open with a thank-you. No name,
// no keyword, no stop or cancel wording, no dashes. Reminders open with a
// greeting and never thank someone for owing money.
describe("invoice and receipt emails meet the conversation bar", () => {
  const openings = [
    receiptEmailOpening({ formattedAmount: "$1,234.56", service: "Mow, edge and blow" }),
    receiptEmailOpening({ formattedAmount: "$85.00", service: null }),
    invoiceEmailOpening({ businessName: "Ridgeline Lawn & Wash", service: "House wash" }),
    invoiceEmailOpening({ businessName: null, service: null }),
  ];
  const reminders = [
    [true, false],
    [false, false],
    [false, true],
  ].map(([isFirst, isLast]) =>
    buildReminderBodies({
      invoiceNumber: "VLG-0042",
      payUrl: "https://village.example.com/invoices/tok",
      amount: "$85",
      isFirst: isFirst!,
      isLast: isLast!,
    }),
  );
  const texts = [...openings, ...reminders.flatMap((r) => [r.subject, r.body])];

  it.each(texts)("%s", (text) => {
    expect(KEYWORD_ASK.test(text)).toBe(false);
    expect(DASH.test(text)).toBe(false);
    expect(text).not.toMatch(/\b(stop|cancel)\b/i);
    expect(text).not.toMatch(/Village/);
  });

  it("opens every invoice and receipt email with a thank-you", () => {
    for (const opening of openings) expect(opening.startsWith("Thank you")).toBe(true);
  });

  it("greets in every reminder without thanking for money owed", () => {
    for (const { body } of reminders) {
      expect(body.startsWith("Hi,")).toBe(true);
      expect(body).not.toMatch(/thank/i);
    }
  });
});
