import { describe, expect, it } from "vitest";
import {
  formatJobAddress,
  splitFreeTextAddress,
} from "@/records/lib/address/format-job-address";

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

    expect(
      formatJobAddress({
        line1: "55 Pine Ave",
        city: null,
        state: null,
        zip: null,
      }),
    ).toBe("55 Pine Ave");
  });

  it("includes line2 when present and not already in line1", () => {
    expect(
      formatJobAddress({
        line1: "100 Elm St",
        line2: "Apt 4B",
        city: "Houston",
        state: "TX",
        zip: "77001",
      }),
    ).toBe("100 Elm St, Apt 4B, Houston, TX 77001");
  });

  it("deduplicates comma-separated state/zip tails", () => {
    expect(
      formatJobAddress({
        line1: "456 Oak Ave, Austin, TX, 78702",
        city: "Austin",
        state: "TX",
        zip: "78702",
      }),
    ).toBe("456 Oak Ave, Austin, TX 78702");
  });
});

describe("splitFreeTextAddress", () => {
  it("splits a Google-style formatted address into structured parts", () => {
    expect(splitFreeTextAddress("123 Oak St, Athens, GA 30605, USA")).toEqual({
      line1: "123 Oak St",
      city: "Athens",
      state: "GA",
      zip: "30605",
    });
  });

  it("keeps a bare street as line1 only", () => {
    expect(splitFreeTextAddress("55 Pine Ave")).toEqual({ line1: "55 Pine Ave" });
  });
});
