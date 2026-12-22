import { describe, expect, it } from "vitest";
import { stripDuplicateAddressTail } from "@/records/lib/address/strip-duplicate-address-tail";

describe("stripDuplicateAddressTail", () => {
  it("strips a doubled city/state/zip tail", () => {
    expect(
      stripDuplicateAddressTail(
        "100 Birch Drive, Chamblee, GA, 30341, Chamblee, GA, 30341",
        { city: "Chamblee", state: "GA", zip: "30341" },
      ),
    ).toBe("100 Birch Drive");
  });

  it("strips a single composed locality tail", () => {
    expect(
      stripDuplicateAddressTail("12 Cedar Avenue #4B, Brooklyn, NY, 11222", {
        city: "Brooklyn",
        state: "NY",
        zip: "11222",
      }),
    ).toBe("12 Cedar Avenue #4B");
  });

  it("leaves a clean street line untouched", () => {
    expect(
      stripDuplicateAddressTail("100 Birch Drive", {
        city: "Chamblee",
        state: "GA",
        zip: "30341",
      }),
    ).toBe("100 Birch Drive");
  });
});
