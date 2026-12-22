import { describe, expect, it } from "vitest";

import { detectLanguageFromText } from "@/lib/locale/detect-language";
import {
  formatNotifyEmail,
  formatNotifyNote,
  formatNotifyPhotos,
  formatStorefrontLeadDetail,
  localizeProviderCopy,
} from "@/lib/locale/localize-provider-copy";
import { parseSupportedLanguage } from "@/lib/locale/types";

describe("detectLanguageFromText", () => {
  it("detects Spanish", () => {
    expect(detectLanguageFromText("Hola, ¿cuánto cuesta?")).toBe("es");
  });

  it("detects Ukrainian", () => {
    expect(detectLanguageFromText("Привіт, скільки це коштує?")).toBe("uk");
  });

  it("returns null for plain English", () => {
    expect(detectLanguageFromText("How much for a house wash?")).toBeNull();
  });
});

describe("parseSupportedLanguage", () => {
  it("maps legacy ru to uk", () => {
    expect(parseSupportedLanguage("ru")).toBe("uk");
  });
});

describe("localizeProviderCopy", () => {
  it("formats Spanish notify copy", () => {
    const text = localizeProviderCopy("notify_quote_requested", "es", {
      name: "Avery Hollis",
      detail: ": pollen wash",
    });
    expect(text).toContain("Avery Hollis");
    expect(text).toContain("cotización");
  });

  it("formats Ukrainian relay confirmation", () => {
    const text = localizeProviderCopy("relay_send_confirm", "uk");
    expect(text).toBe("Надіслати?");
  });

  it("formats storefront booking SMS with phone, optional email, note, and photos", () => {
    const withAll = localizeProviderCopy("notify_storefront_booking", "en", {
      name: "Jordan Smith",
      service: "Lawn Care",
      date: "Sat, Jul 19, 10:00 AM",
      phone: "(404) 555-0199",
      email: formatNotifyEmail("jordan@example.com", "en"),
      note: formatNotifyNote("Gate code 1234", "en"),
      photos: formatNotifyPhotos(2, "en"),
    });
    expect(withAll).toBe(
      [
        "Jordan Smith booked Lawn Care for Sat, Jul 19, 10:00 AM via your storefront.",
        "Phone: (404) 555-0199",
        "Email: jordan@example.com",
        "Note: Gate code 1234",
        "Photos: 2 attached",
        "Check Inbox → Needs You.",
      ].join("\n"),
    );

    const phoneOnly = localizeProviderCopy("notify_storefront_booking", "en", {
      name: "Jordan Smith",
      service: "Lawn Care",
      date: "Sat, Jul 19, 10:00 AM",
      phone: "(404) 555-0199",
      email: formatNotifyEmail(null, "en"),
      note: formatNotifyNote(null, "en"),
      photos: formatNotifyPhotos(0, "en"),
    });
    expect(phoneOnly).toBe(
      [
        "Jordan Smith booked Lawn Care for Sat, Jul 19, 10:00 AM via your storefront.",
        "Phone: (404) 555-0199",
        "Check Inbox → Needs You.",
      ].join("\n"),
    );
    expect(phoneOnly).not.toContain("Email:");
    expect(phoneOnly).not.toContain("Note:");
    expect(phoneOnly).not.toContain("Photos:");
  });

  it("formats storefront quote-visit SMS", () => {
    const text = localizeProviderCopy("notify_storefront_quote_visit", "en", {
      name: "Billy Fawcett",
      service: "Retaining Wall Construction",
      date: "Wed, Jul 22, 12:00 PM",
      phone: "(502) 100-0001",
      email: formatNotifyEmail("avery@example.com", "en"),
      note: formatNotifyNote("", "en"),
      photos: formatNotifyPhotos(0, "en"),
    });
    expect(text).toBe(
      [
        "Billy Fawcett requested a quote for Retaining Wall Construction via your storefront.",
        "Preferred start: Wed, Jul 22, 12:00 PM",
        "Phone: (502) 100-0001",
        "Email: avery@example.com",
        "Check Inbox → Needs You.",
      ].join("\n"),
    );
  });

  it("formats Spanish storefront message SMS with Correo / Nota / Fotos labels", () => {
    const text = localizeProviderCopy("notify_storefront_message", "es", {
      name: "Jordan",
      detail: formatStorefrontLeadDetail(
        { service: "Lavado", requestedQuote: true },
        "es",
      ),
      phone: "(404) 555-0199",
      email: formatNotifyEmail("jordan@example.com", "es"),
      note: formatNotifyNote("Necesito ayuda", "es"),
      photos: formatNotifyPhotos(1, "es"),
    });
    expect(text).toContain("Jordan pidió una cotización para Lavado desde tu página.");
    expect(text).toContain("Tel: (404) 555-0199");
    expect(text).toContain("Correo: jordan@example.com");
    expect(text).toContain("Nota: Necesito ayuda");
    expect(text).toContain("Fotos: 1 adjuntas");
    expect(text).toContain("Revisa Bandeja → Te necesitan.");
    expect(text).not.toContain("sent you a message");
  });
});

describe("formatNotifyEmail", () => {
  it("returns empty string when email is missing", () => {
    expect(formatNotifyEmail(null, "en")).toBe("");
    expect(formatNotifyEmail("  ", "en")).toBe("");
  });
});

describe("formatNotifyNote", () => {
  it("returns empty string when note is missing", () => {
    expect(formatNotifyNote(null, "en")).toBe("");
    expect(formatNotifyNote("  ", "en")).toBe("");
  });

  it("truncates long notes with an ellipsis", () => {
    const long = "x".repeat(300);
    const line = formatNotifyNote(long, "en", 240);
    expect(line.startsWith("\nNote: ")).toBe(true);
    expect(line.endsWith("…")).toBe(true);
    expect(line.length).toBeLessThanOrEqual("\nNote: ".length + 240);
  });

  it("never cuts a word in half", () => {
    const words = "Please call before you come, the gate sticks and the dog barks a lot ".repeat(6);
    const line = formatNotifyNote(words, "en", 100);
    const body = line.replace("\nNote: ", "").replace(/…$/, "");
    expect(words.startsWith(body)).toBe(true);
    expect(words.charAt(body.length)).toMatch(/[\s,]/);
  });
});

describe("formatNotifyPhotos", () => {
  it("returns empty string when count is zero", () => {
    expect(formatNotifyPhotos(0, "en")).toBe("");
  });

  it("formats English and Spanish photo lines", () => {
    expect(formatNotifyPhotos(3, "en")).toBe("\nPhotos: 3 attached");
    expect(formatNotifyPhotos(3, "es")).toBe("\nFotos: 3 adjuntas");
  });
});

describe("formatStorefrontLeadDetail", () => {
  it("uses quote phrasing when requestedQuote is true", () => {
    expect(
      formatStorefrontLeadDetail(
        { service: "Retaining Wall", requestedQuote: true },
        "en",
      ),
    ).toBe("requested a quote for Retaining Wall");
  });

  it("uses reached-out phrasing for message leads", () => {
    expect(
      formatStorefrontLeadDetail(
        { service: "lawn care", requestedQuote: false },
        "en",
      ),
    ).toBe("reached out about lawn care");
  });

  it("shortens General inquiry to reached out", () => {
    expect(
      formatStorefrontLeadDetail(
        { service: "General inquiry", requestedQuote: false },
        "en",
      ),
    ).toBe("reached out");
  });
});
