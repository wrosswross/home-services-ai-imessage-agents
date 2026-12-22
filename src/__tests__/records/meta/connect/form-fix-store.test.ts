// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  routeFind,
  routeUpdate,
  routeFindMany,
  serviceFind,
  eventCreate,
  eventFindFirst,
  eventFindMany,
  connFind,
  recordEvent,
} = vi.hoisted(() => ({
  routeFind: vi.fn(),
  routeUpdate: vi.fn(),
  routeFindMany: vi.fn(),
  serviceFind: vi.fn(),
  eventCreate: vi.fn(),
  eventFindFirst: vi.fn(),
  eventFindMany: vi.fn(),
  connFind: vi.fn(),
  recordEvent: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    metaFormRoute: { findUnique: routeFind, update: routeUpdate, findMany: routeFindMany },
    providerService: { findMany: serviceFind },
    metaConnectionEvent: {
      create: eventCreate,
      findFirst: eventFindFirst,
      findMany: eventFindMany,
    },
    metaPageConnection: { findUnique: connFind },
  },
}));
vi.mock("@/records/lib/meta/connect/events", () => ({ recordMetaConnectionEvent: recordEvent }));

import { fixFormMatch, listFormChecks, undoFormFix } from "@/records/lib/meta/connect/form-fix-store";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const FIX_ID = "9a7b6c5d-4e3f-4a1b-8c9d-0e1f2a3b4c5d";
const route = {
  formId: "f1",
  formName: "Fall cleanup form",
  questions: [
    {
      key: "help",
      type: "CUSTOM",
      label: "What do you need help with?",
      options: [{ key: "c", value: "Mulch" }],
    },
  ],
  questionMap: { help: "service" },
  answerServiceMap: { mulch: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  serviceFind.mockResolvedValue([{ id: "svc_mulch", name: "Mulch install" }]);
  routeUpdate.mockResolvedValue({ id: "r1" });
  eventCreate.mockResolvedValue({ id: FIX_ID });
});

describe("fixFormMatch", () => {
  it("saves the fix as the owner's, and logs the maps before and after for Undo", async () => {
    routeFind.mockResolvedValue(route);
    const out = await fixFormMatch({
      providerProfileId: PROFILE,
      connectionId: "conn1",
      formId: "f1",
      change: { kind: "answer", answer: "Mulch", serviceId: "svc_mulch" },
      actorName: null,
    });
    expect(out.ok && out.fixId).toBe(FIX_ID);
    expect(out.ok && out.form.answers).toEqual([
      { answer: "Mulch", serviceId: "svc_mulch", serviceName: "Mulch install" },
    ]);
    expect(routeUpdate.mock.calls[0]![0].data).toMatchObject({
      answerServiceMap: { mulch: "svc_mulch" },
      mappedBy: "owner",
    });
    expect(eventCreate.mock.calls[0]![0].data).toMatchObject({
      kind: "form_fixed",
      detail: {
        formId: "f1",
        before: { answerServiceMap: { mulch: null } },
        after: { answerServiceMap: { mulch: "svc_mulch" } },
      },
    });
  });

  it("writes nothing for a form that isn't on the connection", async () => {
    routeFind.mockResolvedValue(null);
    const out = await fixFormMatch({
      providerProfileId: PROFILE,
      connectionId: "conn1",
      formId: "nope",
      change: { kind: "answer", answer: "Mulch", serviceId: null },
      actorName: null,
    });
    expect(out).toEqual({ ok: false, reason: "not_found" });
    expect(routeUpdate).not.toHaveBeenCalled();
  });
});

describe("undoFormFix", () => {
  const fix = {
    connectionId: "conn1",
    detail: {
      formId: "f1",
      before: { questionMap: { help: "service" }, answerServiceMap: { mulch: null } },
      after: { questionMap: { help: "service" }, answerServiceMap: { mulch: "svc_mulch" } },
    },
  };

  it("puts back exactly the maps from before the fix", async () => {
    eventFindFirst.mockResolvedValue(fix);
    eventFindMany.mockResolvedValue([]);
    routeFind.mockResolvedValue({ ...route, answerServiceMap: { mulch: "svc_mulch" } });
    const out = await undoFormFix({ providerProfileId: PROFILE, fixId: FIX_ID });
    expect(out.ok).toBe(true);
    expect(routeUpdate.mock.calls[0]![0].data).toMatchObject({
      answerServiceMap: { mulch: null },
    });
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "form_fixed",
        detail: expect.objectContaining({ undoOf: FIX_ID }),
      }),
    );
  });

  it("refuses when the form's matches moved on since", async () => {
    eventFindFirst.mockResolvedValue(fix);
    eventFindMany.mockResolvedValue([]);
    routeFind.mockResolvedValue({
      ...route,
      answerServiceMap: { mulch: null, gutter: "svc_mulch" },
    });
    expect(await undoFormFix({ providerProfileId: PROFILE, fixId: FIX_ID })).toEqual({
      ok: false,
      reason: "state_changed",
    });
    expect(routeUpdate).not.toHaveBeenCalled();
  });

  it("undoes a fix once", async () => {
    eventFindFirst.mockResolvedValue(fix);
    eventFindMany.mockResolvedValue([{ detail: { undoOf: FIX_ID } }]);
    expect(await undoFormFix({ providerProfileId: PROFILE, fixId: FIX_ID })).toEqual({
      ok: false,
      reason: "already_undone",
    });
  });

  it("only reads this business's fixes", async () => {
    eventFindFirst.mockResolvedValue(null);
    expect(await undoFormFix({ providerProfileId: PROFILE, fixId: FIX_ID })).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(eventFindFirst.mock.calls[0]![0].where).toMatchObject({
      id: FIX_ID,
      providerProfileId: PROFILE,
      kind: "form_fixed",
    });
  });
});

describe("listFormChecks", () => {
  it("is null for a business with no connection", async () => {
    connFind.mockResolvedValue(null);
    expect(await listFormChecks(PROFILE)).toBeNull();
  });

  it("lists only forms that bring leads in", async () => {
    connFind.mockResolvedValue({ id: "conn1" });
    routeFindMany.mockResolvedValue([route]);
    const out = await listFormChecks(PROFILE);
    expect(out?.forms.map((f) => f.formName)).toEqual(["Fall cleanup form"]);
    expect(routeFindMany.mock.calls[0]![0].where).toEqual({ connectionId: "conn1", enabled: true });
  });
});
