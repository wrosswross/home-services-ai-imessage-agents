import "server-only";

/**
 * Shared Village ↔ the messaging side secret. Read only through this module.
 * Never log or return the value.
 */
export function getVillageCommsSharedSecret(): string | null {
  const secret = process.env.COMMS_INTERNAL_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}
