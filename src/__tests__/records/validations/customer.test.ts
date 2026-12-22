import { describe, it, expect } from "vitest";
import { createCustomerSchema, updateCustomerSchema } from "@/records/lib/validations/customer";

describe("createCustomerSchema", () => {
  it("accepts a minimal customer (name only)", () => {
    expect(createCustomerSchema.safeParse({ name: "Jane Doe" }).success).toBe(true);
  });

  it("rejects an empty name", () => {
    expect(createCustomerSchema.safeParse({ name: "" }).success).toBe(false);
  });

  it("rejects a missing name", () => {
    expect(createCustomerSchema.safeParse({ email: "jane@example.com" }).success).toBe(false);
  });

  it("accepts all optional contact fields", () => {
    const result = createCustomerSchema.safeParse({
      name: "Jane Doe",
      email: "jane@example.com",
      phone: "+15551234567",
      addressLine1: "123 Main St",
      city: "Athens",
      state: "GA",
      zip: "30601",
      notes: "Prefers morning visits",
    });
    expect(result.success).toBe(true);
  });

  it("allows null contact fields", () => {
    const result = createCustomerSchema.safeParse({
      name: "Jane Doe",
      email: null,
      phone: null,
      addressLine1: null,
    });
    expect(result.success).toBe(true);
  });

  it("rejects an invalid email", () => {
    const result = createCustomerSchema.safeParse({ name: "Jane", email: "not-an-email" });
    expect(result.success).toBe(false);
  });

  it("rejects notes over 1000 characters", () => {
    const result = createCustomerSchema.safeParse({
      name: "Jane",
      notes: "x".repeat(1001),
    });
    expect(result.success).toBe(false);
  });

  it("accepts verified coordinates as a pair", () => {
    expect(
      createCustomerSchema.safeParse({
        name: "Jane",
        latitude: 33.9519,
        longitude: -83.3576,
      }).success,
    ).toBe(true);
  });

  it("rejects partial or sentinel coordinates", () => {
    expect(createCustomerSchema.safeParse({ name: "Jane", latitude: 33.9 }).success).toBe(false);
    expect(
      createCustomerSchema.safeParse({ name: "Jane", latitude: 0, longitude: 0 }).success,
    ).toBe(false);
  });
});

describe("updateCustomerSchema", () => {
  it("accepts an empty partial update", () => {
    expect(updateCustomerSchema.safeParse({}).success).toBe(true);
  });

  it("accepts updating just the email", () => {
    expect(updateCustomerSchema.safeParse({ email: "new@example.com" }).success).toBe(true);
  });

  it("rejects clearing the name to an empty string", () => {
    expect(updateCustomerSchema.safeParse({ name: "" }).success).toBe(false);
  });
});
