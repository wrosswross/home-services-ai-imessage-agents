import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    UPSTASH_REDIS_REST_URL: "https://redis.test",
    UPSTASH_REDIS_REST_TOKEN: "token",
    COALESCE_WINDOW_MS: 1500,
    NODE_ENV: "test",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { drainCoalesceBuffer, type CoalesceInboundPayload } from "@/lib/coalesce-redis";

const FROM = "+14045550101";
const TO = "+14041000005";

function payload(sid: string, body: string, webhookAt?: string): CoalesceInboundPayload {
  return {
    messageSid: sid,
    from: FROM,
    to: TO,
    body,
    attachmentUrls: [],
    isGroup: false,
    groupId: null,
    participants: [],
    receivedAt: "2026-10-27T21:15:44.000Z",
    ...(webhookAt ? { webhookAt } : {}),
  };
}

// Upstash REST: LRANGE returns the buffered JSON strings, DEL returns a count.
function mockRedis(items: CoalesceInboundPayload[]) {
  const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
    const [command] = JSON.parse(init.body) as [string];
    const result = command === "LRANGE" ? items.map((i) => JSON.stringify(i)) : 1;
    return new Response(JSON.stringify({ result }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("drainCoalesceBuffer webhookAt", () => {
  it("keeps the earliest webhook arrival across a merged burst", async () => {
    mockRedis([
      payload("a", "hi", "2026-10-27T21:15:45.300Z"),
      payload("b", "my faucet is leaking", "2026-10-27T21:15:45.100Z"),
      payload("c", "in atlanta", "2026-10-27T21:15:46.000Z"),
    ]);

    const merged = await drainCoalesceBuffer(FROM, TO);

    expect(merged?.body).toBe("hi\nmy faucet is leaking\nin atlanta");
    expect(merged?.coalescedSids).toEqual(["a", "b", "c"]);
    expect(merged?.webhookAt).toBe("2026-10-27T21:15:45.100Z");
  });

  it("passes a single message's webhookAt through", async () => {
    mockRedis([payload("a", "hi", "2026-10-27T21:15:45.300Z")]);

    const merged = await drainCoalesceBuffer(FROM, TO);

    expect(merged?.webhookAt).toBe("2026-10-27T21:15:45.300Z");
  });

  it("leaves webhookAt unset for entries buffered before the field existed", async () => {
    mockRedis([payload("a", "hi"), payload("b", "there")]);

    const merged = await drainCoalesceBuffer(FROM, TO);

    expect(merged).not.toBeNull();
    expect(merged?.webhookAt).toBeUndefined();
  });
});
