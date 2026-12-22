import { describe, it, expect } from "vitest";

import {
  formatReplyHtml,
  formatReplyText,
  buildSignatureBlock,
  buildSignatureText,
  formatPhoneForDisplay,
} from "@/lib/channels/agentmail/format-html";

const SIG = buildSignatureBlock({
  businessName: "Test Co",
  phone: "+14045550100",
  bookingUrl: "https://village.example.com/s/test-co",
});

describe("formatReplyHtml", () => {
  it("wraps plain text in <p> tags", () => {
    const html = formatReplyHtml("Hello world", SIG);
    expect(html).toContain("<p");
    expect(html).toContain("Hello world");
  });

  it("converts **bold** to <strong>", () => {
    const html = formatReplyHtml("This is **important** info", SIG);
    expect(html).toContain("<strong>important</strong>");
    expect(html).not.toContain("**");
  });

  it("converts numbered list lines to <ol><li> elements", () => {
    const html = formatReplyHtml("1. First\n2. Second\n3. Third", SIG);
    expect(html).toContain("<ol");
    expect(html).toContain("<li>First</li>");
    expect(html).toContain("<li>Second</li>");
    expect(html).toContain("<li>Third</li>");
  });

  it("converts dash and asterisk bullets to <ul><li> elements", () => {
    const dashes = formatReplyHtml("- First\n- Second", SIG);
    expect(dashes).toContain("<ul");
    expect(dashes).toContain("<li>First</li>");
    expect(dashes).toContain("<li>Second</li>");

    const indented = formatReplyHtml("  - Quote for Pat\n  - Invoice overdue", SIG);
    expect(indented).toContain("<ul");
    expect(indented).toContain("<li>Quote for Pat</li>");

    const stars = formatReplyHtml("* First\n* Second", SIG);
    expect(stars).toContain("<ul");
    expect(stars).toContain("<li>First</li>");
  });

  it("splits double newlines into separate <p> blocks", () => {
    const html = formatReplyHtml("Paragraph one.\n\nParagraph two.", SIG);
    const pCount = (html.match(/<p /g) || []).length;
    expect(pCount).toBe(2);
  });

  it("converts single newlines to <br> within a paragraph", () => {
    const html = formatReplyHtml("Line one\nLine two", SIG);
    expect(html).toContain("Line one<br>Line two");
  });

  it("appends the signature at the end", () => {
    const html = formatReplyHtml("Body text", SIG);
    const sigIndex = html.indexOf("Test Co");
    const bodyIndex = html.indexOf("Body text");
    expect(sigIndex).toBeGreaterThan(bodyIndex);
  });

  it("returns signature even when text is empty", () => {
    const html = formatReplyHtml("", SIG);
    expect(html).toContain("Test Co");
  });
});

describe("formatReplyText", () => {
  const SIG_TEXT = buildSignatureText({
    businessName: "Test Co",
    phone: "+14045550100",
    bookingUrl: "https://village.example.com/s/test-co",
  });

  it("appends the plain-text signature after the body", () => {
    const text = formatReplyText("Body text", SIG_TEXT);
    const sigIndex = text.indexOf("Test Co");
    const bodyIndex = text.indexOf("Body text");
    expect(sigIndex).toBeGreaterThan(bodyIndex);
  });

  it("returns the signature (without a leading blank line) when text is empty", () => {
    const text = formatReplyText("", SIG_TEXT);
    expect(text.startsWith("\n")).toBe(false);
    expect(text).toContain("Test Co");
  });

  it("has no HTML markup", () => {
    const text = formatReplyText("Body text", SIG_TEXT);
    expect(text).not.toMatch(/<[a-z]/i);
  });
});

describe("buildSignatureBlock", () => {
  it("includes the business name, semibold and forest-green", () => {
    const sig = buildSignatureBlock({ businessName: "Acme Plumbing", phone: null });
    expect(sig).toContain("Acme Plumbing");
    expect(sig).toContain("font-weight:600");
    expect(sig).toContain("#033b30");
  });

  it("renders a thin muted divider above the signature", () => {
    const sig = buildSignatureBlock({ businessName: "Biz", phone: null });
    expect(sig).toContain("border-top:1px solid #e4e4e4");
  });

  it("formats the phone as (XXX) XXX-XXXX and links tel: to the E.164 value", () => {
    const sig = buildSignatureBlock({ businessName: "Biz", phone: "+14045551234" });
    expect(sig).toContain("(404) 555-1234");
    expect(sig).toContain('href="tel:+14045551234"');
  });

  it("excludes the phone line when phone is null", () => {
    const sig = buildSignatureBlock({ businessName: "Biz", phone: null });
    expect(sig).not.toContain("tel:");
  });

  it("renders a Book online link to the storefront when a bookingUrl is given", () => {
    const sig = buildSignatureBlock({
      businessName: "Biz",
      phone: null,
      bookingUrl: "https://village.example.com/s/acme",
    });
    expect(sig).toContain("Book online");
    expect(sig).toContain('href="https://village.example.com/s/acme"');
    expect(sig).toContain("village.example.com/s/acme");
  });

  it("omits the Book online line when there is no bookingUrl", () => {
    const sig = buildSignatureBlock({ businessName: "Biz", phone: null, bookingUrl: null });
    expect(sig).not.toContain("Book online");
  });

  it("includes Powered by Village · Atlanta, GA with Village linking to village.example.com", () => {
    const sig = buildSignatureBlock({ businessName: "Biz", phone: null });
    expect(sig).toContain("Powered by");
    expect(sig).toContain("Atlanta, GA");
    expect(sig).toContain('href="https://village.example.com"');
    expect(sig).toContain("font-style:italic");
  });

  it("never includes an em dash", () => {
    const sig = buildSignatureBlock({
      businessName: "Biz",
      phone: "+14045551234",
      bookingUrl: "https://village.example.com/s/acme",
    });
    expect(sig).not.toContain("\u2014");
  });

  it("never includes an <img> tag", () => {
    const sig = buildSignatureBlock({ businessName: "Biz", phone: "+14045551234" });
    expect(sig).not.toContain("<img");
  });

  it("drops the mail.village.example.com email from the signature body", () => {
    const sig = buildSignatureBlock({ businessName: "Biz", phone: "+14045551234" });
    expect(sig).not.toContain("mail.village.example.com");
  });

  it("localizes Book online and Powered by for Spanish", () => {
    const sig = buildSignatureBlock({
      businessName: "Biz",
      phone: null,
      bookingUrl: "https://village.example.com/s/acme",
      locale: "es",
    });
    expect(sig).toContain("Reserva en línea");
    expect(sig).toContain("Con la tecnología de");
  });

  it("localizes Book online and Powered by for Ukrainian", () => {
    const sig = buildSignatureBlock({
      businessName: "Biz",
      phone: null,
      bookingUrl: "https://village.example.com/s/acme",
      locale: "uk",
    });
    expect(sig).toContain("Забронювати онлайн");
    expect(sig).toContain("На основі");
  });

  it("defaults to English copy when no locale is given", () => {
    const sig = buildSignatureBlock({
      businessName: "Biz",
      phone: null,
      bookingUrl: "https://village.example.com/s/acme",
    });
    expect(sig).toContain("Book online");
    expect(sig).toContain("Powered by");
  });
});

describe("buildSignatureText", () => {
  it("matches the same field order as the HTML signature: name, phone, booking, powered-by", () => {
    const text = buildSignatureText({
      businessName: "Acme Plumbing",
      phone: "+14045551234",
      bookingUrl: "https://village.example.com/s/acme",
    });
    const nameIdx = text.indexOf("Acme Plumbing");
    const phoneIdx = text.indexOf("(404) 555-1234");
    const bookingIdx = text.indexOf("Book online");
    const poweredIdx = text.indexOf("Powered by");

    expect(nameIdx).toBeGreaterThanOrEqual(0);
    expect(phoneIdx).toBeGreaterThan(nameIdx);
    expect(bookingIdx).toBeGreaterThan(phoneIdx);
    expect(poweredIdx).toBeGreaterThan(bookingIdx);
  });

  it("has no HTML markup", () => {
    const text = buildSignatureText({
      businessName: "Acme Plumbing",
      phone: "+14045551234",
      bookingUrl: "https://village.example.com/s/acme",
    });
    expect(text).not.toMatch(/<[a-z]/i);
  });

  it("drops the mail.village.example.com email", () => {
    const text = buildSignatureText({ businessName: "Biz", phone: "+14045551234" });
    expect(text).not.toContain("mail.village.example.com");
  });

  it("includes Powered by Village · Atlanta, GA", () => {
    const text = buildSignatureText({ businessName: "Biz", phone: null });
    expect(text).toContain("Powered by Village");
    expect(text).toContain("Atlanta, GA");
  });
});

describe("formatPhoneForDisplay", () => {
  it("formats a bare E.164 US number", () => {
    expect(formatPhoneForDisplay("+14045551234")).toBe("(404) 555-1234");
  });

  it("formats an 11-digit number without the + prefix", () => {
    expect(formatPhoneForDisplay("14045551234")).toBe("(404) 555-1234");
  });

  it("falls back to the raw value for non-US-shaped numbers", () => {
    expect(formatPhoneForDisplay("+442071234567")).toBe("+442071234567");
  });
});
