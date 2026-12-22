import { Resend } from "resend";

let cached: Resend | null = null;

export function getResendClient(): Resend {
  if (cached) return cached;
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not configured");
  }
  cached = new Resend(apiKey);
  return cached;
}

export const RESEND_FROM_DEFAULT =
  process.env.RESEND_FROM_EMAIL ?? "Village <noreply@mail.village.example.com>";
