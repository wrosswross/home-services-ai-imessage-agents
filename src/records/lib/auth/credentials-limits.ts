export const AUTH_EMAIL_MAX_LENGTH = 254;
export const AUTH_PASSWORD_MAX_LENGTH = 72;

export const SITE_ACCESS_PASSWORD_MAX_LENGTH = 128;

/**
 * Number of characters in the shared beta invite code. Drives how many boxes
 * the segmented code input renders. The verify endpoint still accepts any
 * value up to SITE_ACCESS_PASSWORD_MAX_LENGTH so the shared secret can be
 * changed without touching this constant.
 */
export const BETA_ACCESS_CODE_LENGTH = 6;

export const AUTH_CREDENTIAL_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
export const AUTH_CREDENTIAL_MAX_ATTEMPTS_PER_WINDOW = 15;

export const VERIFY_PASSWORD_RATE_LIMIT_MAX = 20;
export const VERIFY_PASSWORD_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
