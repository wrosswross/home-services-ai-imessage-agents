/**
 * QA must never point Prisma at the live Village/Supabase project.
 * These helpers are the hard gate: loopback only, and any Supabase-looking
 * host is refused even if someone later relaxes the loopback check.
 */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

const POSTGRES_PROTOCOLS = new Set(["postgres:", "postgresql:"]);

export class UnsafeQaDatabaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeQaDatabaseUrlError";
  }
}

/** Host only, never userinfo. Safe to print. */
export function describeDatabaseHost(urlString: string): string {
  try {
    const parsed = new URL(urlString);
    const host = normalizeHost(parsed.hostname);
    const port = parsed.port || "(default)";
    return `${parsed.protocol}//${host}:${port}${parsed.pathname}`;
  } catch {
    return "(unparseable database url)";
  }
}

/** Strip userinfo so logs and thrown messages never leak credentials. */
export function redactDatabaseUrl(urlString: string): string {
  return urlString.replace(/([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+@)/gi, "$1***@");
}

export function isLoopbackHost(host: string): boolean {
  const normalized = normalizeHost(host);
  if (LOOPBACK_HOSTS.has(normalized)) return true;
  return isLoopbackIpv4(normalized);
}

export function looksLikeLiveSupabaseHost(host: string): boolean {
  const normalized = normalizeHost(host);
  return (
    normalized === "supabase.co" ||
    normalized === "supabase.com" ||
    normalized === "supabase.net" ||
    normalized.endsWith(".supabase.co") ||
    normalized.endsWith(".supabase.com") ||
    normalized.endsWith(".supabase.net") ||
    normalized.includes("pooler.supabase")
  );
}

export function isSafeQaDatabaseUrl(urlString: string): boolean {
  try {
    assertSafeQaDatabaseUrl(urlString);
    return true;
  } catch {
    return false;
  }
}

/** Throws if the URL is not a loopback Postgres target. Never includes credentials in the message. */
export function assertSafeQaDatabaseUrl(urlString: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new UnsafeQaDatabaseUrlError("QA database URL is not a valid URL.");
  }

  if (!POSTGRES_PROTOCOLS.has(parsed.protocol)) {
    throw new UnsafeQaDatabaseUrlError(
      `QA database URL must use postgres or postgresql, got ${parsed.protocol.replace(/:$/, "")}.`,
    );
  }

  const host = normalizeHost(parsed.hostname);
  if (!host) {
    throw new UnsafeQaDatabaseUrlError("QA database URL is missing a host.");
  }

  if (looksLikeLiveSupabaseHost(host)) {
    throw new UnsafeQaDatabaseUrlError(
      `QA database URL host ${host} looks like a live Supabase target.`,
    );
  }

  if (!isLoopbackHost(host)) {
    throw new UnsafeQaDatabaseUrlError(
      `QA database URL host ${host} is not loopback. Refusing non-local targets.`,
    );
  }

  return parsed;
}

function normalizeHost(host: string): string {
  return host.trim().replace(/^\[|\]$/g, "").toLowerCase();
}

/** 127.0.0.0/8 is loopback. Anything else, including 0.0.0.0, is not. */
function isLoopbackIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    return value >= 0 && value <= 255 ? value : null;
  });
  if (octets.some((octet) => octet === null)) return false;
  return octets[0] === 127;
}
