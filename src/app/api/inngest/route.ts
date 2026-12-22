import { serve } from "inngest/next";

import { inngestFunctions } from "@/inngest/functions";
import { inngest } from "@/lib/inngest";

// Provider SMS turns run the full agent loop in one Inngest step and were hitting the platform default timeout, causing retries and multi-minute stalls.
export const maxDuration = 300;

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: inngestFunctions,
});
