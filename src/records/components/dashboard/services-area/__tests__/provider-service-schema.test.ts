import { describe, it, expect } from "vitest";
import { updateProviderServiceSchema } from "@/records/lib/validations/provider-service";

describe("updateProviderServiceSchema isActive", () => {
  it("accepts isActive: false (hide)", () => {
    const parsed = updateProviderServiceSchema.safeParse({ isActive: false });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.isActive).toBe(false);
  });

  it("accepts isActive: true (show)", () => {
    const parsed = updateProviderServiceSchema.safeParse({ isActive: true });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.isActive).toBe(true);
  });

  it("treats isActive as optional", () => {
    const parsed = updateProviderServiceSchema.safeParse({ name: "Mowing" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.isActive).toBeUndefined();
  });

  it("rejects a non-boolean isActive", () => {
    const parsed = updateProviderServiceSchema.safeParse({ isActive: "yes" });
    expect(parsed.success).toBe(false);
  });
});
