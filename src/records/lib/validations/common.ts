import { z } from "zod";
import { newPasswordSchema } from "@/records/lib/auth/password-rules";
import { resolveUploadMime } from "@/records/lib/images/upload-mime";

export const MIN_AGE = 13;

export const GPA_MIN = 3.0;
export const GPA_MAX = 4.0;

export const RATE_MIN_CENTS = 500;
export const RATE_MAX_CENTS = 50000;

export const BIO_MAX_LENGTH = 300;

export const SERVICE_DESC_MAX_LENGTH = 200;

export const ACCEPTED_PHOTO_MIMES = ["image/jpeg", "image/png"] as const;

export const ACCEPTED_DOC_MIMES = ["application/pdf", "image/jpeg", "image/png"] as const;

export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;

export const emailSchema = z.string().email("Please enter a valid email address");

/** Same rules as the signup hint; see src/lib/auth/password-rules.ts. */
export const passwordSchema = newPasswordSchema;

export const phoneSchema = z
  .string()
  .min(10, "Phone number must be at least 10 digits")
  // Matches the DB column width (VarChar(20)) so an over-long value fails
  // validation with a clear 400 instead of an opaque DB error at insert time.
  .max(20, "Phone number is too long")
  .regex(/^[+]?[\d\s()-]+$/, "Please enter a valid phone number");

export const nameSchema = z.string().min(1, "Required").max(100, "Must be 100 characters or less");

export const dobSchema = z.string().refine(
  (val) => {
    const date = new Date(val);
    if (isNaN(date.getTime())) return false;
    const age = getAgeFromDob(date);
    return age >= MIN_AGE;
  },
  { message: `You must be at least ${MIN_AGE} years old` },
);

export function getAgeFromDob(dob: Date): number {
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const monthDiff = today.getMonth() - dob.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate())) {
    age--;
  }
  return age;
}

export function isMinor(dob: Date): boolean {
  return getAgeFromDob(dob) < 18;
}

/** HEIC/HEIF and empty-MIME files with known image/pdf extensions are allowed
 *  at pick time: they will be converted to JPEG by `prepareDocumentUpload`
 *  before hitting the server. */
const VALID_DOC_MIMES = new Set<string>([...ACCEPTED_DOC_MIMES, "image/heic", "image/heif"]);

export function validateDocumentFile(file: File): string | null {
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return "File size must be 10MB or less";
  }
  const resolved = resolveUploadMime(file);
  if (!VALID_DOC_MIMES.has(resolved)) {
    return "Only PDF, JPEG, and PNG files are accepted";
  }
  return null;
}
