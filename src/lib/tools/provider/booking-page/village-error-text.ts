import type { VillageCallError } from "@/lib/village/booking-page-client";

/**
 * 401/403/503 mean Village refused or couldn't take comms' signed call: a
 * deploy problem between the two services. Passing that raw text through let
 * the agent tell owners the "service wasn't configured" or that they "lacked
 * permission", which sent them to check settings that were fine.
 */
const isSetupFault = (status: number) => status === 401 || status === 403 || status === 503;

/** Tool text for a failed booking page call. `what` is e.g. "save the logo". */
export function villageErrorText(
  what: string,
  err: VillageCallError,
  outcome: "changed" | "saved",
): string {
  if (isSetupFault(err.status)) {
    return [
      `Couldn't ${what}: Vinny's connection to the booking page isn't working on Village's side right now. Nothing was ${outcome}.`,
      "This is a Village problem, not their account, plan, permissions, or settings. Don't suggest changing settings, and don't offer to retry now.",
      "Tell them plainly, and say they can do it in the Village app under Booking page in the meantime.",
    ].join(" ");
  }
  if (err.status >= 500) {
    return `Couldn't ${what}: Village didn't answer just now. Nothing was ${outcome}. It's a temporary problem on Village's side; offer to try again in a few minutes.`;
  }
  // 4xx from Village is about the input (bad image, unknown service, stale
  // preview) and its message says what to fix.
  return `Couldn't ${what}: ${err.error}. Nothing was ${outcome}.`;
}
