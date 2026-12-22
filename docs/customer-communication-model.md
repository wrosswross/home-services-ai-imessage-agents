# Customer Communication Model

**Status:** design note from August 2026, kept for the reasoning. It describes the
group-first model: Village talks to a customer in a shared room with the provider present.
The default for new owners later became a direct thread (see [switchboard.md](switchboard.md)),
with the group as an option, and both paths are in the code.

---

## 1. The decision

**Village talks to customers in a shared room with the provider present. Always, by default.**

Concretely: every message Village sends to a customer goes into a Village + provider + customer
SMS group, or an email thread with the provider CC'd. Not a 1:1 between Village and the customer.

Two reasons, in order of importance:

1. **The provider can step in.** A shared room means the provider reads what Village said and
   takes over in one tap, from their own phone or their own email client. No app, no context
   switch, no delegate flow.
2. **The provider always has visibility.** Nothing happens between Village and a customer that
   the provider cannot see.

### The tradeoff we are accepting

In a group the customer sees the provider's real phone number, and can take the relationship
off-platform at any time. We are choosing that deliberately. Village is not a privacy layer
between provider and customer; it is an assistant sitting in the room with both of them. Most
home-services providers already hand out their cell number, so this costs little and buys the
trust that makes the provider comfortable letting Village speak at all.

### What this replaces

Village previously had two customer delivery topologies, inverted relative to this decision:

| Path | Was | Now |
|---|---|---|
| `resolveCustomerCoordinationSmsTarget` | group-first (booking notices, documents) | group-first, unchanged |
| `dispatchToCustomer` | group-first; 1:1 `homeowner_dm` only as fallback | group-first |

Booking confirmations and receipts were going to the group; "tell Stacy I'm running late" was
opening a private thread. That is backwards. There is now **one** customer delivery topology.

---

## 2. Exceptions — what stays 1:1

Group-first applies to everything customer-facing. Four things are not customer-facing and stay
1:1. This list is exhaustive; adding to it requires a decision recorded here.

| Mode | Why it cannot be a group |
|---|---|
| **`provider_dm`** | The provider's private business brain: profit breakdown, crew payroll, revenue by customer, cost margins, client notes, expense allocation. The `customer_group` prompt already forbids exposing exactly this data. |
| **`parent_dm`** | Guardian of a minor provider. Consent lifecycle and earnings. Compliance-sensitive and not negotiable. |
| **Unattributed homeowner intake** | Someone cold-texts the shared number and Village runs `find_local_pros`. There is no provider yet to put in a room. Stays `homeowner_dm` under the house tenant **until attribution resolves, then converts to a group.** |
| **`crew_dm`** | Retained for per-member dispatch scoping on `mark_job_status`. Arguably collapsible into `team_group`; revisit later, low stakes either way. |

`homeowner_dm` therefore shrinks to an **intake mode**. It is no longer the customer surface.

---

## 3. Preconditions

Three things must be true before group-first can be the default. All three are build work.

### 3.1 Provider phone is a required field

`resolveProviderPhone` returns null → `resolveCustomerCoordinationSmsTarget` returns null → no
group can ever be created (`src/lib/delivery/customer-provider-group.ts`). Today that degrades
softly to 1:1. Under this model it means a provider who cannot receive customers at all.

- Make provider phone a required onboarding field in `village`.
- Add a provisioning check in `provision-provider-inbox` that fails loudly, not silently.

### 3.2 Group repair, not just group fallback

Blooio group creation can fail (`customer_provider_group.create_failed`). Current behavior falls
back to a 1:1 target with `conversationId: null`. Under this model every transient failure
permanently strands a customer in a thread the provider cannot see — the exact outcome this
decision exists to prevent.

Required: a repair sweeper that finds active 1:1 customer threads with an attributed provider and
heals them into groups. It **must** exclude suppressed customers (see §4) — never recreate a group
for someone who opted out.

### 3.3 No setup wizard on Village-created groups

`process-inbound.ts` asks "are the other people in this chat crew members or a customer?" on first
contact with an unknown group. When Village created the group it already knows. Suppress the
wizard for groups Village originated; keep it only for groups a provider creates themselves.

---

## 4. Opt-out and suppression

### 4.1 The rule

**If any member of a group opts out, Village stops sending in that group and to that member,
permanently, until they text to opt back in.**

The group itself survives. The provider is a member and can keep messaging the customer directly;
Village simply withdraws. This is strictly better than 1:1 suppression, where the customer goes
dark and the provider never learns why.

### 4.2 Keywords

Opt-out is **`STOP`** and **`UNSUBSCRIBE`** only. Both are carrier-standard.

`CANCEL`, `END`, and `QUIT` are removed. They are supported-but-not-required by carriers and they
collide with ordinary conversation — Village asks confirmation questions constantly, and a
provider replying "Cancel." to abort an action must never be read as an opt-out.

Opt-in keywords are unchanged: `START`, `UNSTOP`, and `YES` (the last only when the sender is
currently suppressed).

### 4.3 Scope by actor kind

Opt-out is honored for **every** sender. What differs is what it scopes to. Global suppression and
group silence are **customer-only**.

| Sender | STOP does | Reversed by |
|---|---|---|
| **customer / unknown** | Global suppression (existing behavior) **plus** derived group silence | `START` |
| **provider** | Tenant-level pause of Village texts to that provider's own phone. Their customer groups stay live. Does **not** trigger group silence. | `START` |
| **crew** | Pause dispatch notifications to that member only | `START` |
| **parent** | Full suppression of parent notifications | `START` |

Every branch stops the texts, so every branch is compliant. None cascades.

**Why provider STOP must not cascade:** the provider is a member of every customer group. Without
this split, one STOP — or one carrier-level misfire — silences Village across their entire book of
business, permanently.

**Why parent STOP stays fully honored:** parent notifications currently send unconditionally
(no quiet hours, no per-event toggles, no digest). Removing STOP
would leave the guardian of a minor with no control of any kind. The deferred preferences work is
the real fix; STOP is the floor until it lands.

### 4.4 Where enforcement lives

**Inside `blooioAdapter.send`.** Not in `sendTextToCustomerTarget`, not in callers.

Eleven files call Blooio directly (`notify-parent-new-booking`, `process-inbound`,
`process-inbox-delegate`, `notify-schedule-change`, `customer-provider-group`, `dispatch-to-crew`,
`notify-provider`, `sms-link-preview`, `detect-review-reply`, `send-review-request`,
`mark-job-status`). Any gate placed above the adapter will be walked around.

- Fail closed: unknown recipient shape → do not send.
- Exemption list is explicit and short. Opt-out and opt-in confirmations are its only legitimate
  members.

### 4.5 Derive group silence, never store it

Resolve per send:

```
group chatId → ConversationParticipant → customer actors → phones → isSmsSuppressed(any)
```

Do **not** add a `silenced` flag to the conversation. A stored flag means opt-back-in needs a
fan-out job to find and clear every affected group, and any missed row silences someone
permanently by accident. Deriving makes "texts START and everything comes back" correct by
construction. Cache per conversation with a short TTL.

Only **customer** actors count toward group silence. The provider being a member of every group
must never be able to cascade.

No schema change is needed for member-level suppression: rows are already written under the house
tenant and queried ignoring `tenantId` (see the header comment in `src/lib/suppression/sms.ts`).

### 4.6 Who gets told what

Three messages could plausibly fire when a customer opts out inside a group. Only two should.

| Recipient | Message | Channel |
|---|---|---|
| The opting-out member | Compliance confirmation | **1:1** — already correct, do not change |
| The group | **Nothing.** A "Village is going quiet" note posted to the group is a message delivered to the suppressed member. | — |
| The provider | "Karen opted out of Village texts. I've gone quiet in your group with her — you can still message her there directly." | `provider_dm` via `notifyProvider` |

Without the provider notification, the provider concludes Village is broken and files a support
ticket instead of picking up the conversation themselves.

`village` also needs a visible silenced state on the Inbox thread, with the reason, or the same
confusion recurs on the other surface.

### 4.7 Blooio behavior — what the docs say

Reviewed August 2026 against `docs.blooio.com`. **Caveat: the public docs are v4; we integrate
against `https://backend.blooio.com/v2/api`.**

**Confirmed — delivery status webhooks exist (v2 + v4 event names match).**
Events: `message.queued`, `message.sent`, `message.delivered`, `message.failed`, `message.read`.
`message.failed` carries an error object (or `error_message` / `error_code` on some v2 log shapes).
Handler: `POST /api/blooio/status` (HMAC via `x-blooio-signature`, event via `x-blooio-event`).
Accepts both flat v2 bodies and v4 `{ type, data }` envelopes. Reconciles `TransportLedger` by
`externalId` (= Blooio `message_id`).

**Safety events (subscribed in the same route):** `safety.state_changed`, `safety.number_banned`.
Bans / escalations page `INTERNAL_REVIEW_EMAIL` via the `internal_review` email trigger.

**Confirmed — no opt-out webhook events.**
Blooio publishes no event for STOP, unsubscribe, or suppression. The reasonable inference is that
STOP arrives as an ordinary inbound message, which is what `process-inbound.ts` already assumes and
handles. **This is inference, not confirmation.**

**Confirmed — no group membership webhooks.**
Only `group.name_changed` and `group.icon_changed`. Member add/remove is not observable via webhook.
This validates §4.5: derive group silence from `ConversationParticipant`, never from Blooio state.
`GET /groups/{groupId}/members` exists for reconciliation if we ever need it.

**Also available:** a safety-state event category (warm-up tier, bans). **Subscribe to it.** A ban is
the early warning that the shared number is in trouble, which is the systemic risk this entire
section exists to prevent.

#### Still open — ask Blooio directly

1. Does Blooio honor per-member carrier opt-out on **group** sends? If it does not, we additionally
   need member removal from the group on STOP.
2. Does Blooio (or the carrier) block a number upstream of our webhook on STOP? If so, the
   provider/crew/parent scoping in §4.3 may not be implementable — sends would silently fail while
   our records show them accepted. The delivery ledger is the detection mechanism for this
   case: a provider whose sends all land `failed` becomes diagnosable rather than mysterious.

Answer (1) before implementing §4.3. (2) is a risk to detect, not a blocker.

---

## 5. Context requirements — the part that makes groups worth it

Making the group the primary customer surface is only an improvement if the agent in that group is
as well-informed as the one it replaces. **Today it is not.** `customer_group` is the only
customer-facing mode with no context spine:

| | `homeowner_dm` | `customer_group` |
|---|---|---|
| `buildAgentBriefing` (memory, directives, open tasks, promises, ops bundle, cross-channel events) | ✅ | ❌ |
| Emits `comms/memory.extract` | ❌ (see below) | ❌ |
| Emits `comms/commitments.extract` | ✅ | ❌ |
| Tools | 16 | 8 |

`runCustomerGroupAgent` loads history, quiet-mode state, and the provider snapshot. Nothing else.
It remembers nothing, learns nothing, and knows nothing about the customer beyond the last few
messages in the thread.

**Blocking requirements before group-first ships:**

1. `customer_group` runs `buildAgentBriefing()` for the resolved customer, same as `homeowner_dm`.
2. Memory and commitment extraction fire for group modes. The mode allowlists in
   `process-inbound.ts` become "every mode" rather than a list that new modes fall off.
3. The group tool registry gains at minimum `photo_triage`. A customer texting a photo of a broken
   gate must not get a worse experience in the group than they would have in a DM.

See §7 for the wider context-spine defects this surfaced.

---

## 6. Implementation order

1. **Ask Blooio the §4.7 questions.** Gates everything in §4.
2. **Context spine for groups** (§5). Without this, group-first is a downgrade.
3. **Provider phone gate** (§3.1).
4. **Adapter-level suppression enforcement** (§4.4, §4.5) + narrowed keywords (§4.2) + actor-kind
   scoping (§4.3).
5. **Group repair sweeper** (§3.2), suppression-aware.
6. **Unify `dispatchToCustomer` to group-first** (§1). One topology.
7. **Suppress the setup wizard** on Village-created groups (§3.3).

---

## 7. Related defects this decision surfaced

Tracked here because they block or degrade the model. Full context in the capability memo.

- `HOMEOWNER_EXTRACTION_SYSTEM` in `src/lib/memory/extract.ts` is **unreachable** — both producers
  of `comms/memory.extract` gate on `provider_dm`. Customer self-reported facts (gate codes,
  scheduling preferences, pets, access notes) are never learned.
- `buildMultiProviderContext` is **dead code** (referenced only by its own test). A homeowner
  working with two Village providers gets no disambiguation.
- `buildDirectivesContext` ignores `scope` / `scopeValue`, so a directive extracted as
  `specific_customer` is injected as a global standing instruction for every customer. It also has
  no `take` limit.
- `record_provider_fact` writes `ConversationContext` (per-conversation), while `BusinessDirective`
  is tenant-level. A fact the provider states over SMS is invisible in their in-app session.
- `get_today_schedule` renders times in server time while querying in provider time.
- No delivery receipts anywhere: "sent" currently means HTTP 2xx.

---

## 8. What has not changed

- **The resolver is still the safety nexus.** Sender-derived tenant identity on the shared number,
  never from message content, never from the endpoint row. See `docs/switchboard.md`.
- **Outbound stays reply-only at the agent-tool layer.** No `send_sms` / `send_email` tool. All
  proactive sends go through `src/lib/delivery/*` or the outbound queue.
- **One Village voice.** Village is a single assistant persona. Providers speak as themselves from
  their own phone or email client, not through a Village-authored "send as provider" path. Inbox
  direct-send remains closed. This model *generalizes* the email CC mechanism to SMS
  rather than reversing it.
- **Village never writes `public.*`.**
- **Fixed-time reschedule consent** lives in the linked `customer_group`. Ensuring that group does not send a dummy opener. The provider's stored draft is the first send. Clear customer yes/no calls Village; unclear replies mark provider attention and leave the JobDay in place..
