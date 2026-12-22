// The "one door" rule: customer-capable channel clients are
// imported only by the gateway (src/lib/gateway/). These files predate it and
// still send directly; the list may only shrink. A new file that needs to
// message a customer calls sendToCustomer instead.
import path from "node:path";

import { describe, expect, it } from "vitest";

import { findDirectSenders, importsChannelModule } from "@/lib/gateway/direct-sender-scan";

const LEGACY_DIRECT_SENDERS = [
  "src/agents/customer-group/run.ts",
  "src/app/api/blooio/inbound/route.ts",
  "src/app/api/inbox/documents/email/route.ts",
  "src/app/api/inbox/threads/[id]/mark-read/route.ts",
  "src/inngest/functions/digest-daily.ts",
  "src/inngest/functions/digest-monthly.ts",
  "src/inngest/functions/digest-weekly.ts",
  "src/inngest/functions/inbound-reply-sender.ts",
  "src/inngest/functions/inbound-talk-turn.ts",
  "src/inngest/functions/inbound-turn.ts",
  "src/inngest/functions/inbound-typing.ts",
  "src/inngest/functions/job-status-side-effects.ts",
  "src/inngest/functions/notify-parent-new-booking.ts",
  "src/inngest/functions/payment-reminder.ts",
  "src/inngest/functions/process-inbound-email.ts",
  "src/inngest/functions/process-inbound.ts",
  "src/inngest/functions/process-inbox-delegate.ts",
  "src/inngest/functions/process-outbound-queue.ts",
  "src/inngest/functions/provision-provider-inbox.ts",
  "src/inngest/functions/quote-follow-up.ts",
  "src/inngest/functions/reconcile-blooio-delivery.ts",
  "src/inngest/functions/search-local-providers.ts",
  "src/inngest/functions/sweep-group-repair.ts",
  "src/lib/calendar/calendar-outbound.ts",
  "src/lib/calendar/invite-organizer.ts",
  "src/lib/calendar/job-calendar.ts",
  "src/lib/calendar/notify-schedule-change.ts",
  "src/lib/delivery/clock-prompt.ts",
  "src/lib/delivery/customer-group-opener.ts",
  "src/lib/delivery/customer-provider-group.ts",
  "src/lib/delivery/deliver-operational-sms.ts",
  "src/lib/delivery/dispatch-to-crew.ts",
  "src/lib/delivery/dispatch-to-customer.ts",
  "src/lib/delivery/job-crew-group.ts",
  "src/lib/delivery/move-direct-chat-to-group.ts",
  "src/lib/delivery/notify-customer-booking.ts",
  "src/lib/delivery/notify-provider.ts",
  "src/lib/delivery/sms-link-preview.ts",
  "src/lib/documents/document-send-plan.ts",
  "src/lib/first-session/founder-group.ts",
  "src/lib/first-session/handle.ts",
  "src/lib/first-session/send-provider-pitch.ts",
  "src/lib/inbox/forward-email-thread.ts",
  "src/lib/inbox/pending-relay.ts",
  "src/lib/inbox/send-document.ts",
  "src/lib/internal-review/send.ts",
  "src/lib/lead-welcome/send.ts",
  "src/lib/presence/tapback.ts",
  "src/lib/present/deliver-approval-receipt.ts",
  "src/lib/prospect/lead-form-start.ts",
  "src/lib/prospect/send-image.ts",
  "src/lib/provider/detect-review-reply.ts",
  "src/lib/provider/send-booking-page-kit.ts",
  "src/lib/provider/send-communication-sample.ts",
  "src/lib/provider/send-onboarding-welcome.ts",
  "src/lib/provider/send-review-request.ts",
  "src/lib/provider/start-onboarding-card.ts",
  "src/lib/provider/text-founder.ts",
  "src/lib/tools/homeowner/hold-calendar-slot.ts",
  "src/lib/tools/provider/add-me-to-customer-chat.ts",
  "src/lib/tools/provider/relay-to-customer.ts",
  "src/lib/tools/provider/send-calendar-invite.ts",
];

// Owner-only senders: they text the business owner, never a customer, so the
// customer gateway (sendToCustomer) does not apply. Each entry says why.
const OWNER_ONLY_SENDERS = [
  // Admin "send as Vinny to an owner" (signed admin route). Sends only to the
  // tenant's provider actor, checked against the account phone.
  "src/lib/admin/send-owner-message.ts",
  // Village's own Facebook lead: one text from the house line to
  // a business owner who filled out Village's form. They are a prospect, no
  // provider's customer, so no provider's customer settings exist to apply.
  // Quiet hours and STOP are checked by the caller and the Blooio adapter.
  "src/lib/prospect/meta-lead-start.ts",
];

describe("gateway import boundary", () => {
  const found = findDirectSenders(path.resolve(__dirname, "../../../.."));

  it("no new file sends to a channel outside the gateway", () => {
    const added = found.filter(
      (file) => !LEGACY_DIRECT_SENDERS.includes(file) && !OWNER_ONLY_SENDERS.includes(file),
    );
    expect(added, `route these through sendToCustomer (src/lib/gateway): ${added.join(", ")}`).toEqual([]);
  });

  it("the legacy list only shrinks: drop entries that no longer import a channel", () => {
    const stale = LEGACY_DIRECT_SENDERS.filter((file) => !found.includes(file));
    expect(stale, `remove from LEGACY_DIRECT_SENDERS: ${stale.join(", ")}`).toEqual([]);
  });

  it("treats type-only imports as harmless and dynamic imports as real", () => {
    expect(importsChannelModule('import type { SendResult } from "@/lib/channels/agentmail/outbound";')).toBe(false);
    expect(importsChannelModule('const m = await import("@/lib/delivery/sms-link-preview");')).toBe(true);
    expect(importsChannelModule('import { dispatchToCustomer } from "@/lib/delivery/dispatch-to-customer";')).toBe(true);
  });
});
