import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cached: SupabaseClient | null = null;

export function getSupabaseAdminClient(): SupabaseClient {
  if (cached) return cached;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL is not configured");
  }
  if (!serviceRoleKey) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured");
  }
  cached = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return cached;
}

export async function banUserFor30Days(userId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const admin = getSupabaseAdminClient();
    // GoTrue parses ban_duration with Go's time.ParseDuration, which has no
    // "d" unit. "30d" is rejected. 30 days = 720h.
    const { error } = await admin.auth.admin.updateUserById(userId, {
      ban_duration: "720h",
    });
    if (error) {
      console.error("banUserFor30Days: admin.updateUserById failed:", error.message);
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("banUserFor30Days failed:", message);
    return { ok: false, error: message };
  }
}
