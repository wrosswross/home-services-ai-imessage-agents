export const PUBLIC_STOREFRONT_HOST = (
  process.env.NEXT_PUBLIC_SITE_URL || "https://village.example.com"
).replace(/\/+$/, "");

export function publicStorefrontUrl(slug: string): string {
  return `${PUBLIC_STOREFRONT_HOST}/s/${slug}`;
}

export type ShareLinkResult = "shared" | "copied" | "dismissed" | "failed";

/** Remove an embedded URL from share text when `url` is passed separately to Web Share. */
export function stripUrlFromShareText(text: string, url: string): string {
  const trimmed = text.trim();
  if (!url || !trimmed.includes(url)) return text;
  return trimmed.replace(url, "").replace(/\s+$/, "").replace(/:\s*$/, ":");
}

function prefersNativeShare(url: string): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
    return false;
  }
  if (typeof navigator.canShare === "function" && !navigator.canShare({ url })) {
    return false;
  }
  const coarsePointer =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  const touchCapable = (navigator.maxTouchPoints ?? 0) > 0;
  return coarsePointer || touchCapable;
}

export async function copyLink(url: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch {}
  }
  if (typeof document !== "undefined" && typeof document.execCommand === "function") {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = url;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  }
  return false;
}

export async function shareOrCopyLink(
  url: string,
  { title, text }: { title: string; text?: string | null },
): Promise<ShareLinkResult> {
  if (prefersNativeShare(url)) {
    try {
      const shareText = text ? stripUrlFromShareText(text, url) : title;
      await navigator.share({ title, text: shareText, url });
      return "shared";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return "dismissed";
    }
  }
  return (await copyLink(url)) ? "copied" : "failed";
}
