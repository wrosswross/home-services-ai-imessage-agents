import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

const profileFindUnique = vi.fn();
const projectCreate = vi.fn();
const projectFindFirst = vi.fn();
const upload = vi.fn();
const createSignedUrl = vi.fn();
const remove = vi.fn();
const from = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) },
    portfolioProject: {
      create: (...a: unknown[]) => projectCreate(...a),
      findFirst: (...a: unknown[]) => projectFindFirst(...a),
    },
  },
}));
const normalizeFails = vi.hoisted(() => ({ on: false }));
vi.mock("@/records/lib/images/normalize-upload-image", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/records/lib/images/normalize-upload-image")>();
  return {
    ...actual,
    normalizeUploadImage: async (...args: Parameters<typeof actual.normalizeUploadImage>) => {
      if (normalizeFails.on) throw new actual.ImageNormalizeError();
      return actual.normalizeUploadImage(...args);
    },
  };
});
vi.mock("@/records/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({ storage: { from: (...a: unknown[]) => from(...a) } }),
}));
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.test/" }));

import {
  addJobPhotosFromBytes,
  jobPhotosProjectIsLive,
  jobPhotosTitle,
} from "@/records/lib/booking-page/job-photos";

const PROFILE = "11111111-1111-4111-8111-111111111111";
const signedFor = (key: string) =>
  `https://x.supabase.co/storage/v1/object/sign/portfolio/${key}?token=t`;

async function jpeg(size: number, withGps = false): Promise<Uint8Array> {
  let img = sharp({
    create: { width: size, height: size, channels: 3, background: { r: 90, g: 90, b: 90 } },
  }).jpeg();
  if (withGps) {
    img = img.withExif({ IFD3: { GPSLatitudeRef: "N", GPSLatitude: "33/1 44/1 56/1" } });
  }
  return new Uint8Array(await img.toBuffer());
}

beforeEach(() => {
  vi.clearAllMocks();
  normalizeFails.on = false;
  from.mockReturnValue({ upload, createSignedUrl, remove });
  upload.mockResolvedValue({ error: null });
  remove.mockResolvedValue({ data: [], error: null });
  createSignedUrl.mockImplementation(async (key: string) => ({
    data: { signedUrl: signedFor(key) },
    error: null,
  }));
  profileFindUnique.mockResolvedValue({
    userId: "user-1",
    slug: "patel-plumbing",
    storefrontEnabled: true,
  });
  projectCreate.mockResolvedValue({ id: "project-1" });
});

describe("jobPhotosTitle", () => {
  it("uses a short caption as the card title", () => {
    expect(jobPhotosTitle("  Driveway   wash in Decatur ", ["before", "after"])).toEqual({
      name: "Driveway wash in Decatur",
      description: null,
    });
  });

  it("falls back to a plain title, and keeps a long caption as the description", () => {
    expect(jobPhotosTitle(null, ["before", "after"]).name).toBe("Before and after");
    expect(jobPhotosTitle("", ["after"]).name).toBe("Recent job");
    const long = "x".repeat(400);
    expect(jobPhotosTitle(long, ["after"])).toEqual({ name: "Recent job", description: long });
  });
});

describe("jobPhotosProjectIsLive", () => {
  it("only counts this provider's own project while it has not been removed", async () => {
    projectFindFirst.mockResolvedValueOnce({ id: "project-1" }).mockResolvedValueOnce(null);
    expect(await jobPhotosProjectIsLive(PROFILE, "project-1")).toBe(true);
    expect(await jobPhotosProjectIsLive(PROFILE, "project-1")).toBe(false);
    expect(projectFindFirst).toHaveBeenCalledWith({
      where: { id: "project-1", providerProfileId: PROFILE, isActive: true },
      select: { id: true },
    });
  });
});

describe("addJobPhotosFromBytes", () => {
  it("stores a before and after in the private portfolio bucket and creates the public project", async () => {
    const result = await addJobPhotosFromBytes({
      providerProfileId: PROFILE,
      before: { bytes: await jpeg(400), fileName: "IMG 0001.JPG" },
      after: { bytes: await jpeg(500), fileName: "IMG 0002.JPG" },
      caption: "Driveway wash in Decatur",
    });

    expect(from).toHaveBeenCalledWith("portfolio");
    expect(upload).toHaveBeenCalledTimes(2);
    const [beforeKey, , beforeOpts] = upload.mock.calls[0]!;
    const [afterKey] = upload.mock.calls[1]!;
    expect(beforeKey).toMatch(/^user-1\/\d+-before-IMG_0001\.jpg$/);
    expect(afterKey).toMatch(/^user-1\/\d+-after-IMG_0002\.jpg$/);
    expect(beforeOpts).toEqual({ contentType: "image/jpeg", upsert: false });
    expect(createSignedUrl).toHaveBeenCalledWith(beforeKey, 60 * 60 * 24 * 365 * 10);

    expect(projectCreate).toHaveBeenCalledWith({
      data: {
        providerProfileId: PROFILE,
        name: "Driveway wash in Decatur",
        description: null,
        mediaKind: "before_after",
        beforePhotoUrl: signedFor(beforeKey as string),
        afterPhotoUrl: signedFor(afterKey as string),
        isPublic: true,
      },
      select: { id: true },
    });
    expect(result).toEqual({
      ok: true,
      projectId: "project-1",
      name: "Driveway wash in Decatur",
      photos: ["before", "after"],
      published: true,
      bookingPageUrl: "https://village.test/s/patel-plumbing",
    });
  });

  it("saves a single job photo with only that side filled", async () => {
    const result = await addJobPhotosFromBytes({
      providerProfileId: PROFILE,
      after: { bytes: await jpeg(400) },
    });

    expect(upload).toHaveBeenCalledTimes(1);
    const data = projectCreate.mock.calls[0]![0].data;
    expect(data).toMatchObject({ name: "Recent job", beforePhotoUrl: null });
    expect(data.afterPhotoUrl).toContain("/portfolio/user-1/");
    expect(result).toMatchObject({ ok: true, photos: ["after"] });
  });

  it("strips EXIF (GPS of the customer's home) before storing", async () => {
    await addJobPhotosFromBytes({
      providerProfileId: PROFILE,
      after: { bytes: await jpeg(400, true) },
    });
    const stored = upload.mock.calls[0]![1] as Uint8Array;
    expect((await sharp(stored).metadata()).exif).toBeUndefined();
  });

  it("never uploads original bytes when re-encoding fails", async () => {
    normalizeFails.on = true;
    const result = await addJobPhotosFromBytes({
      providerProfileId: PROFILE,
      after: { bytes: await jpeg(400) },
    });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(upload).not.toHaveBeenCalled();
    expect(projectCreate).not.toHaveBeenCalled();
  });

  it("stores nothing when either photo is bad, and says which one", async () => {
    const result = await addJobPhotosFromBytes({
      providerProfileId: PROFILE,
      before: { bytes: await jpeg(400) },
      after: { bytes: new TextEncoder().encode("%PDF-1.4 fake") },
    });
    expect(result).toMatchObject({
      ok: false,
      status: 400,
      error: expect.stringContaining("The after photo"),
    });
    expect(upload).not.toHaveBeenCalled();
    expect(projectCreate).not.toHaveBeenCalled();
  });

  it("rejects photos too small for the page and HEIC", async () => {
    expect(
      await addJobPhotosFromBytes({ providerProfileId: PROFILE, after: { bytes: await jpeg(80) } }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("too small") });
    const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypheic"), 0, 0, 0, 0]);
    expect(
      await addJobPhotosFromBytes({ providerProfileId: PROFILE, after: { bytes: heic } }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("HEIC") });
  });

  it("removes the first file and creates no project when the second upload fails", async () => {
    upload.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({
      error: { message: "bucket down" },
    });
    const result = await addJobPhotosFromBytes({
      providerProfileId: PROFILE,
      before: { bytes: await jpeg(400) },
      after: { bytes: await jpeg(400) },
    });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(remove).toHaveBeenCalledWith([upload.mock.calls[0]![0]]);
    expect(projectCreate).not.toHaveBeenCalled();
  });

  it("removes the files when the project row cannot be created", async () => {
    projectCreate.mockRejectedValue(new Error("db down"));
    const result = await addJobPhotosFromBytes({
      providerProfileId: PROFILE,
      after: { bytes: await jpeg(400) },
    });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("reports an unpublished page so nobody is told customers can see it", async () => {
    profileFindUnique.mockResolvedValue({ userId: "user-1", slug: null, storefrontEnabled: false });
    const result = await addJobPhotosFromBytes({
      providerProfileId: PROFILE,
      after: { bytes: await jpeg(400) },
    });
    expect(result).toMatchObject({ ok: true, published: false, bookingPageUrl: null });
  });

  it("needs at least one photo and a real profile", async () => {
    expect(await addJobPhotosFromBytes({ providerProfileId: PROFILE })).toMatchObject({
      ok: false,
      status: 400,
    });
    profileFindUnique.mockResolvedValue(null);
    expect(
      await addJobPhotosFromBytes({ providerProfileId: PROFILE, after: { bytes: await jpeg(400) } }),
    ).toMatchObject({ ok: false, status: 404 });
  });
});
