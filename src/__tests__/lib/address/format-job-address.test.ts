import { describe, expect, it } from "vitest";
import { formatJobAddress } from "@/lib/address/format-job-address";

describe("formatJobAddress", () => {
  it("prints once when line1 already contains city/state/zip", () => {
    expect(
      formatJobAddress({
        line1: "123 Oak St, Athens, GA 30605, USA",
        city: "Athens",
        state: "GA",
        zip: "30605",
      }),
    ).toBe("123 Oak St, Athens, GA 30605");
  });

  it("leaves a bare street unchanged and appends structured parts", () => {
    expect(
      formatJobAddress({
        line1: "123 Oak St",
        city: "Athens",
        state: "GA",
        zip: "30605",
      }),
    ).toBe("123 Oak St, Athens, GA 30605");
  });

  it("avoids dangling commas when city or zip is missing", () => {
    expect(
      formatJobAddress({
        line1: "55 Pine Ave",
        city: "",
        state: "GA",
        zip: "30605",
      }),
    ).toBe("55 Pine Ave, GA 30605");

    expect(
      formatJobAddress({
        line1: "55 Pine Ave",
        city: "Athens",
        state: "GA",
        zip: null,
      }),
    ).toBe("55 Pine Ave, Athens, GA");
  });
});
