import { z } from "zod";

import { AUTH_PASSWORD_MAX_LENGTH } from "@/records/lib/auth/credentials-limits";

// The one list of password rules for creating an account. The signup and
// /join forms show these under the password field and gate submit on them, and
// the join API validates with `newPasswordSchema`, so the hint can never ask
// for less (or more) than the server accepts.

export const PASSWORD_MIN_LENGTH = 8;
/** Supabase Auth hashes with bcrypt, which rejects anything longer. */
export const PASSWORD_MAX_LENGTH = AUTH_PASSWORD_MAX_LENGTH;

export type PasswordRuleId = "minLength" | "maxLength";

export interface PasswordRule {
  id: PasswordRuleId;
  test: (password: string) => boolean;
  /**
   * "always": listed under the field before they type. "whenBroken": only
   * shown once it fails, so the hint stays one short line for everyone else.
   */
  show: "always" | "whenBroken";
}

export const PASSWORD_RULES: readonly PasswordRule[] = [
  { id: "minLength", test: (p) => p.length >= PASSWORD_MIN_LENGTH, show: "always" },
  { id: "maxLength", test: (p) => p.length <= PASSWORD_MAX_LENGTH, show: "whenBroken" },
];

export interface PasswordRuleState {
  id: PasswordRuleId;
  met: boolean;
  show: PasswordRule["show"];
}

export function checkPasswordRules(password: string): PasswordRuleState[] {
  return PASSWORD_RULES.map((rule) => ({ id: rule.id, met: rule.test(password), show: rule.show }));
}

export function meetsPasswordRules(password: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(password));
}

/** Server-side check for a new account password. Same rules as the hint. */
export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`);
