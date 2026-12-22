import { describe, expect, it } from "vitest";

import {
  LEAD_ADS_COPY,
  leadAdsFormCheckTask,
  leadAdsStoppedTask,
  leadAdsStoppedText,
} from "@/lib/lead-ads/lead-ads-copy";

const base = {
  language: "en" as const,
  pageName: "Ridgeline Lawn & Wash",
  reason: "signed_out" as const,
  connectorName: "Sam Ortiz",
  connectorEmailed: true,
  drawerUrl: "https://village.example.com/forms?metaConnect=open",
};

describe("Meta lead ads owner copy", () => {
  it("one text per stop: what stopped, why, that Sam was emailed, and the drawer link", () => {
    expect(leadAdsStoppedText(base)).toBe(
      "Leads from Ridgeline Lawn & Wash stopped coming in because Facebook signed out the connection Sam made. " +
        "I emailed Sam a new link, or you can reconnect here: https://village.example.com/forms?metaConnect=open",
    );
  });

  it("asks the owner to reconnect when the owner connected it", () => {
    const text = leadAdsStoppedText({
      ...base,
      connectorName: null,
      connectorEmailed: false,
    });
    expect(text).toContain("because Facebook signed out your connection.");
    expect(text).toContain(
      "Reconnect here and I'll pull in the leads we missed: https://",
    );
  });

  it("asks for someone else when Sam lost the Page (no link went to Sam)", () => {
    const text = leadAdsStoppedText({
      ...base,
      reason: "page_access_lost",
      connectorEmailed: false,
    });
    expect(text).toContain("because Sam can't advertise on the Page anymore.");
    expect(text).toContain(
      "Send a new link to someone who runs ads on the Page: https://",
    );
  });

  it("stays short: two sentences plus the link, the connector by first name only", () => {
    for (const lang of ["en", "es", "uk"] as const) {
      for (const reason of Object.keys(LEAD_ADS_COPY.en.reason) as Array<
        keyof typeof LEAD_ADS_COPY.en.reason
      >) {
        for (const emailed of [true, false]) {
          const text = leadAdsStoppedText({
            ...base,
            language: lang,
            reason,
            connectorEmailed: emailed,
          });
          const words = text.replace(base.drawerUrl, "").replace(base.pageName, "P");
          expect(words.split(/[.!?](\s|$)/).filter((x) => x.trim().length > 1).length).toBeLessThanOrEqual(2);
          expect(text).not.toContain("Ortiz");
        }
      }
    }
  });

  it("the Needs You item carries the same reason, with the drawer as the fix", () => {
    const task = leadAdsStoppedTask(base);
    expect(task.title).toBe("Meta lead ads stopped");
    expect(task.preview).toContain("I emailed Sam a new link.");
  });

  it("one item per form whose texting box Village couldn't read", () => {
    const task = leadAdsFormCheckTask({
      language: "en",
      formName: "Fall cleanup",
    });
    expect(task.title).toBe("Can't read a form's texting box");
    expect(task.preview).toContain("the Fall cleanup form");
  });

  it("has every key in es and uk, no long dashes and no reply keywords", () => {
    const flat = (o: unknown): string[] =>
      typeof o === "string" ? [o] : Object.values(o as object).flatMap(flat);
    const en = flat(LEAD_ADS_COPY.en).length;
    for (const lang of ["en", "es", "uk"] as const) {
      const strings = flat(LEAD_ADS_COPY[lang]);
      expect(strings.length).toBe(en);
      for (const s of strings) {
        expect(s).not.toMatch(/[–—]/);
        expect(s).not.toMatch(/\b[Rr]eply\s+[A-Z]{2,}\b/);
      }
      for (const reason of Object.keys(LEAD_ADS_COPY.en.reason) as Array<
        keyof typeof LEAD_ADS_COPY.en.reason
      >) {
        expect(
          leadAdsStoppedText({ ...base, language: lang, reason }),
        ).not.toContain("{");
      }
    }
  });
});
