// Warm a Village page's link preview before the link goes out by text.
//
// iMessage builds the rich link card on the sending side before it delivers
// the URL bubble, and our preview images are drawn on demand. On a cold
// function that took 15-20 seconds, after the "here's your link" caption had
// already arrived, so the link looked like it was never coming. Fetching the
// page and its og:image when the link is created means the card is already
// cached when iMessage asks for it a few seconds later.

import { logger } from "@/lib/logger";

const WARM_TIMEOUT_MS = 25_000;

function ogImageFrom(html: string): string | null {
  const match =
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(
      html,
    ) ??
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(
      html,
    );
  return match?.[1]?.replace(/&amp;/g, "&") ?? null;
}

async function warm(pageUrl: string, fetcher: typeof fetch): Promise<void> {
  const page = await fetcher(pageUrl, {
    signal: AbortSignal.timeout(WARM_TIMEOUT_MS),
  });
  if (!page.ok) return;
  const image = ogImageFrom(await page.text());
  if (!image) return;
  const res = await fetcher(image, {
    signal: AbortSignal.timeout(WARM_TIMEOUT_MS),
  });
  await res.arrayBuffer();
}

/**
 * Fire and forget. Never throws and never delays the reply; a failed warm-up
 * only means the card renders as slowly as it did before.
 */
export function warmLinkPreview(
  pageUrl: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  return warm(pageUrl, fetcher).catch((error: unknown) => {
    logger.warn("link_preview.warm_failed", {
      pageUrl,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}
