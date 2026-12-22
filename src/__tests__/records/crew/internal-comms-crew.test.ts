import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/records/lib/jobs/internal-hmac";

const profileFindUnique = vi.fn();
const buildCrewPayReport = vi.fn();
const runCrewChangeByName = vi.fn();
const listUpcomingJobCrew = vi.fn();

vi.mock("@/records/lib/jobs/internal-secret", () => ({
  getVillageCommsSharedSecret: () => "s".repeat(32),
}));
vi.mock("@/records/lib/prisma", () => ({
  prisma: { providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) } },
}));
vi.mock("@/records/lib/crew/payroll-report", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/crew/payroll-report")>(
    "@/records/lib/crew/payroll-report",
  );
  return { ...actual, buildCrewPayReport: (...a: unknown[]) => buildCrewPayReport(...a) };
});
vi.mock("@/records/lib/crew/job-crew-schedule", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/crew/job-crew-schedule")>(
    "@/records/lib/crew/job-crew-schedule",
  );
  return { ...actual, listUpcomingJobCrew: (...a: unknown[]) => listUpcomingJobCrew(...a) };
});
vi.mock("@/records/lib/crew/crew-change-by-name", () => ({
  runCrewChangeByName: (...a: unknown[]) => runCrewChangeByName(...a),
}));

const secret = "s".repeat(32);
const TENANT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function signed(body: Record<string, unknown>, key = secret) {
  const rawBody = JSON.stringify(body);
  const timestamp = String(Date.now());
  return new Request("http://localhost/api/internal/comms/crew", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VILLAGE_TIMESTAMP_HEADER]: timestamp,
      [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac(key, timestamp, rawBody),
    },
    body: rawBody,
  }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  profileFindUnique.mockResolvedValue({ id: TENANT, timezone: "America/New_York" });
});

describe("POST /api/internal/comms/crew", () => {
  it("rejects a request not signed with the shared secret", async () => {
    const { POST } = await import("@/app/api/internal/comms/crew/route");
    const res = await POST(signed({ op: "pay", providerProfileId: TENANT }, "x".repeat(32)));
    expect(res.status).toBe(401);
    expect(buildCrewPayReport).not.toHaveBeenCalled();
  });

  it("returns the same crew pay text the Claude connector shows, for the signed tenant", async () => {
    buildCrewPayReport.mockResolvedValue({
      window: { kind: "outstanding" },
      fromKey: null,
      toKey: "2026-10-21",
      todayKey: "2026-10-21",
      memberQuery: null,
      matchedMembers: [],
      members: [],
      totals: { owedCents: 0, paidCents: 0, waitingCents: 0 },
      notCounted: [],
      notCountedCents: 0,
    });
    const { POST } = await import("@/app/api/internal/comms/crew/route");
    const res = await POST(signed({ op: "pay", providerProfileId: TENANT }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.text).toBe("You don't owe your crew anything right now.");
    expect(buildCrewPayReport).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: TENANT, window: { kind: "outstanding" } }),
    );
  });

  it("needs a confirm code before applying a change", async () => {
    const { POST } = await import("@/app/api/internal/comms/crew/route");
    const res = await POST(
      signed({
        op: "change",
        providerProfileId: TENANT,
        stage: "apply",
        action: "mark_paid",
        memberName: "Alex",
      }),
    );
    expect(res.status).toBe(400);
    expect(runCrewChangeByName).not.toHaveBeenCalled();
  });

  it("passes name-based changes through with the tenant from the signed body", async () => {
    runCrewChangeByName.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'More than one crew member matches "Al". Which one?',
      choices: ["Al Green", "Alex Rivera"],
    });
    const { POST } = await import("@/app/api/internal/comms/crew/route");
    const res = await POST(
      signed({
        op: "change",
        providerProfileId: TENANT,
        stage: "preview",
        action: "mark_paid",
        memberName: "Al",
      }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).choices).toEqual(["Al Green", "Alex Rivera"]);
    expect(runCrewChangeByName).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: "preview",
        request: expect.objectContaining({ providerProfileId: TENANT, memberName: "Al" }),
      }),
    );
  });
});
