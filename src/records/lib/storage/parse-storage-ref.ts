/**
 * Extract `{ bucket, key }` from a Supabase storage object URL
 * (`/storage/v1/object/{sign|public|authenticated}/{bucket}/{key}`).
 * Returns null for non-storage URLs (external links, Google photos, etc.).
 *
 * Lives in its own module so client code can extract keys without importing
 * the service-role admin client used to re-sign URLs.
 */
export function parseStorageRef(
  url: string | null | undefined,
): { bucket: string; key: string } | null {
  if (!url) return null;
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const match = pathname.match(/\/object\/(?:sign|public|authenticated)\/([^/]+)\/(.+)$/);
  if (!match) return null;
  const bucket = decodeURIComponent(match[1] ?? "");
  const key = decodeURIComponent(match[2] ?? "");
  if (!bucket || !key) return null;
  return { bucket, key };
}
