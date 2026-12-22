import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { verifyMcpAccessToken } from "@/records/lib/mcp/auth";
import { getMcpIntakeResourceUrl, MCP_SCOPES } from "@/records/lib/mcp/env";
import { registerMcpTools, withMcpToolContext } from "@/records/lib/mcp/register-tools";
import { mcpSuccess } from "@/records/lib/mcp/respond";
import {
  saveBusinessSetup,
  saveBusinessSetupInputSchema,
} from "@/records/lib/mcp/tools/save-business-setup";
import { saveSetupDraft, saveSetupDraftInputSchema } from "@/records/lib/mcp/tools/setup-draft";
import { DRAFT_WRITE_TOOL } from "@/records/lib/mcp/write-support";
import { VILLAGE_MCP_INSTRUCTIONS } from "@/records/lib/mcp/server-instructions";

/**
 * Prototype intake connector (`/api/mcp-intake`).
 *
 * Unlike `/api/mcp`, a client can connect without signing in. Tools in
 * OPEN_TOOLS run for anyone; calling any other tool without a valid token
 * answers HTTP 401 with a `WWW-Authenticate` challenge, which MCP clients
 * treat as "sign in now". The sign-in window (/connect/sign-in) creates a new
 * pro's account from the draft save_setup_draft held. The same gate serves
 * /api/mcp when MCP_OPEN_SETUP is on (see createSetupMcpHandler).
 */

export const INTAKE_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/api/mcp-intake";

export const OPEN_TOOLS = new Set(["start_business_setup", "save_setup_draft"]);

/** The interview Claude runs before an account exists. Nothing is saved yet. */
export const BUSINESS_SETUP_TOPICS = [
  { field: "businessName", ask: "What's the name of your business?" },
  {
    field: "services",
    ask: "What services do you offer, and what do you usually charge for each?",
  },
  { field: "specialties", ask: "Which jobs do you love doing, and which do you turn down?" },
  { field: "serviceArea", ask: "Where do you work? A town, neighborhoods, or ZIP codes." },
  { field: "hours", ask: "Which days and hours do you usually take jobs?" },
  { field: "name", ask: "What's your first and last name?" },
  {
    field: "phone",
    ask: "What's the best cell number for you? Village texts it a code to finish sign-up.",
  },
  { field: "email", ask: "What email should Village use for your account?" },
] as const;

export const SIGNUP_URL = "https://village.example.com/signup";

/** What Claude should do once the interview is done, so it never ends at the read-back. */
export const BUSINESS_SETUP_NEXT_STEPS = [
  "Ask the topics one at a time, then read the answers back for the user to confirm.",
  "Call save_setup_draft with the confirmed answers. It needs no sign-in and sends nothing.",
  "Tell the user one step is left: when Village asks them to connect or sign in, enter the same cell number and the code Village texts them. New pros get their account created from this setup; existing ones are signed in.",
  "Call save_business_setup with the same answers. This is the call that asks the user to sign in; once they have, it saves anything still missing and lists what was already set.",
  "Then call get_business_snapshot to show their business, and offer to draft their first quote.",
] as const;

export function registerIntakeTools(server: McpServer): void {
  server.registerTool(
    "start_business_setup",
    {
      title: "Start Village business setup",
      description:
        "Use when a home-service pro wants to set up Village or learn how it would run their business. Returns the topics Village needs to set up their account: business name, services and prices, specialties, service area, hours and phone. No account or sign-in needed to start. This tool saves nothing; follow nextSteps after the interview to save the answers and finish sign-up.",
      inputSchema: {},
      annotations: {
        title: "Start Village business setup",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () =>
      mcpSuccess({
        summary:
          "These are the topics Village needs to set up a business account. Interview the user, then follow nextSteps to save the answers and finish sign-up in this chat.",
        topics: BUSINESS_SETUP_TOPICS,
        nextSteps: BUSINESS_SETUP_NEXT_STEPS,
        signupUrl: SIGNUP_URL,
        saved: false,
      }),
  );

  server.registerTool(
    "save_setup_draft",
    {
      title: "Hold setup for sign-up",
      description:
        "Hold the confirmed answers from start_business_setup, plus the pro's name, cell and email, until they verify their cell in Village's sign-in window. A new pro's account is then created with this setup. No sign-in needed, and nothing is sent: the sign-in code is only texted when the user asks for it in the sign-in window. Expires after 24 hours.",
      inputSchema: saveSetupDraftInputSchema,
      annotations: {
        title: "Hold setup for sign-up",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => saveSetupDraft(args),
  );

  server.registerTool(
    "save_business_setup",
    {
      title: "Save Village business setup",
      description:
        "Save the confirmed answers from start_business_setup to the user's Village account: business name, about, services with prices, service area, weekly hours and business phone. Only fills what is empty: anything already set is left as is and listed under skipped. Adds services not already on the menu. For first setup only: to change something already set, use update_services, update_hours, update_service_area or update_page_text. Requires sign-in with edit access.",
      inputSchema: saveBusinessSetupInputSchema,
      annotations: { title: "Save Village business setup", ...DRAFT_WRITE_TOOL },
    },
    async (args, extra) =>
      withMcpToolContext("save_business_setup", extra, (ctx) => saveBusinessSetup(ctx, args)),
  );
}

type JsonRpcMessage = { method?: unknown; params?: { name?: unknown } };

/** True when a JSON-RPC body calls a tool that needs a Village account. */
export function callsAccountTool(body: unknown): boolean {
  const messages: JsonRpcMessage[] = Array.isArray(body)
    ? body
    : body && typeof body === "object"
      ? [body as JsonRpcMessage]
      : [];
  return messages.some(
    (m) =>
      m?.method === "tools/call" &&
      !(typeof m.params?.name === "string" && OPEN_TOOLS.has(m.params.name)),
  );
}

/** RFC 6750 / RFC 9728 challenge that tells the client to start sign-in. */
export function signInChallenge(
  requestUrl: string,
  resourceMetadataPath: string = INTAKE_RESOURCE_METADATA_PATH,
): Response {
  const origin = new URL(getMcpIntakeResourceUrl(requestUrl)).origin;
  const metadata = `${origin}${resourceMetadataPath}`;
  const scope = `${MCP_SCOPES.read} ${MCP_SCOPES.write}`;
  return new Response(
    JSON.stringify({
      error: "invalid_token",
      error_description: "Sign in to Village to use this tool.",
    }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": `Bearer error="invalid_token", error_description="Sign in to Village to use this tool.", scope="${scope}", resource_metadata="${metadata}"`,
      },
    },
  );
}

function bearerToken(req: Request): string | undefined {
  const [type, token] = req.headers.get("Authorization")?.split(" ") ?? [];
  return type?.toLowerCase() === "bearer" ? token : undefined;
}

/**
 * An MCP endpoint a new pro can use before they have an account: the setup
 * tools are open, every other tool answers a sign-in challenge until the
 * client has signed in. Used by /api/mcp-intake, and by /api/mcp when
 * MCP_OPEN_SETUP is on.
 */
export function createSetupMcpHandler(options: {
  basePath: string;
  resourceMetadataPath: string;
  serverName: string;
  version: string;
}): (req: Request) => Promise<Response> {
  const handler = createMcpHandler(
    (server) => {
      registerIntakeTools(server);
      registerMcpTools(server);
    },
    {
      serverInfo: { name: options.serverName, version: options.version },
      instructions: VILLAGE_MCP_INSTRUCTIONS,
    },
    {
      basePath: options.basePath,
      maxDuration: 60,
      verboseLogs: process.env.NODE_ENV !== "production",
    },
  );
  const optionalAuthHandler = withMcpAuth(handler, verifyMcpAccessToken, {
    required: false,
    resourceMetadataPath: options.resourceMetadataPath,
  });

  return async (req: Request): Promise<Response> => {
    if (req.method === "POST") {
      const body = await req
        .clone()
        .json()
        .catch(() => null);
      if (callsAccountTool(body)) {
        const auth = await verifyMcpAccessToken(req, bearerToken(req));
        if (!auth) return signInChallenge(req.url, options.resourceMetadataPath);
      }
    }
    return optionalAuthHandler(req);
  };
}

export const mcpIntakeHandler = createSetupMcpHandler({
  basePath: "/api/mcp-intake",
  resourceMetadataPath: INTAKE_RESOURCE_METADATA_PATH,
  serverName: "village-intake",
  version: "0.2.0",
});
