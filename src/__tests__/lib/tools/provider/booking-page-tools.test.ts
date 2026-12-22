import { beforeEach, describe, expect, it, vi } from "vitest";

const ctxMock = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const client = vi.hoisted(() => ({
  planBookingPageChange: vi.fn(),
  applyBookingPageChange: vi.fn(),
  fetchBookingPageStatus: vi.fn(),
  uploadBookingPageLogo: vi.fn(),
  addBookingPageJobPhotos: vi.fn(),
}));
const facts = vi.hoisted(() => new Map<string, Record<string, unknown>>());
const db = vi.hoisted(() => ({
  attachmentFindFirst: vi.fn(),
  /** Latest owner message (for the default logo photo). */
  latestMessage: vi.fn(),
  /** Owner messages newer than a preview. */
  replies: [] as Date[],
}));
const downloadPhoto = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({ requireCtx: () => ctxMock.current }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/village/booking-page-client", () => ({
  ...client,
  isVillageCallError: (v: unknown) =>
    typeof v === "object" && v !== null && (v as { ok?: unknown }).ok === false,
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: async (id: string) => facts.get(id) ?? {},
  mergeCollectedFacts: async (id: string, patch: Record<string, unknown>) => {
    facts.set(id, { ...(facts.get(id) ?? {}), ...patch });
  },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    messageAttachment: { findFirst: db.attachmentFindFirst },
    message: {
      findFirst: async (args: { where: { createdAt?: { gt: Date } } }) => {
        const since = args.where.createdAt?.gt;
        if (since) {
          return db.replies.some((d) => d > since) ? { id: "reply" } : null;
        }
        return db.latestMessage(args);
      },
    },
  },
}));
vi.mock("@/lib/channels/agentmail/resolve-attachment", () => ({
  resolveAttachmentUrl: vi.fn((url: string) => Promise.resolve(url)),
}));
vi.mock("@/lib/tools/provider/booking-page/download-photo", () => ({
  downloadPhoto,
  MAX_SEND_BYTES: 3 * 1024 * 1024,
}));

import { getBookingPageStatus } from "@/lib/tools/provider/booking-page/get-booking-page-status";
import { setLogo } from "@/lib/tools/provider/booking-page/set-logo";
import { addJobPhotos } from "@/lib/tools/provider/booking-page/add-job-photos";
import { updatePageText } from "@/lib/tools/provider/booking-page/update-page-text";
import { updateServiceArea } from "@/lib/tools/provider/booking-page/update-service-area";
import { updateServices } from "@/lib/tools/provider/booking-page/update-services";
import { saveHoursNow } from "@/lib/tools/provider/booking-page/run-page-change";

type Handler = { handler: (input: unknown, opts: unknown) => Promise<string> };
const run = (tool: unknown, input: unknown) => (tool as Handler).handler(input, {});

const OWNER = {
  tenantId: "tenant-A",
  conversationId: "conv-1",
  mode: "provider_dm",
  channel: "sms",
  actorId: "actor-owner",
  role: "provider",
  participants: [],
  scopedToProviderProfileId: null,
};

const LINES = ["Add Driveway wash, $150 flat"];
/** The owner answers the preview with a new message. */
const ownerReplies = () => db.replies.push(new Date(Date.now() + 1000));

beforeEach(() => {
  vi.clearAllMocks();
  facts.clear();
  db.replies = [];
  ctxMock.current = { ...OWNER };
  client.planBookingPageChange.mockResolvedValue({
    ok: true,
    noChange: false,
    lines: LINES,
    confirmToken: "village-token",
    issuedAt: Date.now(),
  });
  client.applyBookingPageChange.mockResolvedValue({
    ok: true,
    applied: true,
    noChange: false,
    lines: LINES,
  });
});

describe("update_services / update_service_area / update_page_text", () => {
  it("previews with confirmed=false and writes nothing", async () => {
    const out = await run(updateServices, {
      changes: [{ action: "add", name: "Driveway wash", priceCents: 15000 }],
    });
    expect(out).toContain("nothing saved yet");
    expect(out).toContain("- Add Driveway wash, $150 flat");
    expect(client.planBookingPageChange).toHaveBeenCalledWith({
      providerProfileId: "tenant-A",
      kind: "services",
      input: [{ action: "add", name: "Driveway wash", priceCents: 15000 }],
    });
    expect(client.applyBookingPageChange).not.toHaveBeenCalled();
  });

  it("refuses a save in the same turn as its preview", async () => {
    await run(updatePageText, { headline: "Clean driveways" });
    const out = await run(updatePageText, { headline: "Clean driveways", confirmed: true });
    expect(out).toContain("hasn't answered the preview");
    expect(client.applyBookingPageChange).not.toHaveBeenCalled();
  });

  it("saves the stored preview with Village's token after the owner replies", async () => {
    await run(updatePageText, { headline: "Clean driveways" });
    ownerReplies();
    // Whatever the model sends now is ignored: the preview is what saves.
    const out = await run(updatePageText, { headline: "Something else", confirmed: true });
    expect(out.startsWith("OK: Booking page updated.")).toBe(true);
    expect(client.applyBookingPageChange).toHaveBeenCalledWith({
      providerProfileId: "tenant-A",
      confirmToken: "village-token",
    });
    expect(client.planBookingPageChange).toHaveBeenCalledTimes(1);

    // The preview is used up.
    const again = await run(updatePageText, { confirmed: true });
    expect(again).toContain("no preview waiting");
    expect(client.applyBookingPageChange).toHaveBeenCalledTimes(1);
  });

  it("refuses a confirm with no preview", async () => {
    ownerReplies();
    const out = await run(updateServices, { confirmed: true });
    expect(out).toContain("no preview waiting");
    expect(client.applyBookingPageChange).not.toHaveBeenCalled();
  });

  it("keeps previews per chat and per kind", async () => {
    await run(updateServices, { changes: [{ action: "remove", service: "Mulch" }] });
    ownerReplies();
    expect(await run(updateServiceArea, { confirmed: true })).toContain("no preview waiting");
    ctxMock.current = { ...OWNER, conversationId: "conv-other" };
    expect(await run(updateServices, { confirmed: true })).toContain("no preview waiting");
    expect(client.applyBookingPageChange).not.toHaveBeenCalled();
  });

  it("always edits the tenant from the resolved context, never one named in the input", async () => {
    await run(updateServiceArea, { area: "Decatur, GA", providerProfileId: "tenant-B" });
    expect(client.planBookingPageChange).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: "tenant-A", kind: "area" }),
    );
  });

  it("refuses crew, customers, homeowners and parents even if the tool leaks into their turn", async () => {
    for (const [mode, role] of [
      ["crew_dm", "crew"],
      ["team_group", "crew"],
      ["customer_group", "homeowner"],
      ["customer_group", "provider"],
      ["homeowner_dm", "homeowner"],
      ["parent_dm", "parent"],
      ["provider_dm", "crew"],
    ]) {
      ctxMock.current = { ...OWNER, mode, role };
      ownerReplies();
      const out = await run(updateServices, { changes: [{ action: "remove", service: "Mulch" }] });
      expect(out, `${mode}/${role}`).toContain("Only the business owner");
      expect(await run(updateServices, { confirmed: true })).toContain("Only the business owner");
      expect(await run(getBookingPageStatus, {})).toContain("Only the business owner");
      expect(await run(setLogo, { confirmed: true })).toContain("Only the business owner");
    }
    expect(client.planBookingPageChange).not.toHaveBeenCalled();
    expect(client.applyBookingPageChange).not.toHaveBeenCalled();
    expect(client.fetchBookingPageStatus).not.toHaveBeenCalled();
    expect(db.attachmentFindFirst).not.toHaveBeenCalled();
  });

  it("reports Village errors and says nothing changed", async () => {
    client.planBookingPageChange.mockResolvedValue({
      ok: false,
      status: 404,
      error: "No service called Mulch",
    });
    const out = await run(updateServices, { changes: [{ action: "remove", service: "Mulch" }] });
    expect(out).toBe("Couldn't do that: No service called Mulch. Nothing was changed.");
  });

  it("passes a stale-preview refusal through on save", async () => {
    await run(updateServices, { changes: [{ action: "remove", service: "Mulch" }] });
    ownerReplies();
    client.applyBookingPageChange.mockResolvedValue({
      ok: false,
      status: 409,
      error: "The booking page changed since the preview",
    });
    const out = await run(updateServices, { confirmed: true });
    expect(out).toContain("changed since the preview");
  });

  it("asks for input instead of calling Village with nothing", async () => {
    expect(await run(updateServices, { changes: [] })).toContain("Which services");
    expect(await run(updateServiceArea, { area: " " })).toContain("Where do they work");
    expect(await run(updatePageText, {})).toContain("headline");
    expect(client.planBookingPageChange).not.toHaveBeenCalled();
  });
});

describe("get_booking_page_status", () => {
  it("lists what is missing and how to fix each item", async () => {
    client.fetchBookingPageStatus.mockResolvedValue({
      bookingPageUrl: "https://village.example.com/s/ace",
      published: false,
      items: [
        { item: "logo", label: "Logo", done: false, detail: "not set" },
        { item: "services", label: "Services and prices", done: true, detail: "3 services with prices" },
      ],
      missing: ["logo"],
    });
    const out = await run(getBookingPageStatus, {});
    expect(client.fetchBookingPageStatus).toHaveBeenCalledWith("tenant-A");
    expect(out).toContain("https://village.example.com/s/ace (not published yet)");
    expect(out).toContain("- Logo: missing (not set)");
    expect(out).toContain("- Services and prices: done");
    expect(out).toContain("set_logo");
  });
});

describe("set_logo", () => {
  const PHOTO_URL = "https://bucket.blooio.com/m/abc.png";
  const noLogo = {
    bookingPageUrl: null,
    published: false,
    items: [{ item: "logo", label: "Logo", done: false, detail: "not set" }],
    missing: ["logo"],
  };
  const withLogo = { ...noLogo, items: [{ ...noLogo.items[0], done: true }], missing: [] };

  const latestWithPhoto = (body: string, ageMs = 0) => ({
    createdAt: new Date(Date.now() - ageMs),
    body,
    attachments: [{ storageUrl: PHOTO_URL, filename: "abc.png" }],
  });

  beforeEach(() => {
    downloadPhoto.mockResolvedValue(Buffer.from("png-bytes"));
    client.fetchBookingPageStatus.mockResolvedValue(noLogo);
    client.uploadBookingPageLogo.mockResolvedValue({ ok: true, applied: true, replaced: false });
  });

  it("saves right away when the owner's photo message calls it their logo and there is none", async () => {
    db.latestMessage.mockResolvedValue(latestWithPhoto(`here's my logo\n[image: ${PHOTO_URL}]`));
    const out = await run(setLogo, {});
    expect(out.startsWith("OK: Logo saved.")).toBe(true);
    expect(downloadPhoto).toHaveBeenCalledWith(PHOTO_URL);
    expect(client.uploadBookingPageLogo).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: "tenant-A", fileName: "abc.png", replace: false }),
    );
  });

  it("only looks at the owner's latest message in this chat and this tenant", async () => {
    db.latestMessage.mockResolvedValue(latestWithPhoto(`logo [image: ${PHOTO_URL}]`));
    await run(setLogo, {});
    expect(db.latestMessage.mock.calls[0]![0].where).toEqual({
      conversationId: "conv-1",
      direction: "inbound",
      authorActorId: "actor-owner",
      conversation: { tenantId: "tenant-A" },
    });
    expect(db.latestMessage.mock.calls[0]![0].select.attachments.where).toEqual({
      mimeType: { startsWith: "image/" },
    });
  });

  it("ignores a photo older than 15 minutes, or a latest message with no photo", async () => {
    db.latestMessage.mockResolvedValue(latestWithPhoto("logo", 16 * 60 * 1000));
    expect(await run(setLogo, {})).toContain("no recent photo");
    db.latestMessage.mockResolvedValue({ createdAt: new Date(), body: "logo?", attachments: [] });
    expect(await run(setLogo, {})).toContain("no recent photo");
    expect(downloadPhoto).not.toHaveBeenCalled();
  });

  it("asks first when the photo came with no mention of a logo, and saves only after a reply", async () => {
    db.latestMessage.mockResolvedValue(latestWithPhoto(`[image: ${PHOTO_URL}]`));
    const ask = await run(setLogo, {});
    expect(ask).toContain("Want this photo as your logo?");
    expect(client.uploadBookingPageLogo).not.toHaveBeenCalled();

    expect(await run(setLogo, { confirmed: true })).toContain("hasn't answered");
    expect(client.uploadBookingPageLogo).not.toHaveBeenCalled();

    ownerReplies();
    const done = await run(setLogo, { confirmed: true });
    expect(done.startsWith("OK: Logo saved.")).toBe(true);
    expect(client.uploadBookingPageLogo).toHaveBeenCalledWith(
      expect.objectContaining({ replace: true }),
    );
  });

  it("always asks before replacing an existing logo, even when they said logo", async () => {
    client.fetchBookingPageStatus.mockResolvedValue(withLogo);
    db.latestMessage.mockResolvedValue(latestWithPhoto(`new logo [image: ${PHOTO_URL}]`));
    expect(await run(setLogo, {})).toContain("Replace your current logo");
    expect(client.uploadBookingPageLogo).not.toHaveBeenCalled();
  });

  it("finds a named photo only among this owner's messages here", async () => {
    db.attachmentFindFirst.mockResolvedValue({
      storageUrl: PHOTO_URL,
      filename: "abc.png",
      message: { body: `my logo [image: ${PHOTO_URL}]` },
    });
    await run(setLogo, { image: PHOTO_URL });
    expect(db.attachmentFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          storageUrl: PHOTO_URL,
          message: {
            conversationId: "conv-1",
            direction: "inbound",
            authorActorId: "actor-owner",
            conversation: { tenantId: "tenant-A" },
          },
        },
      }),
    );
  });

  it("never downloads a link that isn't a photo the owner sent here", async () => {
    // Behaves like the DB: only an exact, correctly scoped match is found.
    db.attachmentFindFirst.mockImplementation(async (args: { where: Record<string, unknown> }) => {
      const where = args.where as {
        storageUrl?: string;
        message?: { conversationId?: string; authorActorId?: string; conversation?: { tenantId?: string } };
      };
      const scoped =
        where.message?.conversationId === "conv-1" &&
        where.message?.authorActorId === "actor-owner" &&
        where.message?.conversation?.tenantId === "tenant-A";
      return scoped && where.storageUrl === PHOTO_URL
        ? { storageUrl: PHOTO_URL, filename: "abc.png", message: { body: "logo" } }
        : null;
    });
    const out = await run(setLogo, { image: "http://169.254.169.254/latest/meta-data" });
    expect(out).toContain("isn't here");
    expect(downloadPhoto).not.toHaveBeenCalled();
    expect(client.uploadBookingPageLogo).not.toHaveBeenCalled();

    // Sanity: the same mock does find the real photo, so the refusal above
    // comes from the scoped lookup, not from a mock that never matches.
    expect((await run(setLogo, { image: PHOTO_URL })).startsWith("OK:")).toBe(true);
  });

  it("passes download problems and Village errors through without saving", async () => {
    db.latestMessage.mockResolvedValue(latestWithPhoto(`logo [image: ${PHOTO_URL}]`));
    downloadPhoto.mockResolvedValueOnce("That photo is in iPhone HEIC format, which Village can't open.");
    expect(await run(setLogo, {})).toContain("HEIC");
    client.uploadBookingPageLogo.mockResolvedValue({
      ok: false,
      status: 400,
      error: "That image is too small to use as a logo",
    });
    expect(await run(setLogo, {})).toBe(
      "Couldn't save the logo: That image is too small to use as a logo. Nothing was saved.",
    );
  });
});

describe("add_job_photos", () => {
  const BEFORE_URL = "https://bucket.blooio.com/m/before.jpg";
  const AFTER_URL = "https://bucket.blooio.com/m/after.jpg";
  const SENT_AT = new Date("2026-11-18T15:00:00Z");
  const SAVED = {
    ok: true,
    projectId: "project-1",
    name: "Driveway wash in Decatur",
    photos: ["before", "after"],
    published: true,
    bookingPageUrl: "https://village.example.com/s/patel",
  };

  /** Behaves like the DB: only this owner's photos in this chat are found. */
  const ownerSent = (
    photos: Record<string, { body: string; createdAt?: Date; stored?: Array<{ storageUrl: string }> }>,
  ) =>
    db.attachmentFindFirst.mockImplementation(
      async (args: {
        where: {
          storageUrl: string;
          message: { conversationId: string; authorActorId: string; conversation: { tenantId: string } };
        };
      }) => {
        const { storageUrl, message } = args.where;
        const scoped =
          message.conversationId === "conv-1" &&
          message.authorActorId === "actor-owner" &&
          message.conversation.tenantId === "tenant-A";
        const hit = scoped ? photos[storageUrl] : undefined;
        return hit
          ? {
              storageUrl,
              filename: storageUrl.split("/").pop(),
              message: {
                body: hit.body,
                createdAt: hit.createdAt ?? SENT_AT,
                attachments: hit.stored ?? [],
              },
            }
          : null;
      },
    );
  const BOTH_BODY = `before and after from today [image: ${BEFORE_URL}] [image: ${AFTER_URL}]`;
  const STORED = [{ storageUrl: BEFORE_URL }, { storageUrl: AFTER_URL }];
  const bothInOneMessage = () =>
    ownerSent({
      [BEFORE_URL]: { body: BOTH_BODY, stored: STORED },
      [AFTER_URL]: { body: BOTH_BODY, stored: STORED },
    });

  beforeEach(() => {
    downloadPhoto.mockImplementation(async (url: string) => Buffer.from(`bytes:${url}`));
    client.addBookingPageJobPhotos.mockResolvedValue(SAVED);
  });

  it("previews first: says which photo is the before and which is the after, and saves nothing", async () => {
    bothInOneMessage();
    const out = await run(addJobPhotos, {
      before: BEFORE_URL,
      after: AFTER_URL,
      caption: "Driveway wash in Decatur",
    });
    expect(out).toContain("Nothing saved yet");
    expect(out).toContain("- Before: the first photo they sent");
    expect(out).toContain("- After: the second photo they sent");
    expect(out).toContain('"Driveway wash in Decatur"');
    expect(out).toContain("where anyone can see it");
    expect(downloadPhoto).not.toHaveBeenCalled();
    expect(client.addBookingPageJobPhotos).not.toHaveBeenCalled();
  });

  it("describes a swapped pair by when each photo was really sent", async () => {
    bothInOneMessage();
    const out = await run(addJobPhotos, { before: AFTER_URL, after: BEFORE_URL });
    expect(out).toContain("- Before: the second photo they sent");
    expect(out).toContain("- After: the first photo they sent");
  });

  it("orders photos from two different messages by time", async () => {
    ownerSent({
      [BEFORE_URL]: { body: `[image: ${BEFORE_URL}]`, createdAt: new Date("2026-11-18T09:00:00Z") },
      [AFTER_URL]: { body: `[image: ${AFTER_URL}]`, createdAt: new Date("2026-11-18T16:00:00Z") },
    });
    const out = await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL });
    expect(out).toContain("- Before: the first photo they sent");
  });

  it("orders two photos from one email by how they were stored, since email bodies carry no markers", async () => {
    const stored = [{ storageUrl: BEFORE_URL }, { storageUrl: AFTER_URL }];
    ownerSent({
      [BEFORE_URL]: { body: "before and after attached", stored },
      [AFTER_URL]: { body: "before and after attached", stored },
    });
    const out = await run(addJobPhotos, { before: AFTER_URL, after: BEFORE_URL });
    expect(out).toContain("- Before: the second photo they sent");
  });

  it("never states an order it does not know", async () => {
    ownerSent({ [BEFORE_URL]: { body: "photos" }, [AFTER_URL]: { body: "photos" } });
    const out = await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL });
    expect(out).toContain("can't tell which of those two photos was sent first");
    expect(out).toContain("Nothing was saved");
    expect(out).not.toContain("the first photo they sent");
    // No preview is left behind for a later "yes" to save.
    ownerReplies();
    expect(await run(addJobPhotos, { confirmed: true })).toContain("no photo preview waiting");
    expect(client.addBookingPageJobPhotos).not.toHaveBeenCalled();
  });

  it("refuses a save in the same turn, then saves exactly the previewed photos after the owner replies", async () => {
    bothInOneMessage();
    await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL, caption: "Driveway wash in Decatur" });

    expect(await run(addJobPhotos, { confirmed: true })).toContain("hasn't answered");
    expect(client.addBookingPageJobPhotos).not.toHaveBeenCalled();

    ownerReplies();
    // The caption on the confirm call is ignored: the stored preview wins.
    const done = await run(addJobPhotos, {
      confirmed: true,
      before: BEFORE_URL,
      after: AFTER_URL,
      caption: "something else",
    });
    expect(
      done.startsWith(
        'OK: Before and after (before: the first photo they sent) added to their booking page as "Driveway wash in Decatur".',
      ),
    ).toBe(true);
    expect(done).toContain("https://village.example.com/s/patel");
    expect(done).toContain("Booking page > Portfolio");

    // Two photos share one signed request, so each gets half the size budget.
    expect(downloadPhoto).toHaveBeenCalledWith(BEFORE_URL, { maxSendBytes: 1572864, jobPhoto: true });
    expect(downloadPhoto).toHaveBeenCalledWith(AFTER_URL, { maxSendBytes: 1572864, jobPhoto: true });
    const sent = client.addBookingPageJobPhotos.mock.calls[0]![0];
    expect(sent).toMatchObject({
      providerProfileId: "tenant-A",
      caption: "Driveway wash in Decatur",
      before: { fileName: "before.jpg" },
      after: { fileName: "after.jpg" },
    });
    expect(Buffer.from(sent.before.base64, "base64").toString()).toBe(`bytes:${BEFORE_URL}`);
    expect(Buffer.from(sent.after.base64, "base64").toString()).toBe(`bytes:${AFTER_URL}`);
    expect(sent.idempotencyKey).toMatch(/^[0-9a-f]{64}$/);

    // The preview is used up: a second confirm needs a new one.
    expect(await run(addJobPhotos, { confirmed: true })).toContain("no photo preview waiting");
  });

  it("refuses a confirm that swaps or changes the photos, instead of saving the rejected order with OK", async () => {
    bothInOneMessage();
    await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL });
    ownerReplies(); // "other way around, go ahead"
    const out = await run(addJobPhotos, { before: AFTER_URL, after: BEFORE_URL, confirmed: true });
    expect(out.startsWith("OK")).toBe(false);
    expect(out).toContain("Not saved");
    expect(client.addBookingPageJobPhotos).not.toHaveBeenCalled();
    // The rejected preview is gone too.
    expect(await run(addJobPhotos, { confirmed: true })).toContain("no photo preview waiting");
  });

  it("a new attempt, even a refused one, drops the earlier preview", async () => {
    bothInOneMessage();
    await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL });
    db.latestMessage.mockResolvedValue({
      createdAt: new Date(),
      body: "three",
      attachments: [1, 2, 3].map((n) => ({ storageUrl: `https://bucket.blooio.com/m/${n}.jpg`, filename: `${n}.jpg` })),
    });
    expect(await run(addJobPhotos, {})).toContain("more than two photos");
    ownerReplies();
    expect(await run(addJobPhotos, { confirmed: true })).toContain("no photo preview waiting");
    expect(client.addBookingPageJobPhotos).not.toHaveBeenCalled();
  });

  it("will not save a preview older than 30 minutes", async () => {
    bothInOneMessage();
    await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL });
    const stored = facts.get("conv-1")!.pending_booking_page_job_photos as { issuedAt: number };
    stored.issuedAt = Date.now() - 31 * 60 * 1000;
    ownerReplies();
    expect(await run(addJobPhotos, { confirmed: true })).toContain("too old to save");
    expect(client.addBookingPageJobPhotos).not.toHaveBeenCalled();
  });

  it("the preview says when each photo was sent and with what words, so a wrong photo is noticed", async () => {
    ownerSent({
      [BEFORE_URL]: {
        body: `home depot receipt [image: ${BEFORE_URL}]`,
        createdAt: new Date(Date.now() - 6 * 60 * 60 * 1000),
      },
      [AFTER_URL]: { body: `[image: ${AFTER_URL}]`, createdAt: new Date() },
    });
    const out = await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL });
    expect(out).toContain('- Before: the first photo they sent (sent 6 hours ago with the words "home depot receipt")');
    expect(out).toContain("- After: the second photo they sent (sent just now with no words)");
  });

  it("a different title is a different save, not a replay of the first", async () => {
    bothInOneMessage();
    const keyFor = async (caption?: string) => {
      await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL, caption });
      db.replies.push(new Date(Date.now() + 60_000 + db.replies.length * 1000));
      await run(addJobPhotos, { confirmed: true });
      return client.addBookingPageJobPhotos.mock.calls.at(-1)![0].idempotencyKey;
    };
    expect(await keyFor("Deck stain")).not.toBe(await keyFor("Fence repair"));
  });

  it("uses the same key for the same photos, so a retry cannot add a second card", async () => {
    bothInOneMessage();
    for (let i = 0; i < 2; i += 1) {
      await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL });
      ownerReplies();
      db.replies.push(new Date(Date.now() + 5000 * (i + 1)));
      await run(addJobPhotos, { confirmed: true });
    }
    const [first, second] = client.addBookingPageJobPhotos.mock.calls.map((c) => c[0].idempotencyKey);
    expect(first).toBe(second);
  });

  it("takes one finished-job photo and asks before adding it", async () => {
    ownerSent({ [AFTER_URL]: { body: `add this to my page [image: ${AFTER_URL}]` } });
    client.addBookingPageJobPhotos.mockResolvedValue({ ...SAVED, name: "Recent job", photos: ["after"] });
    const ask = await run(addJobPhotos, { before: AFTER_URL });
    expect(ask).toContain("One photo, shown on its own");
    expect(ask).toContain("Add this photo to your booking page?");

    ownerReplies();
    const done = await run(addJobPhotos, { confirmed: true });
    expect(done.startsWith('OK: Photo added to their booking page as "Recent job".')).toBe(true);
    expect(downloadPhoto).toHaveBeenCalledWith(AFTER_URL, { maxSendBytes: 3145728, jobPhoto: true });
    expect(client.addBookingPageJobPhotos.mock.calls[0]![0]).toMatchObject({ before: null });
  });

  it("with no URLs, uses the two photos in the owner's latest message, in the order sent", async () => {
    db.latestMessage.mockResolvedValue({
      createdAt: new Date(),
      body: BOTH_BODY,
      // The query orders rows by when they were stored, which is the order sent.
      attachments: [
        { storageUrl: BEFORE_URL, filename: "before.jpg" },
        { storageUrl: AFTER_URL, filename: "after.jpg" },
      ],
    });
    const out = await run(addJobPhotos, {});
    expect(out).toContain("- Before: the first photo they sent");
    expect(db.latestMessage.mock.calls[0]![0].where).toEqual({
      conversationId: "conv-1",
      direction: "inbound",
      authorActorId: "actor-owner",
      conversation: { tenantId: "tenant-A" },
    });

    ownerReplies();
    await run(addJobPhotos, { confirmed: true });
    const sent = client.addBookingPageJobPhotos.mock.calls[0]![0];
    expect(sent.before.fileName).toBe("before.jpg");
    expect(sent.after.fileName).toBe("after.jpg");
  });

  it("with no URLs, ignores old photos and asks when there are more than two", async () => {
    db.latestMessage.mockResolvedValue({
      createdAt: new Date(Date.now() - 16 * 60 * 1000),
      body: BOTH_BODY,
      attachments: [{ storageUrl: AFTER_URL, filename: "after.jpg" }],
    });
    expect(await run(addJobPhotos, {})).toContain("no recent photo");

    db.latestMessage.mockResolvedValue({
      createdAt: new Date(),
      body: "three",
      attachments: [1, 2, 3].map((n) => ({ storageUrl: `https://bucket.blooio.com/m/${n}.jpg`, filename: `${n}.jpg` })),
    });
    expect(await run(addJobPhotos, {})).toContain("more than two photos");
    expect(facts.get("conv-1")?.pending_booking_page_job_photos ?? null).toBeNull();
  });

  it("never downloads a link that isn't a photo this owner sent in this chat", async () => {
    bothInOneMessage();
    const out = await run(addJobPhotos, {
      before: BEFORE_URL,
      after: "http://169.254.169.254/latest/meta-data",
    });
    expect(out).toContain("isn't here");
    ownerReplies();
    expect(await run(addJobPhotos, { confirmed: true })).toContain("no photo preview waiting");
    expect(downloadPhoto).not.toHaveBeenCalled();
    expect(client.addBookingPageJobPhotos).not.toHaveBeenCalled();
  });

  it("refuses the same photo as both before and after", async () => {
    bothInOneMessage();
    expect(await run(addJobPhotos, { before: BEFORE_URL, after: BEFORE_URL })).toContain("same photo");
  });

  it("refuses crew and customers even if the tool leaks into their turn", async () => {
    bothInOneMessage();
    ctxMock.current = { ...OWNER, mode: "crew_dm", role: "crew" };
    expect(await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL })).toContain(
      "Only the business owner",
    );
    expect(db.attachmentFindFirst).not.toHaveBeenCalled();
  });

  it("never reports OK when a download or Village fails, and says nothing was added", async () => {
    bothInOneMessage();
    const confirm = async () => {
      await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL });
      db.replies.push(new Date(Date.now() + 60_000 + db.replies.length * 1000));
      return run(addJobPhotos, { confirmed: true });
    };

    downloadPhoto.mockImplementationOnce(async () => Buffer.from("ok")).mockImplementationOnce(async () => "That photo is in iPhone HEIC format, which Village can't open.");
    const heic = await confirm();
    expect(heic.startsWith("OK")).toBe(false);
    expect(heic).toContain("The after photo: That photo is in iPhone HEIC format");
    expect(heic).toContain("Nothing was added to the page.");
    expect(client.addBookingPageJobPhotos).not.toHaveBeenCalled();

    downloadPhoto.mockRejectedValueOnce(new Error("HTTP 404"));
    const gone = await confirm();
    expect(gone).toContain("The before photo: Couldn't download that photo");

    client.addBookingPageJobPhotos.mockResolvedValue({ ok: false, status: 503, error: "Internal API is not configured" });
    const down = await confirm();
    expect(down.startsWith("OK")).toBe(false);
    expect(down).toContain("Couldn't add the photos");
    expect(down).toContain("Nothing was saved");
    expect(down).not.toContain("not configured");

    // Mid-save or timed out: neither "added" nor "nothing was saved" is known.
    client.addBookingPageJobPhotos.mockResolvedValue({ ok: false, status: 409, error: "Those photos are still being saved." });
    const unsure = await confirm();
    expect(unsure.startsWith("Not confirmed")).toBe(true);
    expect(unsure).not.toContain("Nothing was saved");
  });

  it("says when the page isn't published instead of claiming customers can see it", async () => {
    bothInOneMessage();
    client.addBookingPageJobPhotos.mockResolvedValue({ ...SAVED, published: false, bookingPageUrl: null });
    await run(addJobPhotos, { before: BEFORE_URL, after: AFTER_URL });
    ownerReplies();
    const done = await run(addJobPhotos, { confirmed: true });
    expect(done.startsWith("OK:")).toBe(true);
    expect(done).toContain("isn't published yet");
  });
});

describe("Village setup faults (Nov 2 QA: 'service wasn't configured' / 'lacked permission')", () => {
  const NOT_CONFIGURED = { ok: false, status: 503, error: "Village booking page API is not configured" };
  const PHOTO_URL = "https://bucket.blooio.com/m/abc.png";

  const expectHonestSetupText = (out: string) => {
    expect(out).toContain("isn't working on Village's side");
    expect(out).toContain("not their account, plan, permissions, or settings");
    expect(out).toContain("Village app under Booking page");
    expect(out).not.toContain("not configured");
  };

  it("set_logo stops before asking, and never claims a logo is already in place", async () => {
    db.latestMessage.mockResolvedValue({
      createdAt: new Date(),
      body: `here's my logo [image: ${PHOTO_URL}]`,
      attachments: [{ storageUrl: PHOTO_URL, filename: "abc.jpg" }],
    });
    client.fetchBookingPageStatus.mockResolvedValue(NOT_CONFIGURED);
    const out = await run(setLogo, {});
    expectHonestSetupText(out);
    expect(out).toContain("Nothing was saved.");
    expect(out).not.toContain("already have a logo");
    expect(client.uploadBookingPageLogo).not.toHaveBeenCalled();
    expect(facts.get("conv-1")?.pending_booking_page_logo).toBeUndefined();
  });

  it("set_logo maps a refused upload the same way", async () => {
    db.latestMessage.mockResolvedValue({
      createdAt: new Date(),
      body: `logo [image: ${PHOTO_URL}]`,
      attachments: [{ storageUrl: PHOTO_URL, filename: "abc.jpg" }],
    });
    downloadPhoto.mockResolvedValue(Buffer.from("jpg-bytes"));
    client.fetchBookingPageStatus.mockResolvedValue({
      bookingPageUrl: null,
      published: false,
      items: [{ item: "logo", label: "Logo", done: false, detail: "not set" }],
      missing: ["logo"],
    });
    client.uploadBookingPageLogo.mockResolvedValue({ ok: false, status: 401, error: "Unauthorized" });
    const out = await run(setLogo, {});
    expectHonestSetupText(out);
    expect(out).not.toContain("Unauthorized");
  });

  it("hours by text: a refused call is a Village problem, not a permission the owner lacks", async () => {
    client.planBookingPageChange.mockResolvedValue({ ok: false, status: 401, error: "Unauthorized" });
    const out = await saveHoursNow(OWNER as never, { mode: "replace", windows: [], closedDays: [6] });
    expect(out.startsWith("Couldn't save the hours:")).toBe(true);
    expectHonestSetupText(out);
    expect(out).toContain("Nothing was changed.");
    expect(client.applyBookingPageChange).not.toHaveBeenCalled();
  });

  it("previews and status reads say the same, and a 5xx reads as temporary", async () => {
    client.planBookingPageChange.mockResolvedValue(NOT_CONFIGURED);
    expectHonestSetupText(await run(updatePageText, { headline: "Clean driveways" }));

    client.fetchBookingPageStatus.mockResolvedValue({ ok: false, status: 403, error: "Forbidden" });
    const status = await run(getBookingPageStatus, {});
    expectHonestSetupText(status);
    expect(status).toContain("Do not guess what is missing.");

    client.planBookingPageChange.mockResolvedValue({
      ok: false,
      status: 502,
      error: "Village is not answering right now",
    });
    const temp = await run(updatePageText, { headline: "Clean driveways" });
    expect(temp).toContain("temporary problem on Village's side");
    expect(temp).not.toContain("permissions");
  });
});
