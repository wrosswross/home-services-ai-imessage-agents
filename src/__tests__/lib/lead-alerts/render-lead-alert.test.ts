import { describe, expect, it } from "vitest";

import {
  DEFAULT_LEAD_ALERT_PREFS,
  type LeadAlertPrefs,
} from "@/lib/lead-alerts/lead-alert-prefs";
import {
  mapQueryForAddress,
  renderLeadAlert,
  shortCustomerName,
  type LeadAlertInput,
} from "@/lib/lead-alerts/render-lead-alert";

const MAP_URL = "https://go.example.com/m/abcdEFGH23";

const sarah: LeadAlertInput = {
  language: "en",
  prefs: DEFAULT_LEAD_ALERT_PREFS,
  customerName: "Sarah Mitchell",
  phoneDisplay: "(404) 555-0142",
  service: "house wash, medium",
  address: { line1: "742 Ponce de Leon Ave NE", city: "Atlanta", state: "GA", zip: "30306" },
  source: { kind: "ad", label: "Instagram ad", campaign: "spring-house-wash" },
  estimate: "$450 to $585",
  estimateTexted: true,
  mapUrl: MAP_URL,
};

describe("renderLeadAlert full card", () => {
  it("matches the approved card", () => {
    expect(renderLeadAlert(sarah)).toBe(
      [
        "New lead: house wash, medium. Sarah M. (404) 555-0142. 742 Ponce de Leon Ave NE, Atlanta. " +
          "From Instagram ad (spring-house-wash). I'm texting Sarah a $450 to $585 estimate and your next open times.",
        `Map: ${MAP_URL}`,
      ].join("\n"),
    );
  });

  it("says plainly when the estimate was not texted, and why when it was consent", () => {
    const text = renderLeadAlert({ ...sarah, estimateTexted: false });
    expect(text).toContain("Estimate shown: $450 to $585 (not texted).");
    expect(text).not.toContain("I'm texting");
    expect(renderLeadAlert({ ...sarah, estimateTexted: false, customerConsented: false })).toContain(
      "Estimate shown: $450 to $585 (not texted, no consent to texts).",
    );
  });

  it("says the customer was told the request came in when there is no estimate", () => {
    const text = renderLeadAlert({ ...sarah, estimate: null, estimateTexted: true });
    expect(text).toContain("I'm texting Sarah that you got their request.");
    expect(renderLeadAlert({ ...sarah, estimate: null, estimateTexted: false })).not.toContain(
      "I'm texting",
    );
  });

  it("renders a direct visit, area-only address, timing, email, photos, and a note", () => {
    const text = renderLeadAlert({
      ...sarah,
      email: "sarah@example.com",
      address: { city: "Decatur", state: "GA", zip: "30030" },
      source: { kind: "direct", label: "Direct" },
      timing: "As soon as possible",
      photoCount: 2,
      note: "Gate code is 1234. Dog in the back yard.",
      mapUrl: null,
    });
    expect(text).toContain("Sarah M. (404) 555-0142, sarah@example.com.");
    expect(text).toContain("Area: Decatur, GA 30030.");
    expect(text).toContain("Came in direct (no ad or search).");
    expect(text).toContain("Timing: as soon as possible.");
    expect(text).toContain("2 photos attached.");
    expect(text).toContain('Note: "Gate code is 1234. Dog in the back yard."');
    expect(text).not.toContain("Map:");
  });

  it("prefers a picked time over the general timing answer", () => {
    const text = renderLeadAlert({ ...sarah, timing: "Soon", preferredTime: "Tue, Oct 27 at 9 AM" });
    expect(text).toContain("Asked for Tue, Oct 27 at 9 AM.");
    expect(text).not.toContain("Timing:");
  });

  it("falls back to a plain headline with no service", () => {
    expect(renderLeadAlert({ ...sarah, service: null })).toMatch(/^New lead\. Sarah M\./);
  });

  it("cuts a long note at a word boundary", () => {
    const note = `${"word ".repeat(80)}tail`;
    const text = renderLeadAlert({ ...sarah, note });
    const noteLine = text.split("\n").find((line) => line.startsWith("Note:"))!;
    expect(noteLine).toMatch(/word…"$/);
    expect(noteLine.length).toBeLessThanOrEqual(250);
  });

  it("never pastes a long Google Maps URL", () => {
    expect(renderLeadAlert(sarah)).not.toMatch(/google\.com\/maps|maps\.google/);
  });
});

describe("renderLeadAlert one line", () => {
  const oneLine: LeadAlertPrefs = { ...DEFAULT_LEAD_ALERT_PREFS, format: "one_line" };

  it("matches the approved one-liner", () => {
    expect(renderLeadAlert({ ...sarah, prefs: oneLine })).toBe(
      "New lead: house wash, medium · Sarah M. · (404) 555-0142 · Atlanta",
    );
  });

  it("uses the ZIP when there is no town, and skips missing parts", () => {
    expect(
      renderLeadAlert({ ...sarah, prefs: oneLine, service: null, address: { zip: "30306" } }),
    ).toBe("New lead · Sarah M. · (404) 555-0142 · 30306");
  });
});

describe("renderLeadAlert every pref combination", () => {
  const formats = ["full", "one_line"] as const;
  const flags = [true, false];
  const combos: LeadAlertPrefs[] = [];
  for (const format of formats)
    for (const source of flags)
      for (const contact of flags)
        for (const address of flags)
          for (const mapLink of flags) combos.push({ format, source, contact, address, mapLink });

  it.each(combos.map((prefs) => [JSON.stringify(prefs), prefs] as const))(
    "%s",
    (_label, prefs) => {
      const text = renderLeadAlert({ ...sarah, prefs });
      const full = prefs.format === "full";

      expect(text.startsWith("New lead: house wash, medium")).toBe(true);
      expect(text.includes("(404) 555-0142")).toBe(prefs.contact);
      expect(text.includes("Sarah M.")).toBe(prefs.contact);
      expect(text.includes("Atlanta")).toBe(prefs.address);
      expect(text.includes("742 Ponce de Leon")).toBe(full && prefs.address);
      expect(text.includes("Instagram ad")).toBe(full && prefs.source);
      expect(text.includes(MAP_URL)).toBe(full && prefs.mapLink);
      expect(text.includes("$450 to $585")).toBe(full);
      if (full && !prefs.contact) {
        expect(text).toContain("I'm texting the customer a $450 to $585 estimate");
      }
      expect(text.includes("\n")).toBe(full && prefs.mapLink);
      expect(text).not.toContain("—");
    },
  );
});

describe("renderLeadAlert footer", () => {
  it("appends a footer on its own line in both formats", () => {
    const footer = "3 of your 5 free agent replies left this month.";
    expect(renderLeadAlert({ ...sarah, footer }).endsWith(`\n${footer}`)).toBe(true);
    expect(
      renderLeadAlert({
        ...sarah,
        prefs: { ...DEFAULT_LEAD_ALERT_PREFS, format: "one_line" },
        footer,
      }),
    ).toBe(`New lead: house wash, medium · Sarah M. · (404) 555-0142 · Atlanta\n${footer}`);
  });

  it("ignores a blank footer", () => {
    expect(renderLeadAlert({ ...sarah, footer: "  " })).toBe(renderLeadAlert(sarah));
  });
});

describe("renderLeadAlert languages", () => {
  it("localizes the frame for Spanish and Ukrainian owners, without em dashes", () => {
    const es = renderLeadAlert({ ...sarah, language: "es" });
    expect(es).toContain("Nueva solicitud: house wash, medium.");
    expect(es).toContain("Origen: Instagram ad (spring-house-wash).");
    expect(es).toContain(`Mapa: ${MAP_URL}`);
    const uk = renderLeadAlert({ ...sarah, language: "uk" });
    expect(uk).toContain("Нова заявка: house wash, medium.");
    expect(uk).toContain(`Мапа: ${MAP_URL}`);
    expect(`${es}${uk}`).not.toContain("—");
  });
});

describe("helpers", () => {
  it("shortens customer names to first name and last initial", () => {
    expect(shortCustomerName("Sarah Mitchell")).toBe("Sarah M.");
    expect(shortCustomerName("Mary Ann  smith")).toBe("Mary S.");
    expect(shortCustomerName("Dana")).toBe("Dana");
    expect(shortCustomerName("Jo 2")).toBe("Jo");
  });

  it("builds a Maps query from whatever address parts exist", () => {
    expect(
      mapQueryForAddress({ line1: "742 Ponce de Leon Ave NE", city: "Atlanta", state: "GA", zip: "30306" }),
    ).toBe("742 Ponce de Leon Ave NE, Atlanta, GA 30306");
    expect(mapQueryForAddress({ city: "Atlanta", state: "GA" })).toBe("Atlanta, GA");
    expect(mapQueryForAddress({})).toBeNull();
    expect(mapQueryForAddress(null)).toBeNull();
  });
});

describe("renderLeadAlert: a Meta lead ad lead Vinny held back (texting-box rule)", () => {
  const owen: LeadAlertInput = {
    language: "en",
    prefs: DEFAULT_LEAD_ALERT_PREFS,
    customerName: "Owen Bell",
    phoneDisplay: "(404) 555-0128",
    service: "gutter cleaning",
    address: { line1: "77 Kingsley Dr", city: "Dunwoody", state: "GA", zip: "30338" },
    source: { kind: "ad", label: "Facebook ad", campaign: "Fall cleanup Dunwoody" },
    customerConsented: false,
    textingHeld: "not_ticked",
  };

  it("says the box wasn't ticked and asks the owner to call", () => {
    expect(renderLeadAlert(owen)).toBe(
      "New lead: gutter cleaning. Owen B. (404) 555-0128. 77 Kingsley Dr, Dunwoody. " +
        "From Facebook ad (Fall cleanup Dunwoody). " +
        "Owen didn't tick the texting box, so I didn't text them. Give them a call when you can.",
    );
  });

  it("says when the form has no texting box", () => {
    expect(renderLeadAlert({ ...owen, textingHeld: "no_box" })).toContain(
      "This form has no texting box, so I didn't text Owen. Give them a call when you can.",
    );
  });

  it("says plainly when Village couldn't check the form's texting box", () => {
    expect(renderLeadAlert({ ...owen, textingHeld: "box_unknown" })).toContain(
      "I couldn't check this form's texting box, so I didn't text Owen. Give them a call when you can.",
    );
  });

  it("leaves the name out when the owner hides contact details", () => {
    const out = renderLeadAlert({ ...owen, prefs: { ...DEFAULT_LEAD_ALERT_PREFS, contact: false } });
    expect(out).toContain("They didn't tick the texting box");
    expect(out).not.toContain("Owen");
  });

  it("with contact details hidden, links the lead so the owner can still call", () => {
    const url = "https://village.example.com/dashboard/money?lead=plead_1";
    const hidden = { ...DEFAULT_LEAD_ALERT_PREFS, contact: false };
    for (const textingHeld of ["not_ticked", "no_box", "box_unknown"] as const) {
      const out = renderLeadAlert({ ...owen, prefs: hidden, textingHeld, leadUrl: url });
      expect(out).toContain(`Call them from the lead: ${url}`);
      expect(out).not.toContain("Give them a call");
      expect(out).not.toContain("Owen");
      expect(out).not.toContain("555-0128");
    }
  });

  it("keeps the plain ask when the number is in the text, link or not", () => {
    const out = renderLeadAlert({ ...owen, leadUrl: "https://village.example.com/dashboard/money?lead=x" });
    expect(out).toContain("Give them a call when you can.");
    expect(out).not.toContain("dashboard/money");
  });

  it("has Spanish and Ukrainian, with no em dashes", () => {
    for (const language of ["es", "uk"] as const) {
      const linked = renderLeadAlert({
        ...owen,
        language,
        prefs: { ...DEFAULT_LEAD_ALERT_PREFS, contact: false },
        leadUrl: "https://village.example.com/dashboard/money?lead=x",
      });
      expect(linked).toContain("https://village.example.com/dashboard/money?lead=x");
      expect(linked).not.toMatch(/[\u2013\u2014]/);
      for (const textingHeld of ["not_ticked", "no_box", "box_unknown"] as const) {
        const out = renderLeadAlert({ ...owen, language, textingHeld });
        expect(out).not.toMatch(/[\u2013\u2014]/);
        expect(out).not.toContain("didn't tick");
        expect(out).not.toContain("couldn't check");
      }
    }
  });
});

