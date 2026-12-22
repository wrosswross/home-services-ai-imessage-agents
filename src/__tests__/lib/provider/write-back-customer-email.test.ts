import { describe, it, expect, vi, beforeEach } from "vitest";

const mockExecuteRaw = vi.hoisted(() => vi.fn());
const mockActorUpdateMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $executeRaw: mockExecuteRaw,
    actor: { updateMany: mockActorUpdateMany },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/identity/normalize", () => ({
  tryNormalizePhone: (p: string) => (p.startsWith("+") ? p : `+1${p.replace(/\D/g, "")}`),
}));

import { writeBackCustomerEmail } from "@/lib/provider/write-back-customer-email";

describe("writeBackCustomerEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecuteRaw.mockResolvedValue(1);
    mockActorUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("no-ops on invalid email", async () => {
    await writeBackCustomerEmail({
      tenantId: "tenant-A",
      email: "not-an-email",
      customerName: "Bryce",
    });
    expect(mockExecuteRaw).not.toHaveBeenCalled();
    expect(mockActorUpdateMany).not.toHaveBeenCalled();
  });

  it("coalesces CRM email by name and sets actor email when actorId given", async () => {
    await writeBackCustomerEmail({
      tenantId: "tenant-A",
      email: "Blake.rivers45@example.com",
      customerName: "Bryce Tran",
      actorId: "actor-1",
    });

    expect(mockActorUpdateMany).toHaveBeenCalledWith({
      where: { id: "actor-1", email: null },
      data: { email: "blake.rivers45@example.com" },
    });
    expect(mockExecuteRaw).toHaveBeenCalled();
  });
});
