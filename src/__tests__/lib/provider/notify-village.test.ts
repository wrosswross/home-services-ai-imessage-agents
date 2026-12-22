import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFetch = vi.fn();

vi.mock("@/lib/env", () => ({
  env: {
    VILLAGE_APP_URL: "https://village.test",
    COMMS_INTERNAL_SECRET: "0123456789abcdef0123456789abcdef",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  notifyVillage,
  shouldPushInboundToProvider,
  villageNotifyConfigured,
} from "@/lib/provider/notify-village";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue({ ok: true });
});

describe("notifyVillage", () => {
  it("POSTs a signed payload to Village", async () => {
    await notifyVillage({
      tenantId: "11111111-1111-4111-8111-111111111111",
      type: "message_received",
      title: "New message",
      body: "Ada: hi",
      data: { conversation_id: "c1" },
    });

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toBe("https://village.test/api/internal/comms/notifications");
    expect(init).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({
        "content-type": "application/json",
        "x-village-tenant-id": "11111111-1111-4111-8111-111111111111",
      }),
    });
  });

  it("skips the house tenant", async () => {
    await notifyVillage({
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      type: "message_received",
      title: "New message",
      body: "hi",
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe("villageNotifyConfigured", () => {
  it("is true when secret and VILLAGE_APP_URL are set", () => {
    expect(villageNotifyConfigured()).toBe(true);
  });
});

describe("shouldPushInboundToProvider", () => {
  it("pushes customer and crew modes, not provider_dm or house", () => {
    expect(shouldPushInboundToProvider("customer_group", "t1")).toBe(true);
    expect(shouldPushInboundToProvider("provider_dm", "t1")).toBe(false);
    expect(shouldPushInboundToProvider("customer_group", VILLAGE_HOUSE_TENANT_ID)).toBe(false);
  });
});
