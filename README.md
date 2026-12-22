# Home Services AI iMessage Agents

An agentic messaging framework for home service businesses. Business owners, crew members, leads and customers all text one assistant over iMessage, SMS or email. The assistant functions as one synchronized brain for a given business. It understands relationship context (e.g., how to appropriately treat customers vs employees vs spam inbounds) and deepens its understanding of each relationship's situation and preferences over time (e.g., preferences related to language, tone). The assistant books jobs, writes quotes and invoices, qualifies leads from Meta ads, plans routes and keeps the books in QuickBooks, and every person it talks to gets only the tools their role allows. Further, the assistant understands what information to escalate across roles (e.g., from a customer to a business owner upon qualification of a Meta lead).

This repo contains a cleaned version of the original repo that ran in production. The product was called "Village," a platform for lawn care, pressure washing, cleaning, junk hauling, auto detailing, and similar residential service businesses. Village's assistant was nicknamed Vinny. This is relevant for future users of the repo as both legacy names are kept in the code, but you can swap them out to whatever names you desire via one command.

This repo was developed in 2026 and will age in time. Nonetheless, I hope it serves as a helpful starting point for future developers to scaffold off of when creating any agentic messaging project. :)

## How it works

```mermaid
flowchart TD
    subgraph Channels
        T["iMessage, SMS, RCS<br/>one-to-one and group texts<br/>(Blooio)"]
        E["Email<br/>(AgentMail)"]
        A["In-app chat"]
        M["MCP client<br/>(Claude and others)"]
    end

    T --> R
    E --> R
    A --> R

    R["Identity resolver<br/>who is this, what is their role,<br/>which business, which conversation"]
    R --> B

    subgraph B["One shared brain per business"]
        direction TB
        AG["Agent for the role<br/>owner, customer, crew, guardian, group"]
        TL["Tools the role may use"]
        ME["Memory, promises made,<br/>cross-channel history"]
        AG --- TL
        AG --- ME
    end

    B --> REC[("Records<br/>customers, jobs, quotes,<br/>invoices, crew")]
    M -->|"OAuth, two-step sends"| REC
    B --> G["Outbound gate<br/>opt-outs, quiet hours, content guard"]
    G --> OUT["Reply on the channel it came in on"]
```

Every channel leads to the same place. A text, an email or an in-app message first goes through the resolver, which decides who the sender is from the database before any model runs. The agent for that role then works with the tools the role allows and with everything the business already knows about that person. An MCP client such as Claude reaches the same records directly, with its own sign-in.

## Group texts

The assistant works in iMessage group threads as well as one-to-one. It can open a group itself and take part in one as a member:

- **Customer groups** put the assistant, the owner and one or more customers in one thread, for example to confirm a visit or sort out a question only the owner can answer (`src/agents/customer-group`).
- **Team groups** put the assistant, the owner and the crew in one thread for dispatch, running late and job status (`src/agents/team-group`).
- **Founder groups** bring a new lead and the founder into one thread straight from a lead ad (`src/lib/first-session/founder-group.ts`).

In a group the assistant addresses people by name, knows each member's role, and stays quiet when two people are talking to each other (`src/lib/group/group-reply-policy.ts`). Group creation and delivery are in `src/lib/delivery` (`customer-provider-group.ts`, `job-crew-group.ts`). Groups are created through Blooio, and when a group cannot be created (for example, the owner has no phone number on file) the message falls back to a one-to-one thread.

## What is in the repository

| Part | Where | What it does |
|---|---|---|
| Identity resolver | `src/lib/resolver.ts` | Works out who is texting (person, role, business, conversation mode) from database rows before any model call. Message content never decides identity. |
| Agents | `src/agents` | One agent per conversation mode: owner, customer, crew member, guardian of a minor owner, customer group thread and team group thread, plus agents for prospects, support email and the waitlist. They share one tool loop in `src/agents/shared/run-loop.ts`. |
| Tools | `src/lib/tools` | 125 tools, composed per request by `composeTools(mode, prefs, role)`. The owner's agent sees 95 of them and a customer's agent sees 21. The full list is in [docs/tools.md](docs/tools.md). |
| Channels | `src/lib/channels` | iMessage, SMS and RCS through Blooio, email through AgentMail. |
| Outbound gate | `src/lib/gateway`, `src/lib/suppression` | Messages to customers pass opt-out checks, quiet hours and a guard that stops internal wording from reaching them. If the gate itself errors, the reply is still sent, a deliberate choice so an outage in a check never leaves a customer unanswered. |
| Background work | `src/inngest` | 65 Inngest functions across the two halves: inbound turns, reminders, digests, follow-ups, imports and the hourly sweep for stale tasks. |
| Memory | `src/lib/memory`, `src/lib/commitments` | Per-customer memory, a ledger of promises made, and a briefing assembled for every agent run. |
| Records API | `src/records`, `src/app/api/internal/comms` | Customers, jobs, quotes, invoices, crew, expenses and plans, behind 44 signed HTTP routes. |
| MCP server | `src/records/lib/mcp`, `src/app/api/mcp` | The same records as tools for Claude and other MCP clients, with OAuth, an audit log and two-step sends. |
| Integrations | `src/records/lib/meta`, `src/records/lib/quickbooks` | Meta lead ads (webhook, Facebook Login connect flow, form matching, Conversions API) and QuickBooks Online sync. |
| Documents | `src/lib/documents`, `src/lib/import` | PDF quotes, invoices and receipts, and spreadsheet import of customers and jobs. |
| Evals | `src/eval`, `evals` | Persona journeys graded by an LLM judge, and replay scenarios that check the records and messages a conversation leaves behind. |

Further reading: [docs/architecture.md](docs/architecture.md), [docs/switchboard.md](docs/switchboard.md) on running many businesses on one shared phone number, and [docs/customer-communication-model.md](docs/customer-communication-model.md).

## Useful for any iMessage agent

Most of the hard problems here had little to do with home services. They were about an agent holding a conversation with a person over text, and those parts carry over to any iMessage or SMS agent:

| Problem | Where | How it is handled |
|---|---|---|
| People text in bursts | `src/lib/coalesce-redis.ts` | "hi", "my faucet is leaking", "in Atlanta" arrive as three messages. They are buffered for a short window and answered as one turn. The buffer lives in Upstash Redis; without the two `UPSTASH_REDIS_*` variables each message is answered on its own. |
| Knowing when to stay quiet | `src/lib/group/group-reply-policy.ts` | In a group thread the assistant speaks when spoken to, or when a question has sat unanswered. The decision runs before the model, so silence costs nothing. |
| Tapbacks | `src/agents/shared/tapback-directive.ts`, `src/lib/presence/reaction-policy.ts` | The model can react with a heart, a thumbs up or a laugh instead of replying. Code keeps it rare: never two in a row. Inbound reactions are read too (`src/lib/channels/blooio/parse-reaction.ts`). |
| Emoji | `src/lib/presence/emoji-limit.ts` | At most one per reply, and none if a recent reply already had one. Extras are stripped in code, never by asking the model again. |
| Sounding like a text | `src/agents/shared/channel-style.ts` | Short sentences, one question per turn, no markdown, and an optional second short text the way a person double-texts. Email gets its own rules. |
| Typing indicators | `src/inngest/functions/inbound-typing.ts` | The typing bubble shows while the agent works and stops when the reply lands. |
| Internal wording leaking out | `src/lib/gateway/content-guard.ts` | A reply that mentions a tool name, a record id or the agent's working notes is caught before it is sent. |
| Opt-outs and quiet hours | `src/lib/suppression`, `src/lib/gateway` | STOP is honored before anything else runs, and messages held overnight go out in the morning. |
| Who is texting | `src/lib/resolver.ts` | Identity comes from the database, never from what the message claims. |

## Getting started

You need Node 22, pnpm 10 and Postgres 16. The values in `.env.example` point at a Postgres on localhost and are enough to start the app. A model API key is needed before an agent can answer, and Blooio, AgentMail, Supabase storage and the other providers are only needed for the features that use them.

```bash
pnpm install
cp .env.example .env.local        # works as is for a local Postgres
pnpm db:setup                     # builds the messaging and records schemas
pnpm dev                          # the app, on http://localhost:3000
pnpm inngest:dev                  # the Inngest dev server, in a second terminal
pnpm seed:dev                     # a sample business, crew and customers
```

Then open `http://localhost:3000/dev/simulator`. It lets you text the assistant as an owner, a customer or a crew member. In Mock mode everything stays in the browser. In Real mode a message runs through the full pipeline (resolver, agent, tools) and no actual text is sent.

`pnpm check` runs the leak scan, the type checker, the linter and the unit tests (about 7,300 tests in 849 files). The unit tests mock every provider, so they need no API key, database or network.

## Evals

Two harnesses ship with the code.

**Replay scenarios** (`evals/`) rebuild a failure seen in production as a small world, with every name and number replaced: a business, its customers, jobs, invoices and message threads. Each turn is sent the way the Blooio webhook would send it, the real agent loop and tools run against a real database under a frozen clock, and the checks read the records and the outbound messages afterward. [evals/README.md](evals/README.md) has the setup.

```bash
pnpm eval:replay:setup            # builds the eval database
pnpm eval:replay --seed-only      # checks every scenario and seeds its world, no model calls
pnpm eval:replay                  # every scenario on the real model, judged
```

**Persona journeys** (`src/eval`) drive multi-turn conversations with simulated owners, customers and crew, and an LLM judge grades each reply against written criteria. Run them with `pnpm eval`.

## Write your example conversations by hand

If I could give one piece of advice to someone building on this, it is to write out good conversations yourself before you tune anything. For each thing the agent does (quoting a price, booking a visit, chasing an unpaid invoice, a crew member running late, a lead who goes quiet), sit down and write several conversations that show how you would want it to go, line by line, the way you would write a play. I encourage you to think about edge cases: a customer who answers in Spanglish, someone who misunderstands a question, someone who texts in bursts, a reply that is an emoji or a reaction instead of a textual yes/no.

[docs/example-conversations.md](docs/example-conversations.md) has nine fictional conversations written this way, as a starting point.

Those conversations do two jobs. They go into the agent's prompt as reference (see `src/agents/homeowner/example-conversations.ts` for the format), and they become the standard the evals are graded against.

Write them by hand. Simulated conversations, where one model plays the customer and another grades the reply, are useful for catching regressions, and the harnesses above lean on them. Agent-generated evals were a poor source of examples in my experience. The examples were often extremely narrow or too easy to pass. To use an analogy, by writing evals yourself, you ensure that the student is not grading her own exam. A model playing a customer writes tidy, complete sentences and answers the question it was asked, and real people do neither. Human communication is too subtle to hand that part off.

## Recommended providers

- **Blooio** for iMessage, SMS and RCS. The adapter is in `src/lib/channels/blooio`. Blooio delivers iMessage with typing indicators, tapbacks and group threads, and the agents use all three.
- **Inngest** for background work. Every inbound message becomes a durable Inngest run, so a slow model call or a retry never drops a text.
- **Anthropic Claude** for the agents. Model calls on the messaging side go through `callClaude()` in `src/lib/claude.ts`, which records token usage per business.

### Using another model provider

The agents were built and tuned on Claude, and an Anthropic key is what works out of the box. Nothing about the design requires it. The request itself is made in one place, `callClaude()` in `src/lib/claude.ts`, and tools are converted to the provider's format in one adapter, `src/agents/shared/tools-adapter.ts`. The rest of the port is the message types: the shared loop and the agents use Anthropic's content blocks (tool use, tool results, thinking blocks that are replayed between tool turns), so those shapes need mapping to your provider's. One helper on the records side, `src/records/lib/anthropic.ts`, has its own client. Expect to re-run the evals afterwards, because the prompts were written against Claude's behaviour.

Whichever provider you choose, turn on prompt caching. Each agent's system prompt is split into a long static part, which is cached, and a short per-turn part, which is not (see `src/agents/homeowner/run.ts` for the pattern). A texting agent sends the same long prompt many times a day, and cached input is billed at a fraction of the normal rate and answers faster. Keep anything that changes per turn out of the cached block, or every message will miss the cache.
- **AgentMail** for inbound and outbound email.
- **Postgres** through Prisma. The messaging tables live in the `comms` schema and the records tables in `public`.

## Using your own names

The product name, the assistant's name, the founder's name and the domain appear in prompts, identifiers, environment variables and tests. One command renames all of them, in file contents and file paths:

```bash
pnpm rebrand --brand Acme --assistant Ava --domain acme.com \
  --founder-first Jordan --founder-last Reed
pnpm check
```

The current names are stored in `brand.config.json`, so the command can be run again. The founder's short background, which the assistant quotes, is plain text in `src/agents/shared/village-facts.ts` and `src/records/lib/mcp/server-instructions.ts`; edit it by hand. Run it before your first database migration, because a few column and enum names carry the brand.

## Life of a text message

Reading these files in order is the fastest way to learn the codebase. Each step names the file that does the work.

1. **Webhook.** Blooio posts the text to `src/app/api/blooio/inbound/route.ts`. The route checks the signature, pushes the text into a short buffer and returns in well under a second.
2. **Burst buffer.** People send three short texts where an email would be one. `src/lib/coalesce-redis.ts` holds them for a few seconds, and `src/inngest/functions/flush-inbound-coalesce.ts` emits one merged `comms/inbound.sms` event.
3. **Turn.** `src/inngest/functions/process-inbound.ts` handles STOP and START first, then hands the event to `runInboundTurn` in `inbound-turn.ts`. Every step is an Inngest step, so a retry resumes where it failed.
4. **Who is this?** `resolveContext()` in `src/lib/resolver.ts` works out the sender, their role, the conversation mode and the business from the database. The result is frozen for the turn and no model output can change it.
5. **Agent.** `generateInboundReply` in `inbound-reply.ts` picks the agent for the mode (`src/agents/<mode>/run.ts`). Each agent builds its prompt, asks `composeTools(mode, prefs, role)` in `src/lib/tools/compose.ts` for the tools this sender may use, and runs the shared loop in `src/agents/shared/run-loop.ts`.
6. **Reply.** `inbound-reply-sender.ts` sends the reply through the channel adapter in `src/lib/channels`, after the checks in `src/lib/gateway` (opt-outs, quiet hours, a content guard, applied to customer-facing threads). The outbound message is saved with the provider's message id.
7. **Afterwards.** Memory and commitment extraction run as separate Inngest functions, off the reply path.

Two words in the comments come from the original deployment. "Comms" is the messaging side (`src/lib`, `src/agents`, `src/inngest`). "The Village app" is the records side (`src/records`).

## How the two halves fit together

In production the messaging service and the records API were two deployments that shared one Postgres database and talked over HMAC-signed HTTP. Here they are one Next.js app. The agents still reach records through the same signed calls (`src/lib/village/records-client.ts`), so the two halves can be split into separate deployments again by pointing `VILLAGE_APP_URL` at another host. That history also explains why there are two Prisma schemas on one database (`prisma/schema.prisma` and `prisma/records.prisma`) and two Inngest apps (`/api/inngest` and `/api/records/inngest`). The messaging side also reads the records tables directly with SQL where a round trip would be wasteful.

## The MCP server

The same business can be run from Claude or any other Model Context Protocol client. The server is at `/api/mcp` (`src/records/lib/mcp`) and exposes about 45 tools: read the schedule, customers, quotes and invoices; create and change jobs; draft, send, void and record payment on documents; manage crew; and edit the public booking page. Sign-in uses OAuth through Stytch Connected Apps, every call is rate limited and written to an audit log, and anything that sends a message or changes a public page takes two steps, a prepare call and a signed confirm call, so a model cannot text a customer in one move. A second, unauthenticated server at `/api/mcp-intake` walks a new owner through setting up a business.

## What is left out

The provider dashboard, the public booking pages, and the hosted quote and invoice pages belong to the Village web and iOS apps, which are not part of this repository. Links the assistant sends to those pages need pages of your own. Brand image files are also left out: the onboarding picture carousel (`src/lib/provider/onboarding-carousel.ts`) and the fonts and logos used by the card images (`src/app/api/cards`) expect files under `public/` that you supply.

## Known rough edges

This is production code that was cleaned up, and a few things still show its history.

- The messaging side reads nearly every setting through `src/lib/env.ts`. The records side (`src/records`) reads `process.env` directly in about a hundred places, as the original app did.
- The agent loop in `src/agents/shared/run-loop.ts` keeps one long function for the turn itself, because the steps share state (bubbles already sent, the reaction, the active model).
- A few files are far longer than they should be, the largest being `src/lib/provider/public-write.ts` (every write the agents make to the records tables, about 2,600 lines) and `src/lib/provider/provider-data.ts` (the matching reads). They are grouped by table and would split cleanly along those groups.
- The signed calls between the two halves sign a timestamp and the business id, with a five minute window. They do not sign the path or the body. That was acceptable between two private deployments; sign the full request before exposing those routes more widely.
- A few small modules exist once per half (the request signature, the phone number normaliser, plan prices), a leftover from the halves being separate repositories.
- The spreadsheet importer uses the `xlsx` package from npm, which is no longer updated there. SheetJS publishes current builds from its own site.
- A full replay eval run needs a model API key. In this repository the scenarios are verified to seed and the records calls to round trip. The graded run has not been repeated since the code was moved here.
- Some tools send links to pages this repository does not contain (see "What is left out").

## Where this came from

This repository is a cleaned and generalized portion of Village, which I built and ran in 2026. Village served paying home service businesses in production, and the lead qualification here handled real leads from Meta lead ads at the top of the funnel.

A few numbers about the original project follow. I share them so that anyone building on this repository can understand how it was used and how large the system it came from was. (This is just meant for context, I do not mean to share these as vanity metrics - if anything, I think it'd be more impressive if I had built Village with far fewer lines of code and far fewer commits).

- The Village application repository holds about 819,000 lines across 5,190 files, 638,000 of them TypeScript. The messaging service was a second repository of 252,000 lines. This repository carries the messaging service and the part of the application it depends on.
- Village's Vercel account ranked in the top 2% of deployers in 2026, with 1,938 deployments.

The people, businesses, phone numbers, email addresses and street addresses in the code and tests are fictional. That includes the founder the assistant offers to bring into a conversation, Avery Hollis, who stands in for whoever runs your deployment. `scripts/leak-scan.mjs` fails the build on any phone number or email address that could belong to a real person.

## Acknowledgements

I am indebted to the models from Anthropic, xAI (Grok) and OpenAI that helped me write this code, and to the customers and beta testers who stress tested it and pushed it to a state I am comfortable publishing.

## License

[MIT](LICENSE)
