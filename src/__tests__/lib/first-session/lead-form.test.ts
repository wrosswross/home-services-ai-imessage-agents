import { describe, expect, it } from "vitest";

import {
  isLeadFormRequest,
  leadFormBuilderUrl,
  parseHomepagePath,
} from "@/lib/first-session/lead-form";

describe("isLeadFormRequest", () => {
  it("matches the homepage text in each language", () => {
    expect(
      isLeadFormRequest(
        "Hi Village, I run a lawn care business and want my free lead form.",
      ),
    ).toBe(true);
    expect(
      isLeadFormRequest(
        "Hola Village, tengo un negocio de jardinería y quiero mi formulario gratis.",
      ),
    ).toBe(true);
    expect(
      isLeadFormRequest("Привет, Village! Хочу бесплатную форму для заявок."),
    ).toBe(true);
  });

  it("ignores ordinary texts", () => {
    expect(isLeadFormRequest("I need my driveway washed")).toBe(false);
    expect(isLeadFormRequest("JOIN")).toBe(false);
  });
});

describe("leadFormBuilderUrl", () => {
  it("points at the builder on the records side", () => {
    expect(leadFormBuilderUrl("https://village.example.com/")).toBe(
      "https://village.example.com/lead-form",
    );
    expect(leadFormBuilderUrl(undefined)).toBe(
      "https://village.example.com/lead-form",
    );
  });
});


describe("parseHomepagePath", () => {
  it("reads a poll vote or a number", () => {
    expect(parseHomepagePath("Get exit ready")).toBe("exit");
    expect(parseHomepagePath(" 5. ")).toBe("chat");
    expect(parseHomepagePath("3")).toBe("organized");
  });
  it("ignores anything else", () => {
    expect(parseHomepagePath("6")).toBeNull();
    expect(parseHomepagePath("what does it cost")).toBeNull();
  });
});
