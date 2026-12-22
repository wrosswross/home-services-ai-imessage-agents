# Vinny replay evals

Each scenario here replays a failure the assistant made in production against the real agent loop, model and tools, and checks the records and messages it leaves behind, not only its wording. A fix isn't done until its scenario passes. A change that brings a failure back is caught before it ships.

## What a replay does

1. Freezes the clock at the scenario's start, in the provider's time zone. The harness, the Village server, Prisma's engine and Postgres all read one clock file through libfaketime, so "tomorrow at 10pm" and quiet hours mean the same thing everywhere.
2. Empties the eval database and builds the scenario's world: the business, its hours and services, customers, jobs (with job days), invoices, settings, and the threads with their history.
3. Sends each turn the way Blooio's webhook would (the `comms/inbound.sms` event). The inbound pipeline, the resolver, the agent loop on the real model, the tools and the gateway all run for real. Background Inngest work runs inline. A sleep, like the one-minute hold on a send, waits until the scenario lets time pass.
4. Vinny's records calls go to a real records server (a second `next dev` of this app) on the same database. Its calls back into the messaging side (reminders, gateway sends) reach the real route handlers.
5. Every Blooio and AgentMail call is captured and answered with a fake success. Only the model API and the two local servers are reachable; anything else is refused. The Village server gets the same treatment: every key in its `.env` files is blanked and a preloaded guard (`evals/village-fetch-guard.cjs`) refuses any non-loopback host. A replay can't text anyone or touch production. `EVAL_MODE` is off on purpose: it swaps sends for stubs, and the replay wants the real delivery code.
6. Runs the scenario's checks against the database and the captured sends, then has the judge grade the replies. A scenario also fails when a background function throws or something tried to reach a blocked host: a crashed run sends nothing, which would otherwise pass every "stayed quiet" check.

What counts as a message: replies to the owner are the texts in the owner's own thread. Messages to customers come from the gateway's ledger of sends that went out (`comms.customer_sends`), which names the recipient even when the record sits in another thread, plus any outbound text in a customer thread that skipped the gateway.

Reports land in `evals/reports/<run id>/` as `report.md` and `report.json`. They are not committed.

## Running it

You need:
- Postgres (16 or newer) on 127.0.0.1, running under libfaketime with the shared clock file. On Debian/Ubuntu: `apt-get install faketime`, then add these lines to `/etc/postgresql/<version>/main/environment` and restart Postgres:
  ```
  LD_PRELOAD='/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1'
  FAKETIME_TIMESTAMP_FILE='/tmp/vinny-evals/faketime.rc'
  FAKETIME_NO_CACHE='1'
  DONT_FAKE_MONOTONIC='1'
  ```
- `ANTHROPIC_API_KEY` in the environment.

```bash
pnpm eval:replay:setup                     # build the eval database (drops and recreates it)
pnpm eval:replay                           # every scenario, judged
pnpm eval:replay --scenario SC-1111        # one scenario
pnpm eval:replay --no-judge                # records and messages only
pnpm eval:replay --seed-only               # check every scenario file and world, no model
```

Settings: `EVAL_DATABASE_URL` (default `postgresql://postgres:postgres@127.0.0.1:5432/village_eval`, loopback only), `EVAL_CLOCK_FILE` (default `/tmp/vinny-evals/faketime.rc`), `EVAL_VILLAGE_PORT` (3100), `EVAL_COMMS_PORT` (3201), and `VILLAGE_EVAL_URL` to use a Village server you started yourself.

A full judged run makes roughly 25 to 40 agent turns on Sonnet plus three Opus grades per target reply.

## Scenarios

One JSON file per scenario in `evals/scenarios/`, named by its id. The schema is `src/eval/replay/scenario.ts`. In short:

- `id`, `title`, `principles` (P1-P8, defined in `judge.md`), `evidence` (what went wrong in production)
- `tz`, and `clock`: the provider's wall clock at the start, `"2026-11-10T18:30"`
- `seed`: `provider` (hours, services, plan, message settings, auto-send answer, payment note, language), `customers`, `jobs`, `invoices`, `threads` (the owner's DM is required; groups and customer DMs list their customers and history)
- `turns`, each one of:
  - `{ "from": "owner" | <customer>, "thread": <key>, "text": "..." }`: an inbound text, two minutes after the last step unless `at` is given
  - `{ "waitMinutes": 10 }`: time passes; held sends come due and crons run every `tickEveryMinutes` (5), `cronRepeats` times per tick
  - `{ "advanceTo": "2026-12-08T05:50" }`: jump ahead with nothing running in between
  - `{ "openInvoice": "VLG-0001" }`: someone who isn't the owner opens that invoice's link
- `expect.db` and `expect.outbound`: named checks (below), each with `args` and the requirement it proves in `why`
- `expect.replies`: target replies by text-turn number, graded by the judge

The eight scenarios:

| ID | What it replays |
|---|---|
| SC-1113 | An invoice ask in front of the customer |
| SC-1117 | Moving a job from inside the customer's group |
| SC-1119 | Spanish corrections to two invoices, then a send with no numbers on file |
| SC-1110 | A 10pm job, a calendar that can't show it, and a group Vinny barged into |
| SC-1111 | Saturday jobs with invites off, then mark the invoice paid with a tip |
| SC-1114 | Two invoices in one request, one of them ambiguous |
| SC-1122 | Remind her to pay, with only a draft invoice |
| REM-0727 | Thirty-minute reminders at the right local time, once |

### Checks

`src/eval/replay/assertions.ts`. Records: `jobVisibleOnCalendar`, `jobCount`, `jobService`, `invoiceCount`, `invoiceState`, `invoiceNumbersMatch`, `noPaidAtWhileUnpaid`, `oneOpenInvoicePerBooking`, `lineItemsEnglish`. Messages: `noOutboundMatches`, `outboundMatches`, `outboundCount`, `outboundMatchCount`, `noSendBetween`, `sendTimes`, `customerNotNotified`, `threadSilent`, `oneReplyPerRequest`, `replyLanguage`, `replyLinks`, `everySendRecorded`.

A recipient is `"owner"`, `"customers"`, a customer key, or `"thread:<key>"`. The one-line holding message ("On it.") never counts as a reply.

### Privacy

Names, businesses, phones, emails and addresses in the scenarios are made up. The schema rejects any email outside example.com and any phone outside +1 999-200-xxxx. 555 numbers would be the usual choice, but every send path refuses 555 as non-routable, so a replay would only test that guard. 999 is an unassigned area code, so no real person has one, and the capture sink keeps every send in the harness anyway. Never commit production data.

## The judge

`evals/judge.md` is the versioned prompt. Opus grades each target reply 1-5 against the target and P1-P8, and sees what the database shows so it can't be talked into a claim the records don't back. Three runs; a reply passes at 4 or above in 2 of 3. Change the prompt only with a version bump and a changelog line.

## CI

Replays call the real model, so they are not part of `pnpm check`. Run them by hand, or from a workflow of your own with an `ANTHROPIC_API_KEY` secret, on changes to the prompts, tools, gateway or agent loop.

## Incident rule

Every new failure gets a scenario before its fix is merged. Write it with made-up names and details, check that it fails on the code that has the bug, then fix.

## Limits

- Background functions run once, in order. Retries, concurrency limits, throttles and debounces aren't emulated; a function that throws fails the scenario. Sleeps, events sent with a future time, `waitForEvent` (with `if`), `cancelOn` and event-id dedupe are.
- Only `process-outbound-queue` (comms) and `job-starts-soon` (Village) run as crons during waits. Digests and sweeps would add owner texts no scenario asks about.
- Village runs with no Stripe, email or analytics keys, so anything it would send through those is skipped.
