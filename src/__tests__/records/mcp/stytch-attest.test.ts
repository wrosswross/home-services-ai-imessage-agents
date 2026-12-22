import { beforeEach, describe, expect, it, vi } from "vitest";

const attest = vi.fn();
const usersUpdate = vi.fn();

vi.mock("@/records/lib/mcp/stytch-client", () => ({
  getStytchClient: () => ({
    sessions: { attest },
    users: { update: usersUpdate },
  }),
}));

vi.mock("@/records/lib/mcp/env", () => ({
  getStytchTrustedAuthProfileId: () => "profile-1",
}));

describe("attestSupabaseAccessToken", () => {
  beforeEach(() => {
    attest.mockReset();
    usersUpdate.mockReset();
  });

  it("pins external_id to the Supabase user when it is missing", async () => {
    attest.mockResolvedValue({
      user_id: "stytch-user-1",
      session_token: "st",
      session_jwt: "jwt",
      user: { user_id: "stytch-user-1", external_id: null },
    });
    const { attestSupabaseAccessToken } = await import("@/records/lib/mcp/stytch-attest");
    await attestSupabaseAccessToken("supabase-jwt", "supabase-user-1");
    expect(usersUpdate).toHaveBeenCalledWith({
      user_id: "stytch-user-1",
      external_id: "supabase-user-1",
    });
  });

  it("skips the update when external_id already matches", async () => {
    attest.mockResolvedValue({
      user_id: "stytch-user-1",
      session_token: "st",
      session_jwt: "jwt",
      user: { user_id: "stytch-user-1", external_id: "supabase-user-1" },
    });
    const { attestSupabaseAccessToken } = await import("@/records/lib/mcp/stytch-attest");
    await attestSupabaseAccessToken("supabase-jwt", "supabase-user-1");
    expect(usersUpdate).not.toHaveBeenCalled();
  });
});
