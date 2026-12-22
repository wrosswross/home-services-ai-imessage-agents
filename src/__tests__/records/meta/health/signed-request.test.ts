// @vitest-environment node

import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { parseSignedRequest, readSignedRequestParam } from "@/records/lib/meta/signed-request";

const SECRET = "app-secret";
const b64url = (buf: Buffer) =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function sign(payload: Record<string, unknown>, secret = SECRET): string {
  const encoded = b64url(Buffer.from(JSON.stringify(payload)));
  const sig = b64url(createHmac("sha256", secret).update(encoded).digest());
  return `${sig}.${encoded}`;
}

describe("parseSignedRequest", () => {
  it("verifies Meta's HMAC-SHA256 over the encoded payload and reads user_id", () => {
    const out = parseSignedRequest(
      sign({ algorithm: "HMAC-SHA256", issued_at: 1764000000, user_id: "1234" }),
      SECRET,
    );
    expect(out).toEqual({
      algorithm: "HMAC-SHA256",
      userId: "1234",
      profileId: null,
      issuedAt: 1764000000,
    });
  });

  it("reads a Page's profile_id and treats user_id 0 as none (a Page uninstall)", () => {
    const out = parseSignedRequest(
      sign({ algorithm: "HMAC-SHA256", user_id: "0", profile_id: "page_9" }),
      SECRET,
    );
    expect(out).toMatchObject({ userId: null, profileId: "page_9" });
  });

  it("rejects another secret, a tampered payload, another algorithm and junk", () => {
    expect(
      parseSignedRequest(sign({ algorithm: "HMAC-SHA256", user_id: "1" }, "other"), SECRET),
    ).toBeNull();
    const good = sign({ algorithm: "HMAC-SHA256", user_id: "1" });
    const tampered = `${good.split(".")[0]}.${b64url(Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "2" })))}`;
    expect(parseSignedRequest(tampered, SECRET)).toBeNull();
    expect(parseSignedRequest(sign({ algorithm: "none", user_id: "1" }), SECRET)).toBeNull();
    expect(parseSignedRequest("nodot", SECRET)).toBeNull();
    expect(parseSignedRequest(null, SECRET)).toBeNull();
  });
});

describe("readSignedRequestParam", () => {
  it("reads the form-encoded body Meta posts", async () => {
    const req = new Request("https://x/api/meta/data-deletion", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "signed_request=abc.def",
    });
    await expect(readSignedRequestParam(req)).resolves.toBe("abc.def");
  });
});
