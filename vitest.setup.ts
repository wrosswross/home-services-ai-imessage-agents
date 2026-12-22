import { config } from "dotenv";

// Load local env for integration-style tests that import modules using env.ts.
config({ path: ".env.local" });

// Fallbacks so document PDF unit tests can import env-backed modules without
// a local secrets file (e.g. fresh worktrees).
process.env.DATABASE_URL ??= "postgresql://user:pass@host:6543/db";
process.env.DIRECT_URL ??= "postgresql://user:pass@host:5432/db";
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://example.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??=
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.testkeypad";
process.env.INNGEST_EVENT_KEY ??= "test-event-key";
process.env.INNGEST_SIGNING_KEY ??= "test-signing-key";
process.env.APP_URL ??= "http://localhost:3000";
