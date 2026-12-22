import { describe, it, expect } from "vitest";
import {
  validateCustomFields,
  slugifyFieldKey,
  type CustomerFieldDefinitionLite,
} from "@/records/lib/customers/custom-fields";

function def(overrides: Partial<CustomerFieldDefinitionLite>): CustomerFieldDefinitionLite {
  return {
    key: "field",
    label: "Field",
    type: "text",
    config: {},
    isRequired: false,
    archivedAt: null,
    ...overrides,
  };
}

describe("validateCustomFields", () => {
  it("rejects an unknown key", () => {
    const result = validateCustomFields([], { mystery: "value" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("mystery");
  });

  it("accepts an empty values object when nothing is required", () => {
    const result = validateCustomFields([def({ key: "gate_code" })], {});
    expect(result).toEqual({ ok: true, data: {} });
  });

  it("errors when a required field is missing", () => {
    const result = validateCustomFields(
      [def({ key: "gate_code", isRequired: true, label: "Gate code" })],
      {},
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("Gate code");
  });

  it("errors when a required text field is an empty string", () => {
    const result = validateCustomFields([def({ key: "gate_code", isRequired: true })], {
      gate_code: "  ",
    });
    expect(result.ok).toBe(false);
  });

  describe("text / long_text", () => {
    it("accepts a string value", () => {
      const result = validateCustomFields([def({ key: "notes", type: "text" })], {
        notes: "Leave key under the mat",
      });
      expect(result).toEqual({ ok: true, data: { notes: "Leave key under the mat" } });
    });

    it("rejects a non-string value", () => {
      const result = validateCustomFields([def({ key: "notes", type: "long_text" })], {
        notes: 123,
      });
      expect(result.ok).toBe(false);
    });
  });

  describe("number", () => {
    it("accepts a finite number", () => {
      const result = validateCustomFields([def({ key: "square_feet", type: "number" })], {
        square_feet: 1200,
      });
      expect(result).toEqual({ ok: true, data: { square_feet: 1200 } });
    });

    it("accepts 0 (not treated as blank)", () => {
      const result = validateCustomFields(
        [def({ key: "count", type: "number", isRequired: true })],
        { count: 0 },
      );
      expect(result).toEqual({ ok: true, data: { count: 0 } });
    });

    it("rejects a non-finite number", () => {
      const result = validateCustomFields([def({ key: "square_feet", type: "number" })], {
        square_feet: Infinity,
      });
      expect(result.ok).toBe(false);
    });

    it("rejects a string", () => {
      const result = validateCustomFields([def({ key: "square_feet", type: "number" })], {
        square_feet: "1200",
      });
      expect(result.ok).toBe(false);
    });
  });

  describe("rating", () => {
    it("accepts a value within the default max (5)", () => {
      const result = validateCustomFields([def({ key: "satisfaction", type: "rating" })], {
        satisfaction: 4,
      });
      expect(result).toEqual({ ok: true, data: { satisfaction: 4 } });
    });

    it("accepts a value within a custom max (10)", () => {
      const result = validateCustomFields(
        [def({ key: "satisfaction", type: "rating", config: { max: 10 } })],
        { satisfaction: 9 },
      );
      expect(result).toEqual({ ok: true, data: { satisfaction: 9 } });
    });

    it("rejects a value above the max", () => {
      const result = validateCustomFields([def({ key: "satisfaction", type: "rating" })], {
        satisfaction: 6,
      });
      expect(result.ok).toBe(false);
    });

    it("rejects 0 and non-integers", () => {
      expect(validateCustomFields([def({ key: "s", type: "rating" })], { s: 0 }).ok).toBe(false);
      expect(validateCustomFields([def({ key: "s", type: "rating" })], { s: 3.5 }).ok).toBe(false);
    });
  });

  describe("single_select", () => {
    const options = ["Referral", "Google", "Social media"];

    it("accepts a value in the option list", () => {
      const result = validateCustomFields(
        [def({ key: "source", type: "single_select", config: { options } })],
        { source: "Referral" },
      );
      expect(result).toEqual({ ok: true, data: { source: "Referral" } });
    });

    it("rejects a value not in the option list", () => {
      const result = validateCustomFields(
        [def({ key: "source", type: "single_select", config: { options } })],
        { source: "Carrier pigeon" },
      );
      expect(result.ok).toBe(false);
    });
  });

  describe("multi_select", () => {
    const options = ["Dog", "Cat", "Neither"];

    it("accepts an array of valid options", () => {
      const result = validateCustomFields(
        [def({ key: "pets", type: "multi_select", config: { options } })],
        { pets: ["Dog", "Cat"] },
      );
      expect(result).toEqual({ ok: true, data: { pets: ["Dog", "Cat"] } });
    });

    it("rejects an array with an invalid option", () => {
      const result = validateCustomFields(
        [def({ key: "pets", type: "multi_select", config: { options } })],
        { pets: ["Dog", "Dragon"] },
      );
      expect(result.ok).toBe(false);
    });

    it("treats an empty array as blank for required check", () => {
      const result = validateCustomFields(
        [def({ key: "pets", type: "multi_select", config: { options }, isRequired: true })],
        { pets: [] },
      );
      expect(result.ok).toBe(false);
    });
  });

  describe("multi_text", () => {
    it("accepts an array of non-empty strings", () => {
      const result = validateCustomFields([def({ key: "aliases", type: "multi_text" })], {
        aliases: ["Bob", "Bobby"],
      });
      expect(result).toEqual({ ok: true, data: { aliases: ["Bob", "Bobby"] } });
    });

    it("rejects an array containing a blank string", () => {
      const result = validateCustomFields([def({ key: "aliases", type: "multi_text" })], {
        aliases: ["Bob", "  "],
      });
      expect(result.ok).toBe(false);
    });
  });

  describe("boolean", () => {
    it("accepts true", () => {
      const result = validateCustomFields([def({ key: "vip", type: "boolean" })], {
        vip: true,
      });
      expect(result).toEqual({ ok: true, data: { vip: true } });
    });

    it("accepts false without treating it as blank/missing", () => {
      const result = validateCustomFields(
        [def({ key: "vip", type: "boolean", isRequired: true })],
        { vip: false },
      );
      expect(result).toEqual({ ok: true, data: { vip: false } });
    });

    it("rejects a non-boolean", () => {
      const result = validateCustomFields([def({ key: "vip", type: "boolean" })], {
        vip: "yes",
      });
      expect(result.ok).toBe(false);
    });
  });

  describe("date", () => {
    it("accepts a valid ISO date", () => {
      const result = validateCustomFields([def({ key: "anniversary", type: "date" })], {
        anniversary: "2026-07-10",
      });
      expect(result).toEqual({ ok: true, data: { anniversary: "2026-07-10" } });
    });

    it("rejects a non-ISO date string", () => {
      const result = validateCustomFields([def({ key: "anniversary", type: "date" })], {
        anniversary: "07/10/2026",
      });
      expect(result.ok).toBe(false);
    });

    it("rejects an invalid calendar date", () => {
      const result = validateCustomFields([def({ key: "anniversary", type: "date" })], {
        anniversary: "2026-02-31",
      });
      expect(result.ok).toBe(false);
    });
  });

  describe("customer_ref", () => {
    it("accepts a linked customer id", () => {
      const result = validateCustomFields([def({ key: "referred_by", type: "customer_ref" })], {
        referred_by: { customerId: "c1", label: null },
      });
      expect(result).toEqual({
        ok: true,
        data: { referred_by: { customerId: "c1", label: null } },
      });
    });

    it("accepts a free-text label", () => {
      const result = validateCustomFields([def({ key: "referred_by", type: "customer_ref" })], {
        referred_by: { customerId: null, label: "Neighbor" },
      });
      expect(result).toEqual({
        ok: true,
        data: { referred_by: { customerId: null, label: "Neighbor" } },
      });
    });

    it("rejects both customerId and label set", () => {
      const result = validateCustomFields([def({ key: "referred_by", type: "customer_ref" })], {
        referred_by: { customerId: "c1", label: "Neighbor" },
      });
      expect(result.ok).toBe(false);
    });

    it("treats both-null as blank for required check", () => {
      const result = validateCustomFields(
        [def({ key: "referred_by", type: "customer_ref", isRequired: true })],
        { referred_by: { customerId: null, label: null } },
      );
      expect(result.ok).toBe(false);
    });
  });

  it("silently drops values whose definition is archived", () => {
    const result = validateCustomFields(
      [def({ key: "old_field", archivedAt: new Date("2026-01-01") })],
      { old_field: "still stored on the row" },
    );
    expect(result).toEqual({ ok: true, data: {} });
  });

  it("does not require an archived field even if it was originally required", () => {
    const result = validateCustomFields(
      [def({ key: "old_field", isRequired: true, archivedAt: new Date("2026-01-01") })],
      {},
    );
    expect(result).toEqual({ ok: true, data: {} });
  });
});

describe("slugifyFieldKey", () => {
  it("lowercases and hyphenates", () => {
    expect(slugifyFieldKey("Gate Code")).toBe("gate-code");
  });

  it("strips non-alphanumeric characters", () => {
    expect(slugifyFieldKey("How did you hear about us?")).toBe("how-did-you-hear-about-us");
  });

  it("collapses repeated separators", () => {
    expect(slugifyFieldKey("Pet   name!!")).toBe("pet-name");
  });

  it("falls back to a default when the label has no valid characters", () => {
    expect(slugifyFieldKey("???")).toBe("field");
  });

  it("truncates to 60 characters", () => {
    const long = "a".repeat(100);
    expect(slugifyFieldKey(long).length).toBeLessThanOrEqual(60);
  });
});
