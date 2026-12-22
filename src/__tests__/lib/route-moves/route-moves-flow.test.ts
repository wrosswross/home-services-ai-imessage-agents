import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  deliverCustomerSms: vi.fn(),
  markRouteNoticeSent: vi.fn(),
  loadDueRouteNotices: vi.fn(),
  loadRouteNoticesByIds: vi.fn(),
  findRecentRouteMoveForPhone: vi.fn(),
  findRouteMoveForTenant: vi.fn(),
  requestVillageRouteDay: vi.fn(),
  settleVillageRouteRequest: vi.fn(),
  createInboxTask: vi.fn(),
  resolveInboxTask: vi.fn(),
  inboxTaskFindMany: vi.fn(),
  actorFindUnique: vi.fn(),
  queryRaw: vi.fn(),
  ctx: { value: {} as Record<string, unknown> },
}));

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({ deliverCustomerSms: m.deliverCustomerSms }));
vi.mock("@/lib/provider/public-write", () => ({ markRouteNoticeSent: m.markRouteNoticeSent }));
vi.mock("@/lib/route-moves/route-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/route-moves/route-rows")>()),
  loadDueRouteNotices: m.loadDueRouteNotices,
  loadRouteNoticesByIds: m.loadRouteNoticesByIds,
  findRecentRouteMoveForPhone: m.findRecentRouteMoveForPhone,
  findRouteMoveForTenant: m.findRouteMoveForTenant,
}));
vi.mock("@/lib/route-moves/village-route", () => ({
  requestVillageRouteDay: m.requestVillageRouteDay,
  settleVillageRouteRequest: m.settleVillageRouteRequest,
}));
vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: m.createInboxTask,
  resolveInboxTask: m.resolveInboxTask,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: m.actorFindUnique },
    inboxTask: { findMany: m.inboxTaskFindMany },
    $queryRaw: m.queryRaw,
  },
}));
vi.mock("@/lib/context", () => ({ requireCtx: () => m.ctx.value }));

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { parseRouteRequestChoice } from "@/lib/route-moves/route-needs-you";
import { routeNoticeBody, sendDueRouteNotices } from "@/lib/route-moves/send-route-notices";
import { answerRouteMove } from "@/lib/tools/homeowner/answer-route-move";
import { settleRouteRequest } from "@/lib/tools/provider/route/settle-route-request";

const SUN_5PM = new Date("2027-02-28T22:00:00Z"); // Sunday 5 PM ET
const row = {
  id: "v1",
  providerProfileId: "pp1",
  bookingId: "b1",
  fromAt: new Date("2027-03-03T09:00:00Z"),
  toAt: new Date("2027-03-01T09:00:00Z"),
  noticeAt: SUN_5PM,
  noticeSentAt: null,
  requestedWeekday: null,
  requestStatus: null,
  requestExtraMin: null,
  bookingAt: new Date("2027-03-01T09:00:00Z"),
  customerId: "c1",
  customerName: "Ruth Adams",
  customerPhone: "+14045550101",
  serviceName: "Mow, edge and blow",
  businessName: "Ridgeline Lawn & Wash",
  timeZone: "America/New_York",
};

type Handler = (input: unknown, opts: unknown) => Promise<string>;
const run = (tool: unknown, input: unknown) => (tool as { handler: Handler }).handler(input, {});

beforeEach(() => {
  vi.clearAllMocks();
  m.deliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "msg" });
  m.queryRaw.mockResolvedValue([]);
});

describe("day-ahead texts", () => {
  it("sends each due text through the gateway, then stamps it", async () => {
    m.loadDueRouteNotices.mockResolvedValue([row, { ...row, id: "v2", customerPhone: null }]);
    const result = await sendDueRouteNotices({ now: SUN_5PM });
    expect(result).toEqual({ sent: 1, failed: 0 });
    expect(m.deliverCustomerSms).toHaveBeenCalledTimes(1);
    expect(m.deliverCustomerSms.mock.calls[0]![0]).toMatchObject({
      tenantId: "pp1",
      phoneE164: "+14045550101",
      idempotencyKey: "route-day-ahead:v1",
      messageType: "routeDayChanges",
      body: "Hi Ruth, it's Ridgeline Lawn & Wash. Starting tomorrow we'll mow on Mondays instead of Wednesdays, since we're on your street that day. Do Mondays work for you?",
    });
    expect(m.markRouteNoticeSent).toHaveBeenCalledWith({ tenantId: "pp1", visitId: "v1", at: SUN_5PM });
  });

  it("says 'this week' when the new day isn't tomorrow, in the owner's zone", () => {
    const later = { ...row, fromAt: new Date("2027-03-02T09:00:00Z"), toAt: new Date("2027-03-04T09:00:00Z") };
    expect(routeNoticeBody(later, new Date("2027-03-01T22:00:00Z"))).toContain("Starting this week we'll mow on Thursdays");
    // 11 PM Sunday ET is already Monday in UTC; tomorrow is still Monday for the owner.
    expect(routeNoticeBody(row, new Date("2027-03-01T04:00:00Z"))).toContain("Starting tomorrow");
  });

  it("skips a move whose earlier day has already started for the owner", async () => {
    m.loadDueRouteNotices.mockResolvedValue([]);
    const { moveStillAhead } = await import("@/lib/route-moves/route-rows");
    // Monday 8 AM ET: the Monday visit at 9 AM wall clock has not started yet...
    expect(moveStillAhead(row, new Date("2027-03-01T13:00:00Z"))).toBe(true);
    // ...at 9:30 AM ET it has, even though 9:00 UTC passed hours ago.
    expect(moveStillAhead(row, new Date("2027-03-01T14:30:00Z"))).toBe(false);
  });

  it("does not stamp a text the gateway refused, and survives a failed read", async () => {
    m.loadDueRouteNotices.mockResolvedValueOnce([row]);
    m.deliverCustomerSms.mockResolvedValueOnce({ ok: false, reason: "suppressed" });
    expect(await sendDueRouteNotices({ now: SUN_5PM })).toEqual({ sent: 0, failed: 1 });
    expect(m.markRouteNoticeSent).not.toHaveBeenCalled();

    m.loadDueRouteNotices.mockRejectedValueOnce(new Error('relation "route_proposal_visits" does not exist'));
    expect(await sendDueRouteNotices({ now: SUN_5PM })).toEqual({ sent: 0, failed: 0 });
  });
});

const openRequest = {
  ok: true,
  status: "open",
  visitId: "v1",
  customerName: "Ruth Adams",
  requestedWeekday: 4,
  currentWeekday: 1,
  extraMinutes: 25,
};

describe("answer_route_move", () => {
  beforeEach(() => {
    m.actorFindUnique.mockResolvedValue({ phoneE164: "+14045550101" });
    m.findRecentRouteMoveForPhone.mockResolvedValue(row);
    m.createInboxTask.mockResolvedValue({ ok: true, taskId: "t1", created: true });
  });

  it("on the shared number, finds the move and files Needs You under the linked provider", async () => {
    // A homeowner texting the shared number resolves under the house tenant;
    // the thread's linked provider is the business (docs/switchboard.md).
    m.ctx.value = {
      role: "homeowner",
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      actorId: "a1",
      conversationId: "house-conv",
      mode: "homeowner_dm",
    };
    m.queryRaw.mockResolvedValue([{ linked_provider_profile_id: "pp1" }]);
    m.requestVillageRouteDay.mockResolvedValue(openRequest);

    const out = await run(answerRouteMove, { answer: "other_day", day: "Thursday" });

    expect(m.findRecentRouteMoveForPhone).toHaveBeenCalledWith("pp1", "+14045550101");
    expect(m.requestVillageRouteDay).toHaveBeenCalledWith({ providerProfileId: "pp1", visitId: "v1", requestedWeekday: 4 });
    const task = m.createInboxTask.mock.calls[0]![0];
    expect(task).toMatchObject({
      tenantId: "pp1",
      referencedConversationId: "house-conv",
      kind: "schedule_conflict",
      title: "Ruth Adams asked for Thursdays",
      preview: "Ruth's street is on your Monday loop. Thursday adds 25 min of driving.",
    });
    expect(parseRouteRequestChoice(task.metadata)).toEqual({
      visitId: "v1",
      customerName: "Ruth Adams",
      allowLabel: "Allow Thursday",
      keepLabel: "Keep Monday",
    });
    expect(out).toContain("Passed to the owner");
  });

  it("never looks under the house tenant when the shared-number thread has no provider", async () => {
    m.ctx.value = { role: "homeowner", tenantId: VILLAGE_HOUSE_TENANT_ID, actorId: "a1", conversationId: "c" };
    m.queryRaw.mockResolvedValue([{ linked_provider_profile_id: null }]);
    expect(await run(answerRouteMove, { answer: "ok" })).toContain("no recent day change");
    expect(m.findRecentRouteMoveForPhone).not.toHaveBeenCalled();
  });

  it("confirms a day that fits in the drawn words, in a provider-owned thread", async () => {
    m.ctx.value = { role: "homeowner", tenantId: "pp1", actorId: "a1", conversationId: "grp", mode: "customer_group" };
    m.requestVillageRouteDay.mockResolvedValue({ ...openRequest, status: "fit", requestedWeekday: 3, extraMinutes: 2 });
    const out = await run(answerRouteMove, { answer: "other_day", day: "Wednesday" });
    expect(m.findRecentRouteMoveForPhone).toHaveBeenCalledWith("pp1", "+14045550101");
    expect(out).toContain("No problem, we'll keep you on Wednesdays. See you then.");
    expect(m.createInboxTask).not.toHaveBeenCalled();
  });

  it("does nothing for an ok, and only for the customer", async () => {
    m.ctx.value = { role: "homeowner", tenantId: "pp1", actorId: "a1", conversationId: "grp" };
    expect(await run(answerRouteMove, { answer: "ok" })).toContain("Mondays");
    expect(m.requestVillageRouteDay).not.toHaveBeenCalled();
    m.ctx.value = { role: "provider", tenantId: "pp1" };
    expect(await run(answerRouteMove, { answer: "ok" })).toContain("Only the customer");
  });
});

const taskMeta = (visitId: string, customerName: string) => ({
  metadata: {
    trigger: "route_request",
    visitId,
    customerName,
    allowLabel: "Allow Thursday",
    keepLabel: "Keep Monday",
  },
});

describe("settle_route_request", () => {
  beforeEach(() => {
    m.ctx.value = { role: "provider", mode: "provider_dm", tenantId: "pp1", actorId: "owner" };
    m.findRouteMoveForTenant.mockResolvedValue({ ...row, requestStatus: "open", requestedWeekday: 4 });
  });

  it("settles the visit the Needs You item carries, tells the customer, and closes the item", async () => {
    m.inboxTaskFindMany
      .mockResolvedValueOnce([taskMeta("v1", "Ruth Adams"), taskMeta("v9", "Leo Grant")])
      .mockResolvedValueOnce([{ id: "t1" }]);
    m.settleVillageRouteRequest.mockResolvedValue({ ...openRequest, decision: "allow", alreadyDecided: false });
    const out = await run(settleRouteRequest, { customerName: "Ruth", decision: "allow" });
    expect(m.findRouteMoveForTenant).toHaveBeenCalledWith("pp1", "v1");
    expect(m.settleVillageRouteRequest).toHaveBeenCalledWith({ providerProfileId: "pp1", visitId: "v1", decision: "allow" });
    expect(m.deliverCustomerSms.mock.calls[0]![0]).toMatchObject({
      body: "Good news, Thursdays work for us. We'll see you then.",
      idempotencyKey: "route-request:v1:allow",
      messageType: "routeDayChanges",
    });
    expect(m.resolveInboxTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", action: "resolve" }));
    expect(out).toContain("moves to Thursdays");
  });

  it("says plainly when the request was already settled the other way", async () => {
    m.inboxTaskFindMany.mockResolvedValueOnce([taskMeta("v1", "Ruth Adams")]);
    m.settleVillageRouteRequest.mockResolvedValue({ ok: false, status: 409, error: "not_open" });
    const out = await run(settleRouteRequest, { customerName: "Ruth", decision: "keep" });
    expect(out).toContain("already settled the other way");
    expect(out).not.toContain("couldn't save");
    expect(m.deliverCustomerSms).not.toHaveBeenCalled();
  });

  it("asks which one when two open items match the name", async () => {
    m.inboxTaskFindMany.mockResolvedValueOnce([taskMeta("v1", "Kim Vo"), taskMeta("v2", "Kim Park")]);
    expect(await run(settleRouteRequest, { customerName: "Kim", decision: "keep" })).toMatch(/Kim Vo, Kim Park/);
    expect(m.settleVillageRouteRequest).not.toHaveBeenCalled();
  });

  it("is the owner's tool only", async () => {
    m.ctx.value = { role: "homeowner", mode: "homeowner_dm", tenantId: "pp1" };
    expect(await run(settleRouteRequest, { customerName: "Ruth", decision: "keep" })).toMatch(/owner/);
    expect(m.settleVillageRouteRequest).not.toHaveBeenCalled();
  });
});
