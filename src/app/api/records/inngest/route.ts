import { serve } from "inngest/next";

import { inngest } from "@/records/inngest/client";
import { metaCampaignSpendFetch } from "@/records/inngest/functions/meta-campaign-spend";
import { metaConnectionCheck, metaLeadAdsHealthDaily } from "@/records/inngest/functions/meta-lead-ads-health";
import { metaResultsSend } from "@/records/inngest/functions/meta-results-send";
import { quickbooksSync, quickbooksSyncSweep } from "@/records/inngest/functions/quickbooks-sync";
import { recurrenceGenerator } from "@/records/inngest/functions/recurrence-generator";

// The records side registers its background work as a second Inngest app, so
// the messaging functions in /api/inngest and these stay independently deployable.
export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    recurrenceGenerator,
    metaLeadAdsHealthDaily,
    metaConnectionCheck,
    metaCampaignSpendFetch,
    metaResultsSend,
    quickbooksSync,
    quickbooksSyncSweep,
  ],
});
