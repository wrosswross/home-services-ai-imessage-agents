import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const plan = vi.fn();
const apply = vi.fn();
const status = vi.fn();
const idem = new Map<string, unknown>();

vi.mock("@/records/lib/booking-page/changes", () => ({
  BOOKING_PAGE_CHANGE_KINDS: ["services", "hours", "area", "text"],
  isBookingPageChangeKind: (v: unknown) =>
    ["services", "hours", "area", "text"].includes(v as string),
  planBookingPageChange: (...a: unknown[]) => plan(...a),
  applyBookingPageChange: (...a: unknown[]) => apply(...a),
}));
vi.mock("@/records/lib/booking-page/status", () => ({
  getBookingPageStatus: (...a: unknown[]) => status(...a),
}));
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    mcpIdempotencyKey: {
      // Mirrors the unique index: a second create for the same key fails.
      create: async ({ data }: { data: { key: string; result: unknown } }) => {
        if (idem.has(data.key)) throw { code: "P2002" };
        idem.set(data.key, data.result);
      },
      findUnique: async ({
        where,
      }: {
        where: { providerProfileId_toolName_key: { key: string } };
      }) => {
        const key = where.providerProfileId_toolName_key.key;
        return idem.has(key) ? { result: idem.get(key) } : null;
      },
      update: async ({
        where,
        data,
      }: {
        where: { providerProfileId_toolName_key: { key: string } };
        data: { result: unknown };
      }) => {
        idem.set(where.providerProfileId_toolName_key.key, data.result);
      },
      delete: async ({ where }: { where: { providerProfileId_toolName_key: { key: string } } }) => {
        idem.delete(where.providerProfileId_toolName_key.key);
      },
    },
  },
}));

import {
  confirmPageUpdate,
  getBookingPageStatusTool,
  preparePageChange,
} from "@/records/lib/mcp/tools/booking-page";
import { issuePageChangeToken } from "@/records/lib/mcp/page-change-confirmation";
import { registerBookingPageTools } from "@/records/lib/mcp/register-booking-page-tools";

const ctx = (providerProfileId = "profile-a", scopes = ["village:read", "village:write"]) => ({
  providerProfileId,
  userId: "user-a",
  stytchUserId: "stytch-a",
  scopes,
  grantId: null,
  clientId: null,
});

const payload = (res: { content: { text: string }[] }) => JSON.parse(res.content[0]!.text);

const LINES = ["Add Driveway wash, $150 flat"];
const CHANGE = [{ action: "add", name: "Driveway wash", priceCents: 15000 }];

beforeAll(() => {
  process.env.MCP_CONFIRM_SECRET = "test-confirm-secret-0123456789abcdef";
  process.env.BLOOIO_PHONE_NUMBER = "+14045550123";
});
afterAll(() => {
  delete process.env.MCP_CONFIRM_SECRET;
  delete process.env.BLOOIO_PHONE_NUMBER;
});

beforeEach(() => {
  vi.clearAllMocks();
  idem.clear();
  plan.mockResolvedValue({ ok: true, lines: LINES, noChange: false });
  apply.mockResolvedValue({ ok: true, lines: LINES, noChange: false });
  status.mockResolvedValue({
    bookingPageUrl: "https://village.example.com/s/ace",
    published: true,
    items: [{ item: "logo", label: "Logo", done: false, detail: "not set" }],
    missing: ["logo"],
  });
});

describe("booking page tools from Claude", () => {
  it("previews a change and returns a token without saving", async () => {
    const res = payload(await preparePageChange(ctx(), "services", CHANGE));
    expect(res.changes).toEqual(LINES);
    expect(res.confirmationToken).toEqual(expect.any(String));
    expect(res.summary).toContain("Nothing has changed yet");
    expect(plan).toHaveBeenCalledWith("profile-a", { kind: "services", input: CHANGE });
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses edits on a read-only connection", async () => {
    const res = await preparePageChange(ctx("profile-a", ["village:read"]), "text", {
      headline: "Hi",
    });
    expect("isError" in res && res.isError).toBe(true);
    const confirm = await confirmPageUpdate(ctx("profile-a", ["village:read"]), {
      confirmationToken: "x".repeat(40),
    });
    expect("isError" in confirm && confirm.isError).toBe(true);
    expect(plan).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("saves exactly the previewed change once", async () => {
    const { confirmationToken } = payload(await preparePageChange(ctx(), "services", CHANGE));
    const first = payload(await confirmPageUpdate(ctx(), { confirmationToken }));
    expect(first.saved).toEqual(LINES);
    expect(apply).toHaveBeenCalledWith("profile-a", { kind: "services", input: CHANGE });

    // A retried confirm replays the first result instead of saving again.
    const again = payload(await confirmPageUpdate(ctx(), { confirmationToken }));
    expect(again.replayed).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("lets only one of two concurrent confirms save", async () => {
    const { confirmationToken } = payload(await preparePageChange(ctx(), "services", CHANGE));
    let release: () => void = () => {};
    apply.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, lines: LINES, noChange: false });
        }),
    );
    const first = confirmPageUpdate(ctx(), { confirmationToken });
    // Let the first call reserve its key and reach apply.
    await new Promise((r) => setTimeout(r, 0));
    const second = payload(await confirmPageUpdate(ctx(), { confirmationToken }));
    expect(second.summary).toContain("already running");
    release();
    expect(payload(await first).saved).toEqual(LINES);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("rejects a token issued for another business", async () => {
    const { confirmationToken } = payload(
      await preparePageChange(ctx("profile-b"), "services", CHANGE),
    );
    const res = await confirmPageUpdate(ctx("profile-a"), { confirmationToken });
    expect("isError" in res && res.isError).toBe(true);
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses when the page changed since the preview", async () => {
    const { confirmationToken } = payload(await preparePageChange(ctx(), "services", CHANGE));
    plan.mockResolvedValue({ ok: true, lines: ["Something else"], noChange: false });
    const res = payload(await confirmPageUpdate(ctx(), { confirmationToken }));
    expect(res.summary).toContain("changed since the preview");
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses an expired or tampered token", async () => {
    const { token } = issuePageChangeToken(
      { providerProfileId: "profile-a", kind: "text", change: { headline: "x" }, lines: LINES },
      Date.now() - 11 * 60 * 1000,
    );
    const expired = payload(await confirmPageUpdate(ctx(), { confirmationToken: token }));
    expect(expired.summary).toContain("expired");

    const [body, sig] = token.split(".");
    const tampered = payload(
      await confirmPageUpdate(ctx(), { confirmationToken: `${body}x.${sig}` }),
    );
    expect(tampered.summary).toContain("isn't valid");
    expect(apply).not.toHaveBeenCalled();
  });

  it("does not issue a token when nothing would change", async () => {
    plan.mockResolvedValue({ ok: true, lines: ["Your hours already match this."], noChange: true });
    const res = payload(await preparePageChange(ctx(), "hours", []));
    expect(res.confirmationToken).toBeUndefined();
  });

  it("says what's missing and how to add a logo without fetching any URL", async () => {
    const res = payload(await getBookingPageStatusTool(ctx()));
    expect(res.missing).toEqual(["logo"]);
    expect(res.logo).toContain("https://village.example.com/profile/basic-info");
    expect(res.logo).toContain("(404) 555-0123");
    expect(status).toHaveBeenCalledWith("profile-a");
  });

  it("registers the tools with directory annotations and a destructive save", () => {
    const tools: {
      name: string;
      config: { title?: string; annotations?: Record<string, unknown> };
    }[] = [];
    const server = {
      registerTool: (name: string, config: never) => tools.push({ name, config }),
    } as unknown as McpServer;
    registerBookingPageTools(server, async () => ({ content: [] }));
    expect(tools.map((t) => t.name)).toEqual([
      "get_booking_page_status",
      "update_services",
      "update_hours",
      "update_service_area",
      "update_page_text",
      "confirm_page_update",
    ]);
    for (const t of tools) {
      expect(t.config.annotations?.title).toBe(t.config.title);
      expect(JSON.stringify(t.config)).not.toContain("—");
    }
    const save = tools.find((t) => t.name === "confirm_page_update");
    expect(save?.config.annotations?.destructiveHint).toBe(true);
    for (const name of [
      "update_services",
      "update_hours",
      "update_service_area",
      "update_page_text",
    ]) {
      expect(tools.find((t) => t.name === name)?.config.annotations?.readOnlyHint).toBe(true);
    }
  });
});
