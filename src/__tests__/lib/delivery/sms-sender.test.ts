import { beforeEach, describe, expect, it, vi } from "vitest";

const mockChannelEndpointFindFirst = vi.hoisted(() => vi.fn());
const mockEnv = vi.hoisted(() => ({
  BLOOIO_DEFAULT_NUMBER: undefined as string | undefined,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    channelEndpoint: { findFirst: mockChannelEndpointFindFirst },
  },
}));

vi.mock("@/lib/env", () => ({
  env: mockEnv,
}));

import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";

describe("getSmsSenderAddress", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv.BLOOIO_DEFAULT_NUMBER = undefined;
  });

  it("returns the dedicated non-shared endpoint for the tenant when present", async () => {
    mockChannelEndpointFindFirst.mockResolvedValueOnce({ address: "+15550001111" });

    const address = await getSmsSenderAddress("tenant-1");

    expect(address).toBe("+15550001111");
    expect(mockChannelEndpointFindFirst).toHaveBeenCalledOnce();
    expect(mockChannelEndpointFindFirst).toHaveBeenCalledWith({
      where: {
        tenantId: "tenant-1",
        channel: "sms",
        active: true,
        isShared: false,
      },
      select: { address: true },
    });
  });

  it("falls back to any active shared switchboard endpoint", async () => {
    mockChannelEndpointFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ address: "+14041000005" });

    const address = await getSmsSenderAddress("tenant-1");

    expect(address).toBe("+14041000005");
    expect(mockChannelEndpointFindFirst).toHaveBeenCalledTimes(2);
    expect(mockChannelEndpointFindFirst).toHaveBeenNthCalledWith(2, {
      where: { channel: "sms", active: true, isShared: true },
      select: { address: true },
    });
  });

  it("falls back to env.BLOOIO_DEFAULT_NUMBER when no endpoints exist", async () => {
    mockEnv.BLOOIO_DEFAULT_NUMBER = "+15550009999";
    mockChannelEndpointFindFirst.mockResolvedValue(null);

    const address = await getSmsSenderAddress("tenant-1");

    expect(address).toBe("+15550009999");
  });

  it("returns null when nothing is configured", async () => {
    mockChannelEndpointFindFirst.mockResolvedValue(null);

    const address = await getSmsSenderAddress("tenant-1");

    expect(address).toBeNull();
  });
});
