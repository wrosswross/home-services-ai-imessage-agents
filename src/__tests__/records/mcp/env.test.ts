import { describe, expect, it } from "vitest";
import { normalizeStytchDomain } from "@/records/lib/mcp/env";

describe("normalizeStytchDomain", () => {
  it("fixes doubled https paste typos", () => {
    expect(normalizeStytchDomain("https:https://example-project-0000.customers.stytch.dev")).toBe(
      "https://example-project-0000.customers.stytch.dev",
    );
  });

  it("strips trailing slash", () => {
    expect(normalizeStytchDomain("https://example.customers.stytch.dev/")).toBe(
      "https://example.customers.stytch.dev",
    );
  });
});

describe("MCP_SCOPES_SUPPORTED", () => {
  it("advertises read and write so connectors consent to both up front", async () => {
    const { MCP_SCOPES_SUPPORTED } = await import("@/records/lib/mcp/env");
    expect(MCP_SCOPES_SUPPORTED).toContain("village:read");
    expect(MCP_SCOPES_SUPPORTED).toContain("village:write");
  });
});
