import { describe, it, expect } from "vitest";
import { validateLineItemParentChildIntegrity } from "@/records/lib/builders/line-items";

const parentId = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
const childId = "b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22";
const subId = "c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33";

describe("validateLineItemParentChildIntegrity", () => {
  it("accepts a subservice linked to a service parent", () => {
    const message = validateLineItemParentChildIntegrity([
      { id: parentId, type: "service", parentLineItemId: null },
      {
        id: childId,
        type: "subservice",
        referenceId: subId,
        parentLineItemId: parentId,
      },
    ]);
    expect(message).toBeNull();
  });

  it("rejects subservice without parentLineItemId", () => {
    const message = validateLineItemParentChildIntegrity([
      { id: childId, type: "subservice", parentLineItemId: null },
    ]);
    expect(message).toContain("Subservice lines require a parent");
  });

  it("rejects subservice whose parent is not a service line", () => {
    const message = validateLineItemParentChildIntegrity([
      { id: parentId, type: "package", parentLineItemId: null },
      { id: childId, type: "subservice", parentLineItemId: parentId },
    ]);
    expect(message).toContain("Subservice parent must be a service line");
  });

  it("rejects non-subservice lines with a parent", () => {
    const message = validateLineItemParentChildIntegrity([
      { id: parentId, type: "service", parentLineItemId: null },
      { id: childId, type: "addon", parentLineItemId: parentId },
    ]);
    expect(message).toContain("Only subservice lines may have a parent");
  });
});
