import { parseAdKeyword } from "@/lib/first-session/ad-keyword";
import { isJoinKeyword } from "@/lib/first-session/join";

/** True when the whole text is a signup keyword: JOIN or an ad keyword (WASH, MOW...). */
export function isSignupKeyword(body: string): boolean {
  return isJoinKeyword(body) || parseAdKeyword(body) !== null;
}
