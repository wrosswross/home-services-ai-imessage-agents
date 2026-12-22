import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ start: vi.fn(), alert: vi.fn(), sendAt: vi.fn() }));

vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn((opts: unknown, trigger: unknown, handler: (args: unknown) => unknown) =>
      Object.assign((args: unknown) => handler(args), { opts, trigger, fn: handler }),
    ),
  },
}));
vi.mock("@/lib/prospect/meta-lead-start", async () => {
  const actual = await vi.importActual<typeof import("@/lib/prospect/meta-lead-start")>(
    "@/lib/prospect/meta-lead-start",
  );
  return { ...actual, startMetaLeadThread: m.start, alertFounderMetaLead: m.alert, metaLeadSendAt: m.sendAt };
});

import { metaLeadStart } from "@/inngest/functions/meta-lead-start";

// Memoized like Inngest: a step that finished returns its first result on replay.
function makeStep() {
  const done = new Map<string, unknown>();
  return {
    run: vi.fn(async (name: string, fn: () => unknown) => {
      if (!done.has(name)) done.set(name, await fn());
      return done.get(name);
    }),
    sleepUntil: vi.fn(async () => undefined),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const handler = (metaLeadStart as any).fn as (args: { event: { data: unknown }; step: ReturnType<typeof makeStep> }) => Promise<unknown>;

const data = (over: Record<string, unknown> = {}) => ({
  firstName: "Jane",
  contactName: "Jane Doe",
  phoneE164: "+14045550142",
  platform: "fb",
  leadCreatedAt: new Date().toISOString(),
  receivedVia: "webhook",
  adminAccountId: "8b1c2d3e-4f50-4a6b-9c7d-0e1f2a3b4c5d",
  tooOld: false,
  trade: null,
  businessName: null,
  area: null,
  state: "GA",
  answers: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.start.mockResolvedValue({ status: "sent", conversationId: "conv-1", instant: true });
  m.alert.mockResolvedValue(undefined);
  m.sendAt.mockImplementation((_i: unknown, now: Date) => now);
});

describe("meta-lead-start", () => {
  it("sends now, then tells Avery", async () => {
    const step = makeStep();
    await handler({ event: { data: data() }, step });
    expect(step.sleepUntil).not.toHaveBeenCalled();
    expect(m.start).toHaveBeenCalledWith(expect.anything(), { heldForQuietHours: false });
    expect(m.alert).toHaveBeenCalledWith(expect.anything(), { status: "sent", conversationId: "conv-1", instant: true });
  });

  it("waits out quiet hours and sends the late copy", async () => {
    const morning = new Date(Date.now() + 6 * 3600_000);
    m.sendAt.mockReturnValue(morning);
    const step = makeStep();
    await handler({ event: { data: data() }, step });
    expect(step.sleepUntil).toHaveBeenCalledWith("quiet-hours", morning.toISOString());
    expect(m.start).toHaveBeenCalledWith(expect.anything(), { heldForQuietHours: true });
  });

  it("a too-old lead texts Avery only", async () => {
    const step = makeStep();
    await handler({ event: { data: data({ tooOld: true }) }, step });
    expect(m.start).not.toHaveBeenCalled();
    expect(m.alert).toHaveBeenCalledWith(expect.anything(), { status: "too_old" });
  });

  it("decides too old once, so a replay after the quiet-hours sleep keeps its branch", async () => {
    const morning = new Date(Date.now() + 6 * 3600_000);
    m.sendAt.mockReturnValue(morning);
    vi.useFakeTimers({ toFake: ["Date"] });
    const step = makeStep();
    const old = data({ leadCreatedAt: new Date(Date.now() - 23.9 * 3600_000).toISOString() });
    await handler({ event: { data: old }, step });
    vi.setSystemTime(Date.now() + 7 * 3600_000);
    await handler({ event: { data: old }, step });
    vi.useRealTimers();
    expect(m.alert).not.toHaveBeenCalledWith(expect.anything(), { status: "too_old" });
    expect(m.start).toHaveBeenCalledTimes(1);
  });

  it("tells Avery when the text never went out", async () => {
    m.start.mockRejectedValue(new Error("meta_lead_start_send_failed: blooio_down"));
    const step = makeStep();
    await handler({ event: { data: data() }, step });
    expect(m.alert).toHaveBeenCalledWith(expect.anything(), { status: "send_failed" });
  });

  it("a retried run never sends or alerts twice", async () => {
    const step = makeStep();
    m.alert.mockRejectedValueOnce(new Error("blip"));
    await expect(handler({ event: { data: data() }, step })).rejects.toThrow("blip");
    await handler({ event: { data: data() }, step });
    expect(m.start).toHaveBeenCalledTimes(1);
    expect(m.alert).toHaveBeenCalledTimes(2);
  });
});
