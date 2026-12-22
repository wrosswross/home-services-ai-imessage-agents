import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockActorFindUnique,
  mockConversationFindFirst,
  mockFindTenantCustomerPhones,
  mockFindTenantCustomerEmails,
  mockIsSmsSuppressed,
} = vi.hoisted(() => ({
  mockActorFindUnique: vi.fn(),
  mockConversationFindFirst: vi.fn(),
  mockFindTenantCustomerPhones: vi.fn(),
  mockFindTenantCustomerEmails: vi.fn(),
  mockIsSmsSuppressed: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: mockActorFindUnique },
    conversation: { findFirst: mockConversationFindFirst },
  },
}));

vi.mock("@/lib/provider/provider-data", () => ({
  findTenantCustomerPhones: mockFindTenantCustomerPhones,
  findTenantCustomerEmails: mockFindTenantCustomerEmails,
}));

vi.mock("@/lib/suppression/sms", () => ({
  isSmsSuppressed: mockIsSmsSuppressed,
}));

import { getCustomerReachability } from "@/lib/memory/reachability";

const TENANT = "tenant-001";
const CUSTOMER = "actor-customer-001";

/** Helper: make conversation.findFirst return a thread only for a given channel. */
function conversationFor(channel: "sms" | "email", id: string) {
  return (args: { where: { channels: { has: string } } }) => {
    if (args.where.channels.has === channel) return Promise.resolve({ id });
    return Promise.resolve(null);
  };
}

describe("getCustomerReachability (known-contacts policy)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // Defaults: nothing on file, nothing suppressed, no threads.
    mockActorFindUnique.mockResolvedValue({ email: null, phoneE164: null, linkedUserId: null });
    mockConversationFindFirst.mockResolvedValue(null);
    mockFindTenantCustomerPhones.mockResolvedValue([]);
    mockFindTenantCustomerEmails.mockResolvedValue([]);
    mockIsSmsSuppressed.mockResolvedValue(false);
  });

  it("SMS reachable via an existing SMS conversation (preferred path)", async () => {
    mockActorFindUnique.mockResolvedValue({
      email: null,
      phoneE164: "+14045550199",
      linkedUserId: null,
    });
    mockConversationFindFirst.mockImplementation(conversationFor("sms", "conv-sms-1"));

    const result = await getCustomerReachability(TENANT, CUSTOMER);

    expect(result.canSms).toBe(true);
    expect(result.channels).toEqual(["sms"]);
    expect(result.smsConversationId).toBe("conv-sms-1");
    expect(result.smsPhoneE164).toBe("+14045550199");
    expect(result.smsBlockedReason).toBeNull();
  });

  it("SMS reachable via a phone on the Actor even without any prior thread", async () => {
    mockActorFindUnique.mockResolvedValue({
      email: null,
      phoneE164: "+14045550199",
      linkedUserId: null,
    });
    mockConversationFindFirst.mockResolvedValue(null);

    const result = await getCustomerReachability(TENANT, CUSTOMER);

    expect(result.canSms).toBe(true);
    expect(result.channels).toEqual(["sms"]);
    expect(result.smsConversationId).toBeNull();
    expect(result.smsPhoneE164).toBe("+14045550199");
  });

  it("SMS reachable via a tenant phone on file when the Actor has no phone", async () => {
    mockActorFindUnique.mockResolvedValue({
      email: null,
      phoneE164: null,
      linkedUserId: "user-1",
    });
    mockFindTenantCustomerPhones.mockResolvedValue(["404-555-0142"]);

    const result = await getCustomerReachability(TENANT, CUSTOMER);

    expect(result.canSms).toBe(true);
    expect(result.smsPhoneE164).toBe("+14045550142");
    expect(mockFindTenantCustomerPhones).toHaveBeenCalledWith(TENANT, {
      linkedUserId: "user-1",
      email: null,
    });
  });

  it("SMS NOT reachable when the resolved number is suppressed", async () => {
    mockActorFindUnique.mockResolvedValue({
      email: null,
      phoneE164: "+14045550199",
      linkedUserId: null,
    });
    mockConversationFindFirst.mockImplementation(conversationFor("sms", "conv-sms-1"));
    mockIsSmsSuppressed.mockResolvedValue(true);

    const result = await getCustomerReachability(TENANT, CUSTOMER);

    expect(result.canSms).toBe(false);
    expect(result.channels).toEqual([]);
    expect(result.smsBlockedReason).toBe("suppressed");
    expect(result.smsPhoneE164).toBeNull();
    // Even with a live thread, suppression wins.
    expect(mockIsSmsSuppressed).toHaveBeenCalledWith("+14045550199");
  });

  it("SMS NOT reachable when there is no phone anywhere on file", async () => {
    mockActorFindUnique.mockResolvedValue({ email: null, phoneE164: null, linkedUserId: null });
    mockFindTenantCustomerPhones.mockResolvedValue([]);

    const result = await getCustomerReachability(TENANT, CUSTOMER);

    expect(result.canSms).toBe(false);
    expect(result.channels).toEqual([]);
    expect(result.smsBlockedReason).toBe("no_phone");
    expect(result.smsPhoneE164).toBeNull();
    expect(mockIsSmsSuppressed).not.toHaveBeenCalled();
  });

  it("email reachable when an email is on the Actor", async () => {
    mockActorFindUnique.mockResolvedValue({
      email: "karen@example.com",
      phoneE164: null,
      linkedUserId: null,
    });

    const result = await getCustomerReachability(TENANT, CUSTOMER);

    expect(result.canEmail).toBe(true);
    expect(result.canSms).toBe(false);
    expect(result.channels).toEqual(["email"]);
    expect(mockFindTenantCustomerEmails).not.toHaveBeenCalled();
  });

  it("email reachable via tenant quote/CRM email when Actor has none", async () => {
    mockActorFindUnique.mockResolvedValue({
      email: null,
      phoneE164: "+14045550199",
      linkedUserId: null,
    });
    mockFindTenantCustomerEmails.mockResolvedValue(["bryce@example.com"]);

    const result = await getCustomerReachability(TENANT, CUSTOMER);

    expect(result.canEmail).toBe(true);
    expect(result.channels).toContain("email");
    expect(mockFindTenantCustomerEmails).toHaveBeenCalledWith(TENANT, {
      linkedUserId: null,
      phone: "+14045550199",
    });
  });

  it("returns both channels with SMS first when both are available", async () => {
    mockActorFindUnique.mockResolvedValue({
      email: "karen@example.com",
      phoneE164: "+14045550199",
      linkedUserId: null,
    });
    mockConversationFindFirst.mockImplementation((args: { where: { channels: { has: string } } }) => {
      if (args.where.channels.has === "sms") return Promise.resolve({ id: "conv-sms-2" });
      if (args.where.channels.has === "email") return Promise.resolve({ id: "conv-email-1" });
      return Promise.resolve(null);
    });

    const result = await getCustomerReachability(TENANT, CUSTOMER);

    expect(result.channels).toEqual(["sms", "email"]);
    expect(result.smsConversationId).toBe("conv-sms-2");
    expect(result.emailConversationId).toBe("conv-email-1");
  });

  it("returns empty channels when the actor is not found", async () => {
    mockActorFindUnique.mockResolvedValue(null);

    const result = await getCustomerReachability(TENANT, CUSTOMER);

    expect(result.canSms).toBe(false);
    expect(result.canEmail).toBe(false);
    expect(result.channels).toEqual([]);
    expect(result.smsBlockedReason).toBe("no_phone");
  });
});
