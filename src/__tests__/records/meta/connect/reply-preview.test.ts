// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { signedCommsFetch } = vi.hoisted(() => ({ signedCommsFetch: vi.fn() }));
vi.mock("@/records/lib/comms/server", () => ({ signedCommsFetch }));

import {
  FIRST_REPLY_PREVIEW_COMMS_PATH,
  fetchFirstReplyPreview,
} from "@/records/lib/meta/connect/reply-preview";

describe("fetchFirstReplyPreview", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks comms to render the reply with its own composer", async () => {
    signedCommsFetch.mockResolvedValue(
      new Response(JSON.stringify({ texts: ["Hi there, it's Ridgeline."] })),
    );
    const out = await fetchFirstReplyPreview({
      providerProfileId: "prof1",
      services: ["house wash"],
      addressLine1: "9 Pine Ct",
    });
    expect(out).toEqual(["Hi there, it's Ridgeline."]);
    const [tenant, path, init] = signedCommsFetch.mock.calls[0]!;
    expect(tenant).toBe("prof1");
    expect(path).toBe(FIRST_REPLY_PREVIEW_COMMS_PATH);
    expect(JSON.parse(init.body)).toEqual({ services: ["house wash"], addressLine1: "9 Pine Ct" });
  });

  it("shows nothing when comms is down or not deployed yet", async () => {
    signedCommsFetch.mockResolvedValue(new Response("nope", { status: 404 }));
    expect(
      await fetchFirstReplyPreview({ providerProfileId: "p", services: [], addressLine1: null }),
    ).toBeNull();
    signedCommsFetch.mockRejectedValue(new Error("not configured"));
    expect(
      await fetchFirstReplyPreview({ providerProfileId: "p", services: [], addressLine1: null }),
    ).toBeNull();
  });
});
