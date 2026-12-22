// Where a record came from. Pure; tested in src/__tests__/admin/source.test.ts.
//
// - texted: the provider texted Village. Either an admin added them from the
//   Pipeline's texted list (AdminAccount.source "Texted"), or their page was
//   made by claiming a signup draft started by text (comms schema).
// - facebook: the lead answered a Facebook or Instagram ad (AdminAccount.source
//   says so, e.g. "Facebook ad"). It stays Facebook after the team builds
//   their page or they sign up, so the campaign's leads can be followed.
// - team: an admin added the lead (AdminAccount created by an admin) or built
//   the page (an owner claim token exists).
// - signed_up: a provider profile with neither.
//
// Texted and Facebook win over team: they say how the lead arrived, even if
// the team built their page afterwards.

export type ArrivalSource = "team" | "signed_up" | "texted" | "facebook";

/** AdminAccount.source for leads added from a text. */
export const TEXTED_SOURCE = "Texted";

/** AdminAccount.source for leads from a Facebook or Instagram ad. */
export const FACEBOOK_SOURCE = "Facebook ad";

/** "Facebook", "Facebook ad", "FB lead form", "Meta", "Instagram ad"... */
export function isFacebookSource(source: string | null | undefined): boolean {
  return /^\s*(facebook|fb|meta|instagram|ig)\b/i.test(source ?? "");
}

export function arrivalSource(input: {
  account: { createdByUserId: string | null; source: string | null } | null;
  hasClaimToken: boolean;
  claimedTextedDraft: boolean;
}): ArrivalSource {
  if (isFacebookSource(input.account?.source)) return "facebook";
  if (input.account?.source === TEXTED_SOURCE || input.claimedTextedDraft) return "texted";
  if (input.account?.createdByUserId || input.hasClaimToken) return "team";
  return "signed_up";
}

/** Signed up, texted or answered an ad, and nobody on the team owns it yet. */
export function cameInOnTheirOwn(row: {
  source: ArrivalSource;
  assignedToUserId: string | null;
}): boolean {
  return row.source !== "team" && !row.assignedToUserId;
}
