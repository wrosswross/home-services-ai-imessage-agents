import { describe, expect, it } from "vitest";
import { createCustomerSchema, updateCustomerSchema } from "@/records/lib/validations/customer";

describe("customer coordinate validation", () => {
  it("allows contacts without an address", () => {
    expect(createCustomerSchema.safeParse({ name: "Pat Lee" }).success).toBe(true);
  });

  // Shipped rule (src/lib/validations/customer.ts validCoordinatePair): an
  // address may be saved without coordinates, but a half pair or 0,0 is
  // rejected. Requiring coordinates for every address would block typed
  // addresses (CSV import, connected AI apps); quote send enforces them instead.
  it("accepts an address with or without a verified coordinate pair", () => {
    const address = {
      name: "Pat Lee",
      addressLine1: "123 Main St",
      city: "Austin",
      state: "TX",
      zip: "78701",
    };
    expect(createCustomerSchema.safeParse(address).success).toBe(true);
    expect(
      createCustomerSchema.safeParse({ ...address, latitude: 30.2672, longitude: -97.7431 })
        .success,
    ).toBe(true);
  });

  it("rejects a half coordinate pair or 0,0", () => {
    expect(createCustomerSchema.safeParse({ name: "Pat Lee", latitude: 30.2672 }).success).toBe(
      false,
    );
    expect(
      createCustomerSchema.safeParse({ name: "Pat Lee", latitude: 0, longitude: 0 }).success,
    ).toBe(false);
    expect(updateCustomerSchema.safeParse({ longitude: -97.7431 }).success).toBe(false);
    expect(updateCustomerSchema.safeParse({ notes: "Gate code 1234" }).success).toBe(true);
  });
});
