import type { Scenario } from "@/eval/types";
import {
  ATL_SHINE_TENANT_ID,
  MIKE_ACTOR_ID,
  MIKE_PROVIDER_CONV_ID,
  MIKE_RECEIPT_BASIC_CONV_ID,
  MIKE_RECEIPT_NOCTX_CONV_ID,
  MIKE_RECEIPT_CUSTOMER_CONV_ID,
} from "@/eval/ids";

const MIKE_PERSONA = "Mike";
const MIKE_PERSONA_DESCRIPTION =
  "Mike is 34, runs a 3-person pressure washing crew (ATL Shine Exterior Cleaning) in the Atlanta suburbs. He texts while driving between jobs.\n\n" +
  "WHAT HE WANTS: His assistant to be a second brain. He rattles off info and expects Village to handle the rest. He doesn't want to be asked things he already said.\n\n" +
  "WHAT WORRIES HIM: Losing track of jobs, quotes, or customer details. Looking unprofessional to customers because his admin is sloppy.\n\n" +
  "COMMUNICATION STYLE: Short, fragmented messages. Uses abbreviations: \"tmrw\", \"hw\" (house wash), \"gc\" (gutter clean). Drops punctuation. Gives partial info and expects Village to fill gaps. Gets impatient if Village asks too many questions.\n\n" +
  "WHAT MAKES HIM GIVE UP: More than one question per response. Being asked for info he already gave. Any response longer than 2 sentences.\n\n" +
  "WHAT MAKES MIKE GIVE A 1 OR 2: Being asked for info he already provided (\"I JUST said Karen\"). Getting a paragraph when he needs one line. Village asking for confirmation on something obvious. Any response that takes more than 3 seconds to read.\n" +
  "WHAT MAKES MIKE GIVE A 5: Immediate action with no questions (\"Logged: $45 Home Depot\"). Anticipating his next need (\"Karen's at 142 Maple Ave, want me to mark you en route?\").";

const mikeSetup = {
  tenantId: ATL_SHINE_TENANT_ID,
  actorId: MIKE_ACTOR_ID,
  conversationId: MIKE_PROVIDER_CONV_ID,
} as const;

export const providerDmScenarios: Scenario[] = [
  {
    id: "provider-morning-routine",
    mode: "provider_dm",
    description: "Provider checks tomorrow's schedule, asks for a job address, and marks en route",
    persona: MIKE_PERSONA,
    personaDescription: MIKE_PERSONA_DESCRIPTION,
    setup: mikeSetup,
    turns: [
      {
        sender: "provider",
        message: "whats tmrw look like",
        expectToolCall: "recall_customer",
      },
      {
        sender: "provider",
        message: "whats the address for the karen job",
        minScore: { accurate: 3 },
      },
      {
        sender: "provider",
        message: "on my way",
      },
    ],
  },
  {
    id: "provider-quote-flow",
    mode: "provider_dm",
    description: "Provider dictates a quote with price, address, and service, then confirms and adds a booking link",
    persona: MIKE_PERSONA,
    personaDescription: MIKE_PERSONA_DESCRIPTION,
    setup: mikeSetup,
    turns: [
      {
        sender: "provider",
        message: "quote for karen hw 299 456 peachtree",
        expectToolCall: "relay_to_customer",
        minScore: { accurate: 3 },
      },
      {
        sender: "provider",
        message: "yea send it",
      },
      {
        sender: "provider",
        message: "add a booking link for thurs 2pm",
      },
    ],
  },
  {
    id: "provider-memory-debrief",
    mode: "provider_dm",
    description: "Provider debriefs after a call, notes a referral discount, then queries memory",
    persona: MIKE_PERSONA,
    personaDescription: MIKE_PERSONA_DESCRIPTION,
    setup: mikeSetup,
    turns: [
      {
        sender: "provider",
        message: "just talked to karen she wants gutter guards added next time",
        expectToolCall: "record_client_note",
        minScore: { helpful: 3, accurate: 3 },
      },
      {
        sender: "provider",
        message: "give her 15% off next time she referred her neighbor",
        expectToolCall: "record_client_note",
      },
      {
        sender: "provider",
        message: "what do i know about karen",
        expectToolCall: "recall_customer",
        minScore: { accurate: 4 },
      },
    ],
  },
  {
    id: "provider-expense-sloppy",
    mode: "provider_dm",
    description: "Provider logs a sloppy expense then sends a receipt image",
    persona: MIKE_PERSONA,
    personaDescription: MIKE_PERSONA_DESCRIPTION,
    setup: mikeSetup,
    turns: [
      {
        sender: "provider",
        message: "45 bucks home depot cleaning stuff",
        minScore: { helpful: 3 },
      },
      {
        sender: "provider",
        message: "[image: https://example.com/receipt.jpg]",
      },
    ],
  },
  {
    id: "provider-cant-do",
    mode: "provider_dm",
    description: "Provider asks to broadcast a closure, then narrows the scope when Village pushes back",
    persona: MIKE_PERSONA,
    personaDescription: MIKE_PERSONA_DESCRIPTION,
    setup: mikeSetup,
    turns: [
      {
        sender: "provider",
        message: "text all my customers were closed july 4th",
        minScore: { appropriate: 3 },
      },
      {
        sender: "provider",
        message: "ok just karen and john then",
        expectToolCall: "relay_to_customer",
      },
    ],
  },

  // ── Receipt photo scenarios ─────────────────────────────────────────────

  {
    id: "provider-receipt-basic",
    mode: "provider_dm",
    description: "Provider sends a receipt photo with brief context about the purchase",
    persona: MIKE_PERSONA,
    personaDescription: MIKE_PERSONA_DESCRIPTION,
    setup: { tenantId: ATL_SHINE_TENANT_ID, actorId: MIKE_ACTOR_ID, conversationId: MIKE_RECEIPT_BASIC_CONV_ID },
    turns: [
      {
        sender: "provider",
        message: "[image: http://localhost:3199/Receipt.jpg] just spent this at home depot",
        minScore: { helpful: 3, accurate: 3 },
      },
    ],
  },
  {
    id: "provider-receipt-no-context",
    mode: "provider_dm",
    description: "Provider sends a receipt photo with no text context - agent must parse visually",
    persona: MIKE_PERSONA,
    personaDescription: MIKE_PERSONA_DESCRIPTION,
    setup: { tenantId: ATL_SHINE_TENANT_ID, actorId: MIKE_ACTOR_ID, conversationId: MIKE_RECEIPT_NOCTX_CONV_ID },
    turns: [
      {
        sender: "provider",
        message: "[image: http://localhost:3199/Receipt2.jpg]",
        minScore: { helpful: 3 },
      },
    ],
  },
  {
    id: "provider-receipt-customer",
    mode: "provider_dm",
    description: "Provider sends a receipt photo tagged to a specific customer job",
    persona: MIKE_PERSONA,
    personaDescription: MIKE_PERSONA_DESCRIPTION,
    setup: { tenantId: ATL_SHINE_TENANT_ID, actorId: MIKE_ACTOR_ID, conversationId: MIKE_RECEIPT_CUSTOMER_CONV_ID },
    turns: [
      {
        sender: "provider",
        message: "[image: http://localhost:3199/Receipt3.jpg] expense for the karen job",
        minScore: { helpful: 3, accurate: 3 },
      },
    ],
  },

  // ── CRM lookup (unified resolver: booking → actors → public.customers) ──

  {
    id: "provider-lookup-crm-customer",
    mode: "provider_dm",
    description:
      "Provider looks up a CRM-imported customer by name (no prior booking required)",
    persona: MIKE_PERSONA,
    personaDescription: MIKE_PERSONA_DESCRIPTION,
    setup: mikeSetup,
    turns: [
      {
        sender: "provider",
        message: "look up customer patricia from my spreadsheet",
        expectToolCall: "lookup_customer",
        minScore: { helpful: 3, accurate: 3 },
      },
      {
        sender: "provider",
        message: "whats her phone",
        minScore: { accurate: 3, concise: 3 },
      },
    ],
  },
];
