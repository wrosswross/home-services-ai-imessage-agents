import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSuppressionFindFirst = vi.hoisted(() => vi.fn());
const mockSuppressionUpsert = vi.hoisted(() => vi.fn());
const mockSuppressionUpdateMany = vi.hoisted(() => vi.fn());
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    suppression: {
      findFirst: mockSuppressionFindFirst,
      upsert: mockSuppressionUpsert,
      updateMany: mockSuppressionUpdateMany,
    },
    actor: { findFirst: mockActorFindFirst },
    conversation: { findFirst: mockConversationFindFirst },
  },
}));

import {
  isSmsSuppressed,
  suppressSms,
  allowSms,
  matchOptOutKeyword,
  matchOptInKeyword,
  lookupActorKindByPhone,
  isCustomerLikeActorKind,
  isGroupSmsSilenced,
  classifySmsRecipient,
  gateOutboundSmsSend,
  clearGroupSilenceCache,
} from "@/lib/suppression/sms";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";

describe("matchOptOutKeyword", () => {
  it.each(["STOP", "stop", "Stop", "UNSUBSCRIBE", "unsubscribe"])(
    "matches standalone keyword %s",
    (kw) => {
      expect(matchOptOutKeyword(kw)).toBe(kw.toUpperCase());
    },
  );

  it("matches with surrounding whitespace and trailing punctuation", () => {
    expect(matchOptOutKeyword("  stop  ")).toBe("STOP");
    expect(matchOptOutKeyword("Stop.")).toBe("STOP");
    expect(matchOptOutKeyword("STOP!!")).toBe("STOP");
    expect(matchOptOutKeyword("unsubscribe.")).toBe("UNSUBSCRIBE");
  });

  it("does NOT match CANCEL / END / QUIT / STOPALL (narrowed keywords)", () => {
    expect(matchOptOutKeyword("CANCEL")).toBeNull();
    expect(matchOptOutKeyword("cancel.")).toBeNull();
    expect(matchOptOutKeyword("END")).toBeNull();
    expect(matchOptOutKeyword("QUIT")).toBeNull();
    expect(matchOptOutKeyword("STOPALL")).toBeNull();
  });

  it("does NOT match keywords embedded in a sentence", () => {
    expect(matchOptOutKeyword("cancel my appointment")).toBeNull();
    expect(matchOptOutKeyword("please stop by tomorrow")).toBeNull();
    expect(matchOptOutKeyword("when does the job end")).toBeNull();
    expect(matchOptOutKeyword("I want to quit smoking")).toBeNull();
  });

  it("does not match opt-in or ordinary words", () => {
    expect(matchOptOutKeyword("START")).toBeNull();
    expect(matchOptOutKeyword("hello")).toBeNull();
    expect(matchOptOutKeyword("")).toBeNull();
  });
});

describe("matchOptInKeyword", () => {
  it.each(["START", "start", "UNSTOP", "unstop", "YES", "yes"])(
    "matches standalone keyword %s",
    (kw) => {
      expect(matchOptInKeyword(kw)).toBe(kw.toUpperCase());
    },
  );

  it("matches with trailing punctuation", () => {
    expect(matchOptInKeyword("Start!")).toBe("START");
    expect(matchOptInKeyword("yes.")).toBe("YES");
  });

  it("does NOT match keywords embedded in a sentence", () => {
    expect(matchOptInKeyword("start the job monday")).toBeNull();
    expect(matchOptInKeyword("yes that works for me")).toBeNull();
  });

  it("does not match opt-out words", () => {
    expect(matchOptInKeyword("STOP")).toBeNull();
  });
});

describe("isSmsSuppressed", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns true when an active (allowedAt null) sms suppression exists", async () => {
    mockSuppressionFindFirst.mockResolvedValue({ id: "sup-1" });

    expect(await isSmsSuppressed("+14045550100")).toBe(true);
    expect(mockSuppressionFindFirst).toHaveBeenCalledWith({
      where: { channel: "sms", address: "+14045550100", allowedAt: null },
      select: { id: true },
    });
  });

  it("returns false when no suppression row is found", async () => {
    mockSuppressionFindFirst.mockResolvedValue(null);

    expect(await isSmsSuppressed("+14045550100")).toBe(false);
  });
});

describe("suppressSms", () => {
  beforeEach(() => vi.clearAllMocks());

  it("upserts a single house-tenant row and resets allowedAt on re-suppress", async () => {
    mockSuppressionUpsert.mockResolvedValue({});

    await suppressSms("+14045550100");

    expect(mockSuppressionUpsert).toHaveBeenCalledWith({
      where: {
        tenantId_channel_address: {
          tenantId: VILLAGE_HOUSE_TENANT_ID,
          channel: "sms",
          address: "+14045550100",
        },
      },
      create: {
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        channel: "sms",
        address: "+14045550100",
        reason: "unsubscribed",
      },
      update: { reason: "unsubscribed", allowedAt: null },
    });
  });
});

describe("allowSms", () => {
  beforeEach(() => vi.clearAllMocks());

  it("stamps allowedAt on every active sms row for the address and returns count", async () => {
    mockSuppressionUpdateMany.mockResolvedValue({ count: 2 });

    const count = await allowSms("+14045550100");

    expect(count).toBe(2);
    const arg = mockSuppressionUpdateMany.mock.calls[0]![0];
    expect(arg.where).toEqual({
      channel: "sms",
      address: "+14045550100",
      allowedAt: null,
    });
    expect(arg.data.allowedAt).toBeInstanceOf(Date);
  });
});

describe("lookupActorKindByPhone", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns kind only", async () => {
    mockActorFindFirst.mockResolvedValue({ kind: "provider" });
    expect(await lookupActorKindByPhone("+14045550100")).toBe("provider");
    expect(mockActorFindFirst).toHaveBeenCalledWith({
      where: { phoneE164: "+14045550100" },
      select: { kind: true },
    });
  });

  it("returns null when no actor", async () => {
    mockActorFindFirst.mockResolvedValue(null);
    expect(await lookupActorKindByPhone("+14045550100")).toBeNull();
  });
});

describe("isCustomerLikeActorKind", () => {
  it("treats null and homeowner as customer-like", () => {
    expect(isCustomerLikeActorKind(null)).toBe(true);
    expect(isCustomerLikeActorKind("homeowner")).toBe(true);
    expect(isCustomerLikeActorKind("provider")).toBe(false);
    expect(isCustomerLikeActorKind("crew")).toBe(false);
    expect(isCustomerLikeActorKind("parent")).toBe(false);
  });
});

describe("classifySmsRecipient", () => {
  it("classifies E.164 phones", () => {
    expect(classifySmsRecipient("+14045550100")).toBe("phone");
  });

  it("classifies Blooio group ids", () => {
    expect(classifySmsRecipient("grp-abc")).toBe("group");
    expect(classifySmsRecipient("group:grp-abc")).toBe("group");
  });

  it("fails closed on unrecognized shapes", () => {
    expect(classifySmsRecipient("")).toBe("unknown");
    expect(classifySmsRecipient("+1, +2")).toBe("unknown");
    expect(classifySmsRecipient("user@example.com")).toBe("unknown");
  });
});

describe("isGroupSmsSilenced", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearGroupSilenceCache();
  });

  it("silences when any customer participant is suppressed", async () => {
    mockConversationFindFirst.mockResolvedValue({
      participants: [
        { actor: { kind: "provider", phoneE164: "+15555550100" } },
        { actor: { kind: "homeowner", phoneE164: "+14045550100" } },
        { actor: { kind: "homeowner", phoneE164: "+14045550101" } },
      ],
    });
    mockSuppressionFindFirst.mockImplementation(
      ({ where }: { where: { address: string } }) =>
        Promise.resolve(where.address === "+14045550100" ? { id: "sup-1" } : null),
    );

    expect(await isGroupSmsSilenced("grp-abc")).toBe(true);
  });

  it("does NOT silence when only the provider phone is suppressed", async () => {
    mockConversationFindFirst.mockResolvedValue({
      participants: [
        { actor: { kind: "provider", phoneE164: "+15555550100" } },
        { actor: { kind: "homeowner", phoneE164: "+14041000001" } },
      ],
    });
    mockSuppressionFindFirst.mockImplementation(
      ({ where }: { where: { address: string } }) =>
        Promise.resolve(where.address === "+15555550100" ? { id: "sup-1" } : null),
    );

    expect(await isGroupSmsSilenced("grp-abc")).toBe(false);
  });

  it("silences groups whose customer is a reserved 555 number", async () => {
    mockConversationFindFirst.mockResolvedValue({
      participants: [
        { actor: { kind: "provider", phoneE164: "+14041000001" } },
        { actor: { kind: "homeowner", phoneE164: "+14045550118" } },
      ],
    });
    mockSuppressionFindFirst.mockResolvedValue(null);
    expect(await isGroupSmsSilenced("grp-abc")).toBe(true);
  });

  it("START clears silence without a fan-out (derive from suppression rows)", async () => {
    mockConversationFindFirst.mockResolvedValue({
      participants: [{ actor: { kind: "homeowner", phoneE164: "+14041000001" } }],
    });
    mockSuppressionFindFirst.mockResolvedValue({ id: "sup-1" });
    expect(await isGroupSmsSilenced("grp-abc")).toBe(true);

    mockSuppressionUpdateMany.mockResolvedValue({ count: 1 });
    await allowSms("+14041000001");

    mockSuppressionFindFirst.mockResolvedValue(null);
    expect(await isGroupSmsSilenced("grp-abc")).toBe(false);
  });
});

describe("gateOutboundSmsSend", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearGroupSilenceCache();
  });

  it("blocks suppressed phone recipients", async () => {
    mockSuppressionFindFirst.mockResolvedValue({ id: "sup-1" });
    const gate = await gateOutboundSmsSend({ recipient: "+14041000001" });
    expect(gate).toEqual({ allowed: false, reason: "sms_suppressed" });
  });

  it("blocks reserved 555 numbers without a suppression row", async () => {
    mockSuppressionFindFirst.mockResolvedValue(null);
    const gate = await gateOutboundSmsSend({ recipient: "+14045550118" });
    expect(gate).toEqual({
      allowed: false,
      reason: "sms_suppressed: non_routable_phone",
    });
  });

  it("allows bypassSuppression for compliance confirmations", async () => {
    mockSuppressionFindFirst.mockResolvedValue({ id: "sup-1" });
    const gate = await gateOutboundSmsSend({
      recipient: "+14041000001",
      bypassSuppression: true,
    });
    expect(gate).toEqual({ allowed: true });
  });

  it("blocks silenced groups", async () => {
    mockConversationFindFirst.mockResolvedValue({
      participants: [{ actor: { kind: "homeowner", phoneE164: "+14041000001" } }],
    });
    mockSuppressionFindFirst.mockResolvedValue({ id: "sup-1" });
    const gate = await gateOutboundSmsSend({ recipient: "grp-abc" });
    expect(gate).toEqual({ allowed: false, reason: "sms_suppressed: group_silenced" });
  });

  it("fails closed on unrecognized recipient shape", async () => {
    const bad = await gateOutboundSmsSend({ recipient: "a@b.example.com" });
    expect(bad).toEqual({
      allowed: false,
      reason: "sms_suppressed: unrecognized_recipient",
    });
  });
});
