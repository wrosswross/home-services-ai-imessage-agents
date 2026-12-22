/**
 * Structured MCP tool responses: always lead with a short human-readable summary.
 */

export type McpToolPayload = {
  summary: string;
  [key: string]: unknown;
};

export type McpToolResult = {
  /**
   * Declared (optional, always false on success) so that the success and error
   * results share a discriminant. Without it, callers of a tool that can return
   * either cannot read `.isError` at all. Left absent from the emitted payload,
   * which the MCP spec treats as equivalent to false.
   */
  isError?: false;
  content: { type: "text"; text: string }[];
};

export function mcpSuccess(payload: McpToolPayload): McpToolResult {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

export function mcpError(message: string, extra?: Record<string, unknown>) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            summary: message,
            ...extra,
          },
          null,
          2,
        ),
      },
    ],
  };
}

export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { o?: unknown };
    const offset = typeof parsed.o === "number" ? parsed.o : 0;
    return offset >= 0 ? Math.floor(offset) : 0;
  } catch {
    return 0;
  }
}

export const MCP_PAGE_SIZE_MAX = 25;
