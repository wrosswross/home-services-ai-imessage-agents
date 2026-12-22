// A tapback on the onboarding card (for example a thumbs up on "want a
// tour?") starts that path. One reaction at a time per sender.

import { inngest } from "@/lib/inngest";
import {
  startOnboardingCardPath,
  type OnboardingReactionInput,
} from "@/lib/provider/start-onboarding-card";

export const onboardingCardReaction = inngest.createFunction(
  {
    id: "onboarding-card-reaction",
    concurrency: [{ key: "event.data.sender", limit: 1 }],
    retries: 2,
  },
  { event: "comms/inbound.reaction" },
  async ({ event, step }) => {
    return step.run("start-path", async () => {
      return startOnboardingCardPath(event.data as OnboardingReactionInput);
    });
  },
);
