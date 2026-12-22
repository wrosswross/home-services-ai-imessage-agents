import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * QuickBooks tokens at rest (quickbooks_connections access and refresh token
 * ciphertext), the same AES-256-GCM scheme as Meta's (src/lib/meta/token-crypto.ts)
 * with its own 32-byte key from QBO_TOKEN_KEY (base64), so one key leaking or
 * rotating never touches the other. Stored as "v1.<iv>.<tag>.<ciphertext>",
 * each part base64url, so a key or format change later can tell old rows apart.
 */

const VERSION = "v1";
const IV_BYTES = 12;

export class QboTokenKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QboTokenKeyError";
  }
}

/** The key from QBO_TOKEN_KEY; throws when unset or not 32 bytes. Read per call so tests can stub env. */
function readKey(): Buffer {
  const raw = process.env.QBO_TOKEN_KEY?.trim();
  if (!raw) throw new QboTokenKeyError("QBO_TOKEN_KEY is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new QboTokenKeyError("QBO_TOKEN_KEY must be 32 bytes, base64");
  return key;
}

export function encryptQboToken(token: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", readKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), ciphertext]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

/** Throws on a missing key, a wrong key, or a tampered value; never returns a partial token. */
export function decryptQboToken(stored: string): string {
  const [version, iv, tag, ciphertext] = stored.split(".");
  if (version !== VERSION || !iv || !tag || ciphertext === undefined) {
    throw new Error("Unrecognized QuickBooks token format");
  }
  // The connect cookie (connect-session.ts) is sealed with this too, so the input can
  // come from a browser: only a full 16-byte tag is accepted (Node otherwise
  // takes a GCM tag as short as 4 bytes, which is far easier to forge).
  const authTag = Buffer.from(tag, "base64url");
  if (authTag.length !== 16) throw new Error("Unrecognized QuickBooks token format");
  const decipher = createDecipheriv("aes-256-gcm", readKey(), Buffer.from(iv, "base64url"), {
    authTagLength: 16,
  });
  decipher.setAuthTag(authTag);
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}
