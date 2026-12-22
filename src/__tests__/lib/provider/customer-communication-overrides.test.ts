import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockUpsert = vi.hoisted(() => vi.fn());
const mockDeleteMany = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    customerCommunicationOverride: {
      findUnique: mockFindUnique,
      upsert: mockUpsert,
      deleteMany: mockDeleteMany,
    },
  },
}));

import {
  isCustomerCommunicationEnabledForCustomer,
  isCustomerCommunicationEnabledForBooking,
  setCustomerCommunicationOverride,
} from "@/lib/provider/customer-communication-overrides";

const TENANT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const CUSTOMER_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUnique.mockResolvedValue(null);
  mockQueryRaw.mockResolvedValue([{ customer_id: CUSTOMER_ID }]);
});

describe("customer communication overrides", () => {
  it("reads an override with tenant and customer isolation", async () => {
    mockFindUnique.mockResolvedValue({ enabled: false });

    const enabled = await isCustomerCommunicationEnabledForCustomer({
      tenantId: TENANT_ID,
      customerId: CUSTOMER_ID,
      channelPolicy: {},
      controlId: "appointmentConfirmations24h",
    });

    expect(enabled).toBe(false);
    expect(mockFindUnique).toHaveBeenCalledWith({
      where: {
        tenantId_customerId_controlId: {
          tenantId: TENANT_ID,
          customerId: CUSTOMER_ID,
          controlId: "appointmentConfirmations24h",
        },
      },
      select: { enabled: true },
    });
  });

  it("deletes the row when restoring inherited behavior", async () => {
    await setCustomerCommunicationOverride({
      tenantId: TENANT_ID,
      customerId: CUSTOMER_ID,
      controlId: "reviewRequests",
      enabled: null,
    });

    expect(mockDeleteMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        customerId: CUSTOMER_ID,
        controlId: "reviewRequests",
      },
    });
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("resolves booking identity within the signed tenant boundary", async () => {
    mockFindUnique.mockResolvedValue({ enabled: false });

    const enabled = await isCustomerCommunicationEnabledForBooking({
      tenantId: TENANT_ID,
      bookingId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      channelPolicy: {},
      controlId: "statusUpdates",
    });

    expect(enabled).toBe(false);
    expect(mockQueryRaw).toHaveBeenCalledOnce();
    expect(mockFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId_customerId_controlId: {
            tenantId: TENANT_ID,
            customerId: CUSTOMER_ID,
            controlId: "statusUpdates",
          },
        },
      }),
    );
  });
});
