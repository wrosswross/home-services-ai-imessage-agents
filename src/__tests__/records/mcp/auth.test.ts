import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const introspectTokenLocal = vi.fn();
const usersGet = vi.fn();

vi.mock("@/records/lib/mcp/stytch-client", () => ({
  getStytchClient: () => ({
    idp: { introspectTokenLocal },
    users: { get: usersGet },
  }),
}));

vi.mock("@/records/lib/mcp/grants", () => ({
  upsertGrantFromToken: vi.fn(async (input: { providerProfileId: string }) => ({
    id: "grant-1",
    providerProfileId: input.providerProfileId,
    revokedAt: null,
  })),
  touchGrantLastUsed: vi.fn(async () => undefined),
}));

const findUniqueProfile = vi.fn();
const findFirstUser = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: (...args: unknown[]) => findUniqueProfile(...args) },
    user: { findFirst: (...args: unknown[]) => findFirstUser(...args) },
  },
}));

describe("verifyMcpAccessToken", () => {
  beforeEach(() => {
    introspectTokenLocal.mockReset();
    usersGet.mockReset();
    findUniqueProfile.mockReset();
    findFirstUser.mockReset();
  });

  it("returns undefined when token is missing", async () => {
    const { verifyMcpAccessToken } = await import("@/records/lib/mcp/auth");
    await expect(verifyMcpAccessToken(new Request("http://x"))).resolves.toBeUndefined();
  });

  it("returns undefined for expired/invalid tokens", async () => {
    introspectTokenLocal.mockRejectedValue(new Error("expired"));
    const { verifyMcpAccessToken } = await import("@/records/lib/mcp/auth");
    await expect(verifyMcpAccessToken(new Request("http://x"), "bad")).resolves.toBeUndefined();
  });

  it("returns auth info for a valid token", async () => {
    introspectTokenLocal.mockResolvedValue({
      subject: "user-test-1",
      audience: "client-a",
      scope: "openid village:read",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    });
    const { verifyMcpAccessToken } = await import("@/records/lib/mcp/auth");
    const info = await verifyMcpAccessToken(new Request("http://x"), "good");
    expect(info?.clientId).toBe("client-a");
    expect(info?.scopes).toContain("village:read");
  });
});

describe("audienceMatchesResource", () => {
  const prodRequest = "https://village.example.com/api/mcp/mcp";

  beforeEach(() => {
    vi.stubEnv("MCP_RESOURCE_URL", "https://village.example.com/api/mcp");
    vi.stubEnv("MCP_REQUIRE_RESOURCE_AUDIENCE", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("accepts the Village MCP resource with or without trailing slash", async () => {
    const { audienceMatchesResource } = await import("@/records/lib/mcp/auth");
    expect(
      audienceMatchesResource(["project-live-1", "https://village.example.com/api/mcp"], prodRequest),
    ).toBe(true);
    expect(audienceMatchesResource("https://village.example.com/api/mcp/", prodRequest)).toBe(true);
    expect(audienceMatchesResource("https://village.example.com/api/mcp/mcp", prodRequest)).toBe(
      true,
    );
  });

  it("accepts the intake connector resource too", async () => {
    const { audienceMatchesResource } = await import("@/records/lib/mcp/auth");
    expect(
      audienceMatchesResource(
        "https://village.example.com/api/mcp-intake",
        "https://village.example.com/api/mcp-intake/mcp",
      ),
    ).toBe(true);
    expect(
      audienceMatchesResource("https://village.example.com/api/mcp-intake/mcp", prodRequest),
    ).toBe(true);
  });

  it("rejects a token minted for another resource server", async () => {
    const { audienceMatchesResource } = await import("@/records/lib/mcp/auth");
    expect(
      audienceMatchesResource(["project-live-1", "https://evil.example/api/mcp"], prodRequest),
    ).toBe(false);
    expect(audienceMatchesResource("https://village.example.com/api/other", prodRequest)).toBe(false);
  });

  it("allows project-only audiences unless strict mode is on", async () => {
    const { audienceMatchesResource } = await import("@/records/lib/mcp/auth");
    expect(audienceMatchesResource("project-live-1", prodRequest)).toBe(true);
    vi.stubEnv("MCP_REQUIRE_RESOURCE_AUDIENCE", "true");
    expect(audienceMatchesResource("project-live-1", prodRequest)).toBe(false);
    expect(audienceMatchesResource(undefined, prodRequest)).toBe(false);
  });

  it("uses the request origin for localhost", async () => {
    const { audienceMatchesResource } = await import("@/records/lib/mcp/auth");
    expect(
      audienceMatchesResource("http://localhost:3000/api/mcp", "http://localhost:3000/api/mcp/mcp"),
    ).toBe(true);
  });

  it("verifyMcpAccessToken returns undefined for a foreign audience", async () => {
    introspectTokenLocal.mockResolvedValue({
      subject: "user-test-1",
      audience: ["project-live-1", "https://evil.example/api/mcp"],
      scope: "village:read",
    });
    const { verifyMcpAccessToken } = await import("@/records/lib/mcp/auth");
    await expect(verifyMcpAccessToken(new Request(prodRequest), "t")).resolves.toBeUndefined();
  });
});

describe("buildMcpContextFromAuthInfo provider scoping", () => {
  beforeEach(() => {
    usersGet.mockReset();
    findUniqueProfile.mockReset();
    findFirstUser.mockReset();
  });

  it("never resolves provider B when token maps to provider A", async () => {
    usersGet.mockResolvedValue({
      user: { external_id: "supabase-user-a", emails: [] },
    });
    findUniqueProfile.mockResolvedValue({
      id: "profile-a",
      userId: "supabase-user-a",
    });

    const { buildMcpContextFromAuthInfo } = await import("@/records/lib/mcp/auth");
    const ctx = await buildMcpContextFromAuthInfo({
      token: "t",
      clientId: "c",
      scopes: ["village:read"],
      extra: { subject: "stytch-user-a" },
    });

    expect(ctx?.providerProfileId).toBe("profile-a");
    expect(ctx?.userId).toBe("supabase-user-a");
    expect(findUniqueProfile).toHaveBeenCalledWith({
      where: { userId: "supabase-user-a" },
    });
  });

  it("does not resolve an account from a matching email without external_id", async () => {
    usersGet.mockResolvedValue({
      user: { external_id: null, emails: [{ email: "owner@example.com" }] },
    });
    findFirstUser.mockResolvedValue({ id: "supabase-user-a" });

    const { buildMcpContextFromAuthInfo } = await import("@/records/lib/mcp/auth");
    const ctx = await buildMcpContextFromAuthInfo({
      token: "t",
      clientId: "c",
      scopes: ["village:read"],
      extra: { subject: "stytch-user-x" },
    });

    expect(ctx).toBeNull();
    expect(findFirstUser).not.toHaveBeenCalled();
  });
});
