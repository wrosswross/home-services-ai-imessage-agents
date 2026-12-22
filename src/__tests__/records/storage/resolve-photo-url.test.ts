import { describe, it, expect } from "vitest";
import { parseStorageRef } from "@/records/lib/storage/resolve-photo-url";

describe("parseStorageRef", () => {
  it("extracts bucket + key from a signed storage URL", () => {
    const url =
      "https://abc.supabase.co/storage/v1/object/sign/banner-photos/user-1/1700000000-banner.png?token=xyz";
    expect(parseStorageRef(url)).toEqual({
      bucket: "banner-photos",
      key: "user-1/1700000000-banner.png",
    });
  });

  it("extracts from a public storage URL", () => {
    const url = "https://abc.supabase.co/storage/v1/object/public/profile-photos/u/p.jpg";
    expect(parseStorageRef(url)).toEqual({
      bucket: "profile-photos",
      key: "u/p.jpg",
    });
  });

  it("decodes percent-encoded keys", () => {
    const url = "https://abc.supabase.co/storage/v1/object/sign/portfolio/u/my%20photo.png?token=t";
    expect(parseStorageRef(url)?.key).toBe("u/my photo.png");
  });

  it("returns null for external (non-storage) URLs", () => {
    expect(parseStorageRef("https://example.com/image.png")).toBeNull();
    expect(parseStorageRef("https://lh3.googleusercontent.com/a/photo")).toBeNull();
  });

  it("returns null for empty / invalid input", () => {
    expect(parseStorageRef(null)).toBeNull();
    expect(parseStorageRef(undefined)).toBeNull();
    expect(parseStorageRef("")).toBeNull();
    expect(parseStorageRef("not a url")).toBeNull();
  });
});
