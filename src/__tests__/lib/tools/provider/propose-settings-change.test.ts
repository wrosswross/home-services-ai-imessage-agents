import { beforeEach, describe, expect, it, vi } from "vitest";

const mockApply = vi.hoisted(() => vi.fn());
const mockFindUnique = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "app",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: {
      findUnique: mockFindUnique,
      create: mockCreate,
    },
  },
}));

vi.mock("@/lib/provider/apply-preferences-patch", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/provider/apply-preferences-patch")
    >();
  return {
    ...actual,
    applyProviderPreferencesPatch: mockApply,
  };
});

import { buildPreferencesView } from "@/lib/provider/apply-preferences-patch";
import {
  describeSettingsProposal,
  proposeSettingsChange,
} from "@/lib/tools/provider/propose-settings-change";

const handler = (
  proposeSettingsChange as {
    handler: (i: unknown, o: unknown) => Promise<string>;
  }
).handler;

const OPEN_ROW = {
  preferredLanguage: "en" as string | null,
  proactiveEnabled: true,
  quietHoursStart: null as string | null,
  quietHoursEnd: null as string | null,
  quietHoursTimezone: null as string | null,
  toolPolicy: {},
  channelPolicy: {
    customerCommunication: { statusUpdates: true },
    email: { outboundEnabled: true },
  },
};

describe("propose_settings_change", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue(OPEN_ROW);
    mockApply.mockResolvedValue(buildPreferencesView(OPEN_ROW));
  });

  it("returns a from/to preview and writes nothing when confirmed is false", async () => {
    const result = await handler(
      {
        summary: "Stop texting people at night",
        confirmed: false,
        quietHours: { enabled: true, start: "20:00", end: "08:00" },
      },
      null,
    );

    expect(mockApply).not.toHaveBeenCalled();
    expect(result).toContain("nothing written yet");
    expect(result).toContain("Quiet hours: off -> 20:00 to 08:00");
    expect(result).toContain("Deferred messages are still coming");
    expect(result).toContain("confirmed=true");
    expect(result).not.toContain("OK: Settings updated");
  });

  it("writes only after confirmed=true, tagging Vinny as the actor", async () => {
    const result = await handler(
      {
        summary: "Stop texting people at night",
        confirmed: true,
        quietHours: { enabled: true, start: "20:00", end: "08:00" },
      },
      null,
    );

    expect(mockApply).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({
        quietHours: { enabled: true, start: "20:00", end: "08:00" },
      }),
      expect.objectContaining({ actor: "vinny" }),
    );
    expect(result).toContain("OK: Settings updated");
    expect(result).toContain("Quiet hours: off -> 20:00 to 08:00");
  });

  it("does not write when the request already matches stored settings", async () => {
    const result = await handler(
      {
        summary: "Turn status updates on",
        confirmed: true,
        customerCommunication: { statusUpdates: true },
      },
      null,
    );

    expect(mockApply).not.toHaveBeenCalled();
    expect(result).toMatch(/already matches/i);
    expect(result).toContain("Nothing was written");
  });
});

describe("describeSettingsProposal", () => {
  it("names the customer-visible effect of turning a message off", () => {
    const view = buildPreferencesView(OPEN_ROW);
    const described = describeSettingsProposal(view, {
      customerCommunication: { statusUpdates: false },
    });
    expect(described.empty).toBe(false);
    expect(
      described.lines.some((line) =>
        line.includes("On-the-way and completion updates"),
      ),
    ).toBe(true);
    expect(
      described.effects.some((line) =>
        line.includes("Customers will no longer receive"),
      ),
    ).toBe(true);
  });
});

describe("propose_settings_change: firstReplyMode by text", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApply.mockResolvedValue(buildPreferencesView(OPEN_ROW));
  });

  it("'text customers directly' previews group -> direct and writes nothing", async () => {
    mockFindUnique.mockResolvedValue({ ...OPEN_ROW, firstReplyMode: "group" });

    const result = await handler(
      { summary: "Text customers directly", confirmed: false, firstReplyMode: "direct" },
      null,
    );

    expect(result).toContain(
      "First text to new quote leads: group text with you, Village, and the customer -> direct one-on-one text from the business",
    );
    expect(result).toContain("New quote leads get one text from your business");
    expect(result).toContain("Nothing has been changed");
    expect(mockApply).not.toHaveBeenCalled();
  });

  it("writes only after the owner confirms", async () => {
    mockFindUnique.mockResolvedValue({ ...OPEN_ROW, firstReplyMode: "direct" });

    const result = await handler(
      { summary: "Put me in the chat with customers", confirmed: true, firstReplyMode: "group" },
      null,
    );

    expect(result).toMatch(/^OK: Settings updated\./);
    expect(mockApply).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({ firstReplyMode: "group" }),
      { actor: "vinny", summary: "Put me in the chat with customers" },
    );
  });

  it("asking for the mode they already have writes nothing", async () => {
    mockFindUnique.mockResolvedValue({ ...OPEN_ROW, firstReplyMode: "direct" });
    const result = await handler(
      { summary: "Text customers directly", confirmed: true, firstReplyMode: "direct" },
      null,
    );
    expect(result).toContain("No settings would change");
    expect(mockApply).not.toHaveBeenCalled();
  });
});

describe("propose_settings_change for lead alerts (settings by text)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue(OPEN_ROW);
    mockApply.mockResolvedValue(buildPreferencesView(OPEN_ROW));
  });

  it("previews 'shorter' as the one-line format and writes nothing", async () => {
    const result = await handler(
      { summary: "Make my lead alerts shorter", confirmed: false, leadAlerts: { format: "one_line" } },
      null,
    );
    expect(mockApply).not.toHaveBeenCalled();
    expect(result).toContain("nothing written yet");
    expect(result).toContain("Lead alert format: full card -> one line");
    expect(result).toContain("one short line");
  });

  it("applies 'no map link' only after confirmation, tagged as Vinny", async () => {
    const result = await handler(
      { summary: "No map link in lead texts", confirmed: true, leadAlerts: { mapLink: false } },
      null,
    );
    expect(mockApply).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({ leadAlerts: { mapLink: false } }),
      expect.objectContaining({ actor: "vinny" }),
    );
    expect(result).toContain("OK: Settings updated");
    expect(result).toContain("Lead alert: map link: on -> off");
  });

  it("does not write 'add the address' when it is already on", async () => {
    const result = await handler(
      { summary: "Add the address to lead texts", confirmed: true, leadAlerts: { address: true } },
      null,
    );
    expect(mockApply).not.toHaveBeenCalled();
    expect(result).toMatch(/already matches/i);
  });

  it("turns the address back on when the owner had it off", async () => {
    mockFindUnique.mockResolvedValue({
      ...OPEN_ROW,
      channelPolicy: { ...OPEN_ROW.channelPolicy, leadAlerts: { address: false } },
    });
    const result = await handler(
      { summary: "Add the address", confirmed: false, leadAlerts: { address: true } },
      null,
    );
    expect(result).toContain("Lead alert: property address: off -> on");
    expect(result).toContain("New lead texts will include the property address.");
  });
});

describe("applyProviderPreferencesPatch lead alerts", () => {
  it("exposes lead alert prefs on the Settings view", () => {
    expect(buildPreferencesView(OPEN_ROW).leadAlerts).toEqual({
      format: "full",
      source: true,
      contact: true,
      address: true,
      mapLink: true,
    });
  });
});
