export type JsonPrimitive = string | number | boolean | null;
export type JsonObject = { [key: string]: JsonValue };
export type JsonArray = JsonValue[];
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;

export function requireDefined<T>(
  value: T | undefined | null,
  message = "Expected value to be defined",
): T {
  if (value === undefined || value === null) {
    throw new Error(message);
  }
  return value;
}

export function requireEnv(name: string): string {
  let value = process.env[name];
  if (value === undefined || value === "") {
    switch (name) {
      case "NEXT_PUBLIC_POSTHOG_KEY":
        value = process.env.NEXT_PUBLIC_POSTHOG_KEY;
        break;
      case "NEXT_PUBLIC_POSTHOG_HOST":
        value = process.env.NEXT_PUBLIC_POSTHOG_HOST;
        break;
      case "NEXT_PUBLIC_SUPABASE_URL":
        value = process.env.NEXT_PUBLIC_SUPABASE_URL;
        break;
      case "NEXT_PUBLIC_SUPABASE_ANON_KEY":
        value = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        break;
    }
  }
  if (value === undefined || value === "") {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}
