import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/records/lib/jobs/internal-hmac";

const plan = vi.fn();
const apply = vi.fn();
const status = vi.fn();
const setLogo = vi.fn();
const addJobPhotos = vi.fn();
const projectIsLive = vi.fn();

vi.mock("@/records/lib/jobs/internal-secret", () => ({
  getVillageCommsSharedSecret: () => "s".repeat(32),
}));
const keys = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/records/lib/idempotency/reserve-key", () => ({
  reserveKey: async ({ key }: { key: string }) => {
    if (keys.has(key)) return { reserved: false, result: keys.get(key) ?? null };
    keys.set(key, null);
    return { reserved: true };
  },
  completeKey: async ({ key }: { key: string }, result: unknown) => void keys.set(key, result),
  releaseKey: async ({ key }: { key: string }) => void keys.delete(key),
}));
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
vi.mock("@/records/lib/booking-page/logo", () => ({
  setLogoFromBytes: (...a: unknown[]) => setLogo(...a),
}));
vi.mock("@/records/lib/booking-page/job-photos", () => ({
  addJobPhotosFromBytes: (...a: unknown[]) => addJobPhotos(...a),
  jobPhotosProjectIsLive: (...a: unknown[]) => projectIsLive(...a),
}));

const secret = "s".repeat(32);
const PROFILE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function signed(path: string, body: Record<string, unknown>) {
  const rawBody = JSON.stringify(body);
  const timestamp = String(Date.now());
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VILLAGE_TIMESTAMP_HEADER]: timestamp,
      [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac(secret, timestamp, rawBody),
    },
    body: rawBody,
  }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  keys.clear();
});

describe("POST /api/internal/comms/booking-page", () => {
  it("rejects an unsigned request", async () => {
    const { POST } = await import("@/app/api/internal/comms/booking-page/route");
    const res = await POST(
      new Request("http://localhost/api/internal/comms/booking-page", {
        method: "POST",
        body: JSON.stringify({ providerProfileId: PROFILE, action: "status" }),
      }) as never,
    );
    expect(res.status).toBe(401);
    expect(status).not.toHaveBeenCalled();
  });

  it("rejects a body changed after signing (provider id is inside the signature)", async () => {
    const { POST } = await import("@/app/api/internal/comms/booking-page/route");
    const timestamp = String(Date.now());
    const sig = computeVillageBodyHmac(
      secret,
      timestamp,
      JSON.stringify({ providerProfileId: PROFILE, action: "status" }),
    );
    const res = await POST(
      new Request("http://localhost/api/internal/comms/booking-page", {
        method: "POST",
        headers: { [VILLAGE_TIMESTAMP_HEADER]: timestamp, [VILLAGE_SIGNATURE_HEADER]: sig },
        body: JSON.stringify({
          providerProfileId: "99999999-9999-4999-8999-999999999999",
          action: "status",
        }),
      }) as never,
    );
    expect(res.status).toBe(401);
  });

  it("returns status for the signed provider", async () => {
    status.mockResolvedValue({ missing: ["logo"] });
    const { POST } = await import("@/app/api/internal/comms/booking-page/route");
    const res = await POST(
      signed("/api/internal/comms/booking-page", { providerProfileId: PROFILE, action: "status" }),
    );
    expect(res.status).toBe(200);
    expect(status).toHaveBeenCalledWith(PROFILE);
    expect(await res.json()).toEqual({ missing: ["logo"] });
  });

  async function planToken(lines = ["Add X, $10 flat"]) {
    plan.mockResolvedValue({ ok: true, lines, noChange: false });
    const { POST } = await import("@/app/api/internal/comms/booking-page/route");
    const res = await POST(
      signed("/api/internal/comms/booking-page", {
        providerProfileId: PROFILE,
        action: "plan",
        kind: "services",
        input: [{ action: "add" }],
      }),
    );
    return { POST, json: await res.json() };
  }

  it("plans without saving and returns a token for that preview", async () => {
    const { json } = await planToken();
    expect(json).toMatchObject({ applied: false, noChange: false, lines: ["Add X, $10 flat"] });
    expect(json.confirmToken).toEqual(expect.any(String));
    expect(Date.parse(json.issuedAt)).toBeLessThanOrEqual(Date.now());
    expect(apply).not.toHaveBeenCalled();
    expect(plan).toHaveBeenCalledWith(PROFILE, { kind: "services", input: [{ action: "add" }] });
  });

  it("applies the change inside the token, once", async () => {
    const { POST, json } = await planToken();
    apply.mockResolvedValue({ ok: true, lines: ["Add X, $10 flat"], noChange: false });
    const applyBody = {
      providerProfileId: PROFILE,
      action: "apply",
      confirmToken: json.confirmToken,
    };
    const first = await POST(signed("/api/internal/comms/booking-page", applyBody));
    expect(first.status).toBe(200);
    expect((await first.json()).applied).toBe(true);
    expect(apply).toHaveBeenCalledWith(PROFILE, { kind: "services", input: [{ action: "add" }] });

    const again = await POST(signed("/api/internal/comms/booking-page", applyBody));
    expect(again.status).toBe(409);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("refuses apply without a valid token", async () => {
    const { POST } = await import("@/app/api/internal/comms/booking-page/route");
    const missing = await POST(
      signed("/api/internal/comms/booking-page", {
        providerProfileId: PROFILE,
        action: "apply",
        kind: "services",
        input: [{ action: "add" }],
      }),
    );
    expect(missing.status).toBe(400);
    const bad = await POST(
      signed("/api/internal/comms/booking-page", {
        providerProfileId: PROFILE,
        action: "apply",
        confirmToken: "x".repeat(40) + "." + "y".repeat(43),
      }),
    );
    expect(bad.status).toBe(403);
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses a token issued for another business", async () => {
    const { POST, json } = await planToken();
    const res = await POST(
      signed("/api/internal/comms/booking-page", {
        providerProfileId: "99999999-9999-4999-8999-999999999999",
        action: "apply",
        confirmToken: json.confirmToken,
      }),
    );
    expect(res.status).toBe(403);
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses an expired token", async () => {
    const { POST, json } = await planToken();
    vi.useFakeTimers({ now: Date.now() + 11 * 60 * 1000, toFake: ["Date"] });
    try {
      const res = await POST(
        signed("/api/internal/comms/booking-page", {
          providerProfileId: PROFILE,
          action: "apply",
          confirmToken: json.confirmToken,
        }),
      );
      expect(res.status).toBe(410);
    } finally {
      vi.useRealTimers();
    }
    expect(apply).not.toHaveBeenCalled();
  });

  it("refuses when the page changed since the preview", async () => {
    const { POST, json } = await planToken();
    plan.mockResolvedValue({ ok: true, lines: ["Something else"], noChange: false });
    const res = await POST(
      signed("/api/internal/comms/booking-page", {
        providerProfileId: PROFILE,
        action: "apply",
        confirmToken: json.confirmToken,
      }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("changed since the preview");
    expect(apply).not.toHaveBeenCalled();
  });

  it("passes builder errors through with their status", async () => {
    plan.mockResolvedValue({ ok: false, error: "No service called X.", status: 404 });
    const { POST } = await import("@/app/api/internal/comms/booking-page/route");
    const res = await POST(
      signed("/api/internal/comms/booking-page", {
        providerProfileId: PROFILE,
        action: "plan",
        kind: "services",
        input: [],
      }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "No service called X." });
  });
});

describe("POST /api/internal/comms/profile-photo", () => {
  it("rejects an unsigned request", async () => {
    const { POST } = await import("@/app/api/internal/comms/profile-photo/route");
    const res = await POST(
      new Request("http://localhost/api/internal/comms/profile-photo", {
        method: "POST",
        body: JSON.stringify({ providerProfileId: PROFILE, base64: "AAAA", replace: true }),
      }) as never,
    );
    expect(res.status).toBe(401);
    expect(setLogo).not.toHaveBeenCalled();
  });

  it("decodes the photo and forwards the replace choice", async () => {
    setLogo.mockResolvedValue({ ok: true, applied: false, needsConfirm: true });
    const { POST } = await import("@/app/api/internal/comms/profile-photo/route");
    const res = await POST(
      signed("/api/internal/comms/profile-photo", {
        providerProfileId: PROFILE,
        base64: Buffer.from("hello").toString("base64"),
        fileName: "logo.png",
        replace: false,
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, applied: false, needsConfirm: true });
    const arg = setLogo.mock.calls[0]![0];
    expect(arg).toMatchObject({ providerProfileId: PROFILE, fileName: "logo.png", replace: false });
    expect(Buffer.from(arg.bytes).toString()).toBe("hello");
  });

  it("returns the lib's error status", async () => {
    setLogo.mockResolvedValue({ ok: false, error: "That image is too small.", status: 400 });
    const { POST } = await import("@/app/api/internal/comms/profile-photo/route");
    const res = await POST(
      signed("/api/internal/comms/profile-photo", {
        providerProfileId: PROFILE,
        base64: "AAAA",
        replace: true,
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "That image is too small." });
  });
});

describe("POST /api/internal/comms/job-photos", () => {
  const PATH = "/api/internal/comms/job-photos";
  const b64 = (text: string) => Buffer.from(text).toString("base64");
  const SAVED = {
    ok: true,
    projectId: "project-1",
    name: "Deck stain",
    photos: ["before", "after"],
    published: true,
    bookingPageUrl: "https://village.test/s/x",
  };
  const body = (extra: Record<string, unknown> = {}) => ({
    providerProfileId: PROFILE,
    before: { base64: b64("before-bytes"), fileName: "a.jpg" },
    after: { base64: b64("after-bytes"), fileName: "b.jpg" },
    caption: "Deck stain",
    idempotencyKey: "k".repeat(64),
    ...extra,
  });

  it("rejects an unsigned request", async () => {
    const { POST } = await import("@/app/api/internal/comms/job-photos/route");
    const res = await POST(
      new Request(`http://localhost${PATH}`, { method: "POST", body: JSON.stringify(body()) }) as never,
    );
    expect(res.status).toBe(401);
    expect(addJobPhotos).not.toHaveBeenCalled();
  });

  it("decodes both photos and passes which is before and which is after", async () => {
    addJobPhotos.mockResolvedValue(SAVED);
    const { POST } = await import("@/app/api/internal/comms/job-photos/route");
    const res = await POST(signed(PATH, body()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SAVED);
    const arg = addJobPhotos.mock.calls[0]![0];
    expect(arg).toMatchObject({ providerProfileId: PROFILE, caption: "Deck stain" });
    expect(Buffer.from(arg.before.bytes).toString()).toBe("before-bytes");
    expect(Buffer.from(arg.after.bytes).toString()).toBe("after-bytes");
    expect(arg.after.fileName).toBe("b.jpg");
  });

  it("takes a single job photo", async () => {
    addJobPhotos.mockResolvedValue({ ...SAVED, photos: ["after"] });
    const { POST } = await import("@/app/api/internal/comms/job-photos/route");
    const res = await POST(signed(PATH, body({ before: null })));
    expect(res.status).toBe(200);
    expect(addJobPhotos.mock.calls[0]![0].before).toBeNull();
  });

  it("refuses a request with no photo or no key", async () => {
    const { POST } = await import("@/app/api/internal/comms/job-photos/route");
    expect((await POST(signed(PATH, body({ before: null, after: null })))).status).toBe(400);
    expect((await POST(signed(PATH, body({ idempotencyKey: undefined })))).status).toBe(400);
    expect(addJobPhotos).not.toHaveBeenCalled();
  });

  it("saves again when the earlier card was removed, instead of replaying a result that is no longer true", async () => {
    addJobPhotos.mockResolvedValue(SAVED);
    const { POST } = await import("@/app/api/internal/comms/job-photos/route");
    await POST(signed(PATH, body()));
    projectIsLive.mockResolvedValue(false);
    addJobPhotos.mockResolvedValue({ ...SAVED, projectId: "project-2" });
    const again = await POST(signed(PATH, body()));
    expect(again.status).toBe(200);
    expect((await again.json()).projectId).toBe("project-2");
    expect(projectIsLive).toHaveBeenCalledWith(PROFILE, "project-1");
    expect(addJobPhotos).toHaveBeenCalledTimes(2);
  });

  it("replays the saved result for the same photos instead of adding a second card", async () => {
    projectIsLive.mockResolvedValue(true);
    addJobPhotos.mockResolvedValue(SAVED);
    const { POST } = await import("@/app/api/internal/comms/job-photos/route");
    await POST(signed(PATH, body()));
    const again = await POST(signed(PATH, body()));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(SAVED);
    expect(addJobPhotos).toHaveBeenCalledTimes(1);
  });

  it("returns the lib's error and lets the same photos be tried again", async () => {
    addJobPhotos.mockResolvedValueOnce({ ok: false, error: "That photo didn't open.", status: 400 });
    const { POST } = await import("@/app/api/internal/comms/job-photos/route");
    const res = await POST(signed(PATH, body()));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "That photo didn't open." });

    addJobPhotos.mockResolvedValue(SAVED);
    expect((await POST(signed(PATH, body()))).status).toBe(200);
    expect(addJobPhotos).toHaveBeenCalledTimes(2);
  });
});
