# Architecture

How a message travels through the system, and where each responsibility lives. If this file and the code disagree, the code wins.

**Models:** the main agent loops use Claude Sonnet 5.5 (`CLAUDE_MAIN_AGENT` in `src/lib/claude.ts`). Classifiers, vision helpers and other structured sub-calls inside tools use Haiku 5.5 (`CLAUDE_HAIKU`).

---

## The two halves

The messaging side receives inbound SMS, iMessage and RCS (Blooio) and email (AgentMail), resolves identity deterministically, runs a mode-scoped Claude agent, and replies on the same channel. The records side (`src/records`) owns customers, jobs, quotes and invoices. In production they were separate deployments sharing one Postgres database; here they are one app, and the agents still reach records over signed HTTP.

| Schema | Owner | Holds |
|---|---|---|
| `comms.*` | messaging (`prisma/schema.prisma`) | conversations, messages, actors, endpoints, memory, ledger, tasks |
| `public.*` | records (`prisma/records.prisma`) | users, businesses, bookings, quotes, invoices |

The messaging side reads `public.*` with raw SQL and writes to it only through `src/lib/provider/public-write.ts` or the records API.

---

## Pipeline

```
Webhook (Blooio / AgentMail)
  → route handler (<250ms): verify signature, enqueue Inngest event
  → Inngest function (durable steps)
       1. dedupe
       2. opt-out / opt-in (SMS, before resolve — see suppression)
       3. resolveContext()          ← safety nexus; freezes Ctx
       4. persist inbound Message
       5. mode agent (tool loop)
       6. delivery adapter send
       7. persist outbound Message (+ TransportLedger on SMS)
       8. post-turn hooks (task sync, memory and commitments extraction)
```

Primary inbound functions:

| Channel | Webhook | Inngest function |
|---|---|---|
| SMS | `src/app/api/blooio/inbound` | `src/inngest/functions/process-inbound.ts` |
| Email | `src/app/api/agentmail/inbound/route.ts` | `src/inngest/functions/process-inbound-email.ts` |
| In-app assistant | Inbox / assistant APIs | `src/lib/assistant/chat-turn.ts` |

Shared-number switchboard: all SMS arrives on one Blooio number owned by the Village house tenant with `is_shared = true`. Tenant identity comes from the **sender's** actor record, never from the endpoint row. Details: `docs/switchboard.md`.

Outbound SMS from-address resolution: `getSmsSenderAddress()` in `src/lib/delivery/sms-sender.ts`. DM conversation keys: `dmConversationSid()` in `src/lib/channels/conversation-sid.ts`.

---

## Agent entrypoints

Nine runnable agents under `src/agents/`:

| Entrypoint | Mode / purpose |
|---|---|
| `homeowner/run.ts` | `homeowner_dm` (intake-only until attribution) |
| `provider/run.ts` | `provider_dm` (business brain + Inbox delegate) |
| `customer-group/run.ts` | `customer_group` (attributed customer surface) |
| `team-group/run.ts` | `team_group` |
| `crew/run.ts` | `crew_dm` |
| `parent/run.ts` | `parent_dm` |
| `support/run.ts` | Village support inbox (email) |
| `waitlist/run.ts` | Waitlist welcome replies (email, pre-onboarding) |
| `prospect/run.ts` | A business owner who is not signed up yet (shared number) |

Shared loop: `src/agents/shared/run-loop.ts` (AgentKit tool loop, adaptive thinking on Sonnet 5.5, `rawAssistantContent` replay across turns).

Tool registries are composed per request by `composeTools(mode, prefs, role)` in `src/lib/tools/compose.ts`. There is **no** agent `send_sms` / `send_email` tool. Outbound at the tool layer is reply-only; proactive and coordination sends go through `src/lib/delivery/*` or the outbound queue.

Canonical tool inventory: `docs/tools.md` (generated from the registry; see `pnpm docs:tools`).

---

## Conversation modes

Six Prisma `ConversationMode` values, plus two email-only agent paths that reuse tooling rather than new enum values:

| Mode | Participants | Trust boundary |
|---|---|---|
| `provider_dm` | Village ↔ provider | Full business tools; private |
| `homeowner_dm` | Village ↔ homeowner | Intake-only until attribution; not the long-lived customer surface |
| `crew_dm` | Village ↔ crew member | Schedule reads + own `mark_job_status` |
| `parent_dm` | Village ↔ guardian | Read-only on linked minor |
| `customer_group` | Village + provider + customers | Attributed customer surface (group-first) |
| `team_group` | Village + provider + crew | Shared crew room |
| support (email path) | Village support inbox | Homeowner-leaning tools |
| waitlist (email path) | Waitlist welcome inbox | Product preview / onboarding |

Product delivery topology (group-first for customers): `docs/customer-communication-model.md`.

---

## Delivery layer

`src/lib/delivery/` owns putting messages on the wire outside the agent reply path:

| Module | Role |
|---|---|
| `dispatch-to-customer.ts` | Shared customer dispatcher (SMS + email); SMS is group-first |
| `customer-provider-group.ts` | Group create / send helpers |
| `notify-customer-booking.ts` | Booking coordination (group-first path) |
| `notify-provider.ts` | Provider DM SMS helper |
| `dispatch-to-crew.ts` | Crew fan-out |
| `deliver-customer-sms.ts` | Lower-level SMS delivery |
| `sms-sender.ts` | From-number resolution |
| `is-eval-mode.ts` | `EVAL_MODE` no-op for live channels |

Channel adapters: `src/lib/channels/blooio/*`, `src/lib/channels/agentmail/*`.

Transport audit: `comms.transport_ledger` (`TransportLedger`).

---

## Context spine

Agents share customer context through four mechanisms (do not invent parallel paths):

1. **`buildAgentBriefing()`** — `src/lib/context/agent-briefing.ts`. Memory, directives, open tasks, commitments, recent `ConversationEvent`s, ops bundle. Injected into homeowner, provider, and customer_group runs.
2. **`ConversationEvent` spine** — `comms.conversation_events` for cross-channel history.
3. **Commitments ledger** — `comms.commitments`, extracted post-turn (`comms/commitments.extract`).
4. **Task timelines + sweeper** — `comms.inbox_task_events` via `recordTaskEvent()`; `sweep-open-loops` cron for stale Needs You / overdue commitments.

Memory modules: `src/lib/memory/*`.

---

## Proactive and scheduled work

The system also starts conversations. Initiators include:

- `sweep-open-loops`: Needs You and commitment nudges, plus the appointment confirmation queue 24 hours ahead
- `sweep-group-repair`: heal attributed `homeowner_dm` threads into `customer_group`
- `process-outbound-queue` — approval-gated queue (**email channel only** today)
- `notify-schedule-change` — calendar / change fan-out
- `notify-parent-new-booking` — parent SMS on booking confirm
- digests, payment / quote follow-ups, auto-review request, agreement visit reminder

Proactive SMS is budgeted and group-first. Agent tools must not expose a free-form send primitive.

---

## Needs You tasks

Work that needs the owner becomes a task with a durable timeline (`comms.inbox_task_events`). The APIs are in `src/app/api/inbox/**` with logic in `src/lib/inbox/`. The web inbox that sat on top of them is not part of this repository.

---

## Hard constraints

- Never bypass `resolveContext()`. Never hand-build a `Ctx` (the one exception is `resolveAppSessionContext` for in-app sessions).
- Never accept tenant identity from message content or from the shared-number endpoint row.
- Read environment variables through `src/lib/env.ts` on the messaging side.
- Filter every query by `tenantId`.
- No em dashes in customer-facing copy.
- Wrap every Anthropic call in `callClaude()` so token usage is recorded.

---

## Related docs

| Doc | Role |
|---|---|
| `README.md` | Overview, setup and where the code came from |
| `docs/switchboard.md` | Shared-number routing |
| `docs/customer-communication-model.md` | Group-first product decision |
| `docs/tools.md` | Generated tool registry |
| `evals/README.md` | Replay scenarios and how to run them |
