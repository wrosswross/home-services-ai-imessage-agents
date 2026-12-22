# The Shared-Number Switchboard

How Village routes SMS on the one shared Blooio number, and why you must
never assume "the receiving phone number identifies the tenant."

## The mistake this document prevents

Village has a single shared Blooio number (`BLOOIO_DEFAULT_NUMBER`,
`+14041000005`). Every provider, crew member, parent, and homeowner texts the
same number. Originally that number's `comms.channel_endpoints` row was
owned by one provider tenant, and the resolver granted `provider_dm` only when
`actor.tenantId === endpoint.tenantId`. Result: every provider except that one
tenant was mis-classified as a homeowner inside the wrong tenant, and outbound
sends failed for every other tenant with `no_provider_sms_route`.

Do not reintroduce destination-first identity on a shared number. On the
shared number, **the sender determines the tenant**.

## Inbound: sender-based resolution

`src/lib/resolver.ts` is the single safety nexus. `findEndpoint` returns the
endpoint row including `isShared`:

- **Dedicated endpoint (`isShared = false`)**: the endpoint's `tenantId` is
  authoritative, exactly as before. A provider from tenant A texting tenant
  B's dedicated number is still treated as a homeowner in tenant B. This
  firewall is intentional; do not weaken it.
- **Shared switchboard endpoint (`isShared = true`, owned by
  `VILLAGE_HOUSE_TENANT_ID`)**: the resolver computes an `effectiveTenantId`
  from the SENDER actor:
  - `provider` actor with a `tenantId` → `provider_dm` under **their own**
    tenant
  - `crew` actor → most recent active `crew_members` row → `crew_dm` under
    that tenant
  - `parent` actor → active `provider_parent_links` row → `parent_dm` scoped
    to that provider
  - homeowner / unknown → `homeowner_dm` under the house tenant
    (`linkedProviderProfileId` starts null). Provider attribution comes from
    the `VILLAGE-<token>` contact-token flow, or from unambiguous auto-linking
    in `src/lib/inbox/backfill-provider-link.ts` (exactly one matching
    provider; if more than one could match, the link stays null).

**Chat identity first, sender identity second.** Resolve by
`blooioConversationSid` (or `group:`) before opening a new `provider_dm`.
If that SID already belongs to `homeowner_dm` or `customer_group`, keep that
conversation. If a provider-kind phone replies after we sent them a customer
SMS (same number, split SID), adopt the live customer thread instead of
creating a second `provider_dm`. Tenant identity is still sender-derived on
the shared number. Mode follows the Blooio chat.

The safety assertions still run: on shared endpoints
`ctx.tenantId === effectiveTenantId`; on dedicated endpoints
`ctx.tenantId === endpoint.tenantId`.

**Needs You on linked threads.** A homeowner's shared-number thread stays under
the house tenant with `linkedProviderProfileId` set. `createInboxTask` and
`loadReferencedThread` (`src/lib/inbox/`) accept a thread whose tenant OR
linked provider is the task's tenant, so items filed from those threads
(`request_callback`, `offer_provider_email_intro`, `answer_route_move`) show
their thread and phone to the provider. Tools still find the provider with
`resolveCustomerThreadProvider`, never `ctx.tenantId`.

**Group conversations are exempt from the shared-endpoint tenant
assertion.** `customer_group` and `team_group` conversations are
provider-owned by construction (created under the provider's tenant, with
`linkedProviderProfileId` set). A homeowner sender always derives the house
tenant as `effectiveTenantId`, so without the carve-out in
`src/lib/resolver.ts` every customer reply inside a provider's group would
fail `ctx.tenantId === effectiveTenantId`. Dedicated-endpoint checks are
unchanged.

**Founder groups are silent.** Homepage poll picks 4 ("Get exit ready") and
5 ("Just curious, want to chat") open a group text with the lead, Avery
(`FOUNDER_PHONE_E164`) and the shared number (`runFounderHandoff`,
`src/lib/first-session/founder-group.ts`). It is a house-tenant
`customer_group` flagged `__founder_group` in `collected_facts` (no schema
change). Village posts one intro there; `runInboundTurn` records every later
inbound in that group and ends the turn silent before any agent, script or
push (`isFounderGroupConversation`, `src/lib/first-session/founder-group-marker.ts`).
If the group cannot be opened, the lead is told Avery will text them directly
and Avery gets an email.

## Booking and document texts: group-first delivery

Booking-lifecycle customer texts (request acknowledged, provider confirmed,
provider declined) arrive from the village app via
`POST /api/inbox/booking-notify` and are delivered by
`notifyCustomerBooking` (`src/lib/delivery/notify-customer-booking.ts`).
That path prefers a Village + provider + customer group
(`resolveCustomerCoordinationSmsTarget`) so a customer reply already has the
provider attached. Quote/invoice card SMS uses the same group helper. When
no group can be opened (no provider phone, Blooio refusal), delivery falls
back to 1:1.

The instant quote text-back follows the same path. When a quote quiz lead
reaches `POST /api/inbox/storefront-lead` with `instantQuote` and
`consentSms: true`, `receiveStorefrontLead` queues `comms/instant-quote.reply`
and the `instant-quote-reply` Inngest function texts the estimate and the
next open times through `deliverCustomerSms` (group-first, 1:1 fallback),
keyed `instant-quote:<leadId>` so it never sends twice.

Every storefront lead also texts the owner, returning customers included.
`receiveStorefrontLead` only does the quick writes (a
`comms.storefront_lead_receipts` row per lead, so a retried POST reuses the
first thread and message) and queues `comms/storefront-lead.owner-alert`,
keyed `storefront-lead-alert:<leadId>`. The `storefront-lead-alert` Inngest
function sends it through `notifyProvider`. When the provider is not
reachable yet (no provider actor while onboarding provisioning is still
running, no SMS route, a Blooio refusal) it waits and retries for about ten
hours, woken early by `comms/provider.ready` (sent by
`provision-provider-inbox` once the actor, SMS route and preferences exist),
then logs `storefront_lead.owner_alert_gave_up` and marks the receipt. The
route answers 201 (queued), 200 (same lead again), 422 (bad phone or body,
do not retry) or 503/500 (not safely queued, retry the same request).

Free plan (FREE tier without `plan_source = 'beta'`): the instant quote
text-back goes to the first 5 leads per calendar month in the provider's
timezone. Each counted lead holds a slot in `comms.free_agent_reply_slots`
(unique per tenant, month and slot, so two simultaneous leads cannot both
take slot 5); a reply that does not go out gives its slot back. Past the cap
the customer is not texted and the owner alert ends with a Free plan line
(`src/lib/instant-quote/free-reply-footer.ts`). Lite, Pro and beta are
unlimited. Until rollout, the cap applies only to tenants listed in
`COMMS_EARLY_ACCESS_TENANT_IDS` (`*` for everyone).

### First reply mode (direct vs group)

The owner setting `firstReplyMode` (`comms.provider_preferences.first_reply_mode`,
`src/lib/settings/first-reply-mode.ts`) decides the shape of that first text:

- `group`: the path above. Village opens a group with the customer and the
  owner's cell, sends its intro, then the estimate.
- `direct`: one 1:1 text in the business's voice, signed with the owner's first
  name, price first ("Hi Sarah, it's Reed with Clearwater Pro Wash. Your
  house wash runs $450 to $585. I have Thu 9am or Fri 2pm. Want one?"). No
  Village intro, no second message.

New owners default to `direct` (column default); the migration pinned every
owner who existed before the column to `group`. Owners change it by text
through `propose_settings_change` (preview, then confirm).

The direct text goes out on the canonical DM thread
(`ensureDirectCustomerThread`, `src/lib/delivery/direct-customer-thread.ts`),
keyed `dmConversationSid(customerPhone, getSmsSenderAddress(tenant))`. On the
shared number that thread is a **house-tenant** `homeowner_dm` with
`linkedProviderProfileId` set to the provider, the same shape as the
contact-token flow. It must be: a homeowner sender derives the house tenant,
and a provider-tenant 1:1 thread would be retired on the first reply. On a
dedicated number the provider's tenant owns it. If that thread already belongs
to another business, or the customer is not a plain homeowner, the first reply
falls back to `group`. The thread carries a `first_reply_direct` marker in
`collected_facts`.

The direct chat becomes a group with the owner
(`moveDirectChatToGroup`, `src/lib/delivery/move-direct-chat-to-group.ts`) when
the customer picks or confirms a time (`request_quoted_time`, or a late quiz
pick), asks for a person (`request_callback` with
`customerAskedForPerson`), or the owner says "add me to the chat with Sarah"
(`add_me_to_customer_chat`). It reuses `resolveCustomerCoordinationSmsTarget`
with a one-line handoff as the group's first bubble ("Adding Reed from Pure
Pressure Pro Wash so you two can lock in Thu 9am.") and mirrors the switch on
the event spine (`status_change`, source `first_reply_moved_to_group`). If the
group cannot be opened, the chat stays 1:1 and the usual owner relay carries on.

The quiz also lets the customer request one of the provider's open times.
Village posts the pick to `POST /api/inbox/instant-quote-time-pick`
(`receiveInstantQuoteTimePick`), which records it on the event spine
(`schedule_change`, source `instant_quote_time_pick`), emits
`comms/instant-quote.time-picked`, adds it to the Needs You task and the
commitments ledger, and texts the provider to confirm. The text-back waits up
to 60 seconds for that event: with a pick it confirms the time the customer
booked online and offers no times; a quiz pick that lands later (within 3
hours) gets one short follow-up keyed `instant-quote-hold:<leadId>`.

One booking path per lead: a lead has at most one hold. The quiz pick and a
customer's text reply with a time (the `request_quoted_time` tool) both go
through `claimInstantQuoteHold` (`src/lib/instant-quote/hold-ledger.ts`),
which takes a per-lead advisory lock. The first pick becomes the hold (its
event id is the hold id, metadata `via: form | text`). The same time again is
a no-op. A different time is recorded as a change request (source
`instant_quote_hold_change`) and sent to the provider to move or keep the
hold; it never creates a second hold. The time-pick route answers 200 with
`changeRequested: true` and `heldTime` for that case. The late follow-up reads
the hold from the spine and is skipped for a hold made by text, since that
reply already answered the customer.

## Conversation identity: the canonical SID

Blooio has no native conversation id, so DM conversations are keyed by
`blooioSid = "<counterpartyPhone>_<villageNumber>"`, built by
`dmConversationSid()` in `src/lib/channels/conversation-sid.ts`. Groups use
`group:<groupId>` (`groupConversationSid()`).

**Every conversation Village creates outbound must use the canonical SID**,
or the counterparty's reply will miss the SID lookup and split into a new
conversation. This applies to:

- `ensureProviderThread` (`src/lib/inbox/ensure-provider-thread.ts`) — used
  by "needs you" notifies. Synthetic `provider-dm:<tenant>:<actor>` SIDs are
  legacy fallback only (no phone available).
- `ensureCrewConversation` in `src/lib/delivery/dispatch-to-crew.ts` — bare
  phone SIDs are legacy.

The resolver also has an adoption fallback: on a SID miss on the shared
endpoint, an existing active `provider_dm`/`crew_dm` for the same
tenant + sender with a legacy SID is adopted and stamped with the canonical
SID, so old outbound-created threads heal on the first reply.

## Outbound: which number Village sends from

Never query `channel_endpoints` by tenant directly for a send address. Use
`getSmsSenderAddress(tenantId)` from `src/lib/delivery/sms-sender.ts`:

1. Dedicated active SMS endpoint for the tenant (`isShared = false`), if any
2. The shared switchboard endpoint (`isShared = true`)
3. `env.BLOOIO_DEFAULT_NUMBER`

Most tenants have no dedicated endpoint and that is FINE — the switchboard
covers them. `provision-provider-inbox` intentionally skips SMS endpoint
creation when the provider has no dedicated number.

## Rules for future work

1. On the shared number, tenant identity comes from the sender's actor
   record, never from the endpoint row and NEVER from message content.
2. Do not create per-tenant `channel_endpoints` rows pointing at the shared
   number — `(channel, address)` is unique, and endpoint-owned identity on a
   shared number is exactly the bug this fixed.
3. Any new outbound-initiated conversation must be keyed with
   `dmConversationSid()` / `groupConversationSid()`.
4. Any new outbound send must resolve its from-number via
   `getSmsSenderAddress()`.
5. If a provider reports being answered "like a homeowner," check (in order):
   their `comms.actors` row (kind `provider`, correct `tenantId`, exact
   E.164 phone), then whether an old mis-classified conversation still holds
   their canonical SID.
