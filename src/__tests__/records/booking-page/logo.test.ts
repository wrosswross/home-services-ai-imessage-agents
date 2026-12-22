import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

const profileFindUnique = vi.fn();
const profileUpdate = vi.fn();
const upload = vi.fn();
const createSignedUrl = vi.fn();
const from = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: {
      findUnique: (...a: unknown[]) => profileFindUnique(...a),
      update: (...a: unknown[]) => profileUpdate(...a),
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

import { setLogoFromBytes, validateLogoBytes } from "@/records/lib/booking-page/logo";

const PROFILE = "11111111-1111-4111-8111-111111111111";
const SIGNED =
  "https://x.supabase.co/storage/v1/object/sign/profile-photos/user-1/1-logo.png?token=t";

async function png(size: number): Promise<Uint8Array> {
  const buf = await sharp({
    create: { width: size, height: size, channels: 3, background: { r: 10, g: 120, b: 60 } },
  })
    .png()
    .toBuffer();
  return new Uint8Array(buf);
}

beforeEach(() => {
  vi.clearAllMocks();
  normalizeFails.on = false;
  from.mockReturnValue({ upload, createSignedUrl });
  upload.mockResolvedValue({ error: null });
  createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED }, error: null });
  profileFindUnique.mockResolvedValue({ userId: "user-1", profilePhotoUrl: null });
});

describe("validateLogoBytes", () => {
  it("accepts a real photo and trusts the bytes over the reported type", async () => {
    expect(await validateLogoBytes(await png(200))).toEqual({ ok: true, mime: "image/png" });
  });

  it("rejects files that are not photos, tiny images and empty bodies", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.4 fake");
    expect((await validateLogoBytes(pdf)).ok).toBe(false);
    expect(await validateLogoBytes(await png(20))).toMatchObject({
      ok: false,
      error: expect.stringContaining("too small"),
    });
    expect((await validateLogoBytes(new Uint8Array())).ok).toBe(false);
    // A JPEG header with garbage after it does not decode.
    expect(
      await validateLogoBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5])),
    ).toMatchObject({ ok: false, error: expect.stringContaining("didn't open") });
  });
});

describe("HEIC and oversized images", () => {
  it("explains HEIC photos instead of failing silently", async () => {
    const heic = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypheic"), 0, 0, 0, 0]);
    expect(await validateLogoBytes(heic)).toEqual({
      ok: false,
      error: expect.stringContaining("HEIC"),
    });
  });

  it("refuses images over the pixel limit before decoding them", async () => {
    // A tiny PNG whose header claims 10000 x 10000 (a decompression bomb shape).
    const buf = Buffer.from(await png(100));
    buf.writeUInt32BE(10_000, 16);
    buf.writeUInt32BE(10_000, 20);
    expect(await validateLogoBytes(new Uint8Array(buf))).toMatchObject({ ok: false });
  });
});

describe("setLogoFromBytes", () => {
  it("never uploads the original bytes when re-encoding fails (keeps EXIF/GPS out)", async () => {
    normalizeFails.on = true;
    const result = await setLogoFromBytes({
      providerProfileId: PROFILE,
      bytes: await png(300),
      replace: false,
    });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(upload).not.toHaveBeenCalled();
    expect(profileUpdate).not.toHaveBeenCalled();
  });

  it("stores a first logo in the private profile-photos bucket under the owner", async () => {
    const result = await setLogoFromBytes({
      providerProfileId: PROFILE,
      bytes: await png(300),
      fileName: "IMG 0001.PNG",
      replace: false,
    });
    expect(result).toEqual({ ok: true, applied: true, replaced: false });
    expect(from).toHaveBeenCalledWith("profile-photos");
    const [key, , opts] = upload.mock.calls[0]!;
    expect(key).toMatch(/^user-1\/\d+-IMG_0001\.png$/);
    expect(opts).toEqual({ contentType: "image/png", upsert: false });
    expect(createSignedUrl).toHaveBeenCalledWith(key, 60 * 60 * 24 * 365 * 10);
    expect(profileUpdate).toHaveBeenCalledWith({
      where: { id: PROFILE },
      data: { profilePhotoUrl: SIGNED },
    });
  });

  it("asks before replacing an existing logo, and replaces once confirmed", async () => {
    profileFindUnique.mockResolvedValue({ userId: "user-1", profilePhotoUrl: "https://old" });
    const ask = await setLogoFromBytes({
      providerProfileId: PROFILE,
      bytes: await png(300),
      replace: false,
    });
    expect(ask).toEqual({ ok: true, applied: false, needsConfirm: true });
    expect(upload).not.toHaveBeenCalled();
    expect(profileUpdate).not.toHaveBeenCalled();

    const done = await setLogoFromBytes({
      providerProfileId: PROFILE,
      bytes: await png(300),
      replace: true,
    });
    expect(done).toEqual({ ok: true, applied: true, replaced: true });
    expect(profileUpdate).toHaveBeenCalledTimes(1);
  });

  it("does not touch the profile when storage fails", async () => {
    upload.mockResolvedValue({ error: { message: "bucket down" } });
    const result = await setLogoFromBytes({
      providerProfileId: PROFILE,
      bytes: await png(300),
      replace: false,
    });
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(profileUpdate).not.toHaveBeenCalled();
  });

  it("returns not found for an unknown profile", async () => {
    profileFindUnique.mockResolvedValue(null);
    const result = await setLogoFromBytes({
      providerProfileId: PROFILE,
      bytes: await png(300),
      replace: true,
    });
    expect(result).toMatchObject({ ok: false, status: 404 });
  });
});
