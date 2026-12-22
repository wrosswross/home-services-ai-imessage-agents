import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpContext } from "@/records/lib/mcp/auth";
import {
  confirmPageUpdate,
  confirmPageUpdateInputSchema,
  getBookingPageStatusTool,
  preparePageChange,
  updateHoursInputSchema,
  updatePageTextInputSchema,
  updateServiceAreaInputSchema,
  updateServicesInputSchema,
} from "@/records/lib/mcp/tools/booking-page";

// Booking page setup and edits. Kept out of register-tools.ts so other tool
// groups can be added there without touching these.

type Extra = { authInfo?: AuthInfo };
// Matches withMcpToolContext's result, which can also carry image blocks
// (growth tools); these booking page tools only ever return text.
type ToolResult =
  | {
      content: (
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      )[];
    }
  | { isError: true; content: { type: "text"; text: string }[] };
type WithContext = (
  toolName: string,
  extra: Extra,
  run: (ctx: McpContext) => Promise<ToolResult>,
) => Promise<ToolResult>;

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Previews a change and returns a token; saves nothing. */
const PREVIEW = READ_ONLY;

/**
 * Changes the public booking page and can remove services, so Claude asks
 * first. Open world because it publishes content anyone on the internet can
 * see (OpenAI's app review counts publishing as open world).
 */
const SAVE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const CONFIRM_STEP =
  "Step 1 of 2: returns the exact changes and a confirmationToken. Nothing is saved. Show the changes to the provider and call confirm_page_update only after they say yes. Requires edit access.";

export function registerBookingPageTools(server: McpServer, withContext: WithContext): void {
  server.registerTool(
    "get_booking_page_status",
    {
      title: "Check booking page setup",
      description:
        "What's set and what's missing on the provider's public booking page: logo, services with prices, service area, hours, headline and description. Use when they ask what's missing, want to finish setup, or before walking them through it. Lists which tool fixes each item.",
      inputSchema: {},
      annotations: { title: "Check booking page setup", ...READ_ONLY },
    },
    async (_args, extra) =>
      withContext("get_booking_page_status", extra, (ctx) => getBookingPageStatusTool(ctx)),
  );

  server.registerTool(
    "update_services",
    {
      title: "Preview service changes",
      description: `Add, rename, reprice or remove services on the booking page. Prices are in cents. Use list_services first to see what is on the menu. A removed service with past jobs or quotes is archived, not deleted. ${CONFIRM_STEP}`,
      inputSchema: updateServicesInputSchema,
      annotations: { title: "Preview service changes", ...PREVIEW },
    },
    async (args, extra) =>
      withContext("update_services", extra, (ctx) =>
        preparePageChange(ctx, "services", args.changes),
      ),
  );

  server.registerTool(
    "update_hours",
    {
      title: "Preview new weekly hours",
      description: `Replace the provider's weekly working hours, which set when customers can book. Send the whole week; days left out become days off. Use get_availability to see the current hours. ${CONFIRM_STEP}`,
      inputSchema: updateHoursInputSchema,
      annotations: { title: "Preview new weekly hours", ...PREVIEW },
    },
    async (args, extra) =>
      withContext("update_hours", extra, (ctx) =>
        preparePageChange(ctx, "hours", args.weeklyHours),
      ),
  );

  server.registerTool(
    "update_service_area",
    {
      title: "Preview service area change",
      description: `Change where the provider works: the main area, the towns listed on the booking page, ZIP codes, and travel radius. ${CONFIRM_STEP}`,
      inputSchema: updateServiceAreaInputSchema,
      annotations: { title: "Preview service area change", ...PREVIEW },
    },
    async (args, extra) =>
      withContext("update_service_area", extra, (ctx) => preparePageChange(ctx, "area", args)),
  );

  server.registerTool(
    "update_page_text",
    {
      title: "Preview headline or description",
      description: `Change the booking page headline (up to 200 characters) or description (up to 1000). Write in the provider's voice and read it back to them. ${CONFIRM_STEP}`,
      inputSchema: updatePageTextInputSchema,
      annotations: { title: "Preview headline or description", ...PREVIEW },
    },
    async (args, extra) =>
      withContext("update_page_text", extra, (ctx) => preparePageChange(ctx, "text", args)),
  );

  server.registerTool(
    "confirm_page_update",
    {
      title: "Save booking page change",
      description:
        "Step 2 of 2: save exactly what an update_* tool previewed. Only call after the provider saw the changes and said yes in this conversation. The token expires after 10 minutes and works once; if the page changed since the preview, this refuses and asks for a new one. Requires edit access.",
      inputSchema: confirmPageUpdateInputSchema,
      annotations: { title: "Save booking page change", ...SAVE },
    },
    async (args, extra) =>
      withContext("confirm_page_update", extra, (ctx) => confirmPageUpdate(ctx, args)),
  );
}
