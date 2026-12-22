import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Page access tokens at rest (meta_page_connections.token_ciphertext).
 * AES-256-GCM with a 32-byte key from META_TOKEN_KEY (base64). Stored as
 * "v1.<iv>.<tag>.<ciphertext>", each part base64url, so a key or format change
 * later can tell old rows apart.
 */

const VERSION = "v1";
const IV_BYTES = 12;

export class MetaTokenKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetaTokenKeyError";
  }
}

/** The key from META_TOKEN_KEY; throws when unset or not 32 bytes. Read per call so tests can stub env. */
function readKey(): Buffer {
  const raw = process.env.META_TOKEN_KEY?.trim();
  if (!raw) throw new MetaTokenKeyError("META_TOKEN_KEY is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new MetaTokenKeyError("META_TOKEN_KEY must be 32 bytes, base64");
  return key;
}

export function encryptMetaToken(token: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", readKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), ciphertext]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

/** Throws on a missing key, a wrong key, or a tampered value; never returns a partial token. */
export function decryptMetaToken(stored: string): string {
  const [version, iv, tag, ciphertext] = stored.split(".");
  if (version !== VERSION || !iv || !tag || ciphertext === undefined) {
    throw new Error("Unrecognized Meta token format");
  }
  // The connect cookie (session.ts) is sealed with this too, so the input can
  // come from a browser: only a full 16-byte tag is accepted (Node otherwise
  // takes a GCM tag as short as 4 bytes, which is far easier to forge).
  const authTag = Buffer.from(tag, "base64url");
  if (authTag.length !== 16) throw new Error("Unrecognized Meta token format");
  const decipher = createDecipheriv("aes-256-gcm", readKey(), Buffer.from(iv, "base64url"), {
    authTagLength: 16,
  });
  decipher.setAuthTag(authTag);
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}
