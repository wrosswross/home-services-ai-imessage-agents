import { describe, it, expect } from "vitest";
import { z } from "zod";

import { zodToJsonSchema, toolsToAnthropicFormat } from "@/agents/shared/tools-adapter";

const sendCalendarInviteParams = z.object({
  title: z.string().describe("Event title"),
  startIso: z.string().describe("ISO 8601 start"),
  durationMinutes: z.number().int().positive().describe("Duration in minutes"),
  attendeeEmails: z.array(z.string().email()).describe("Attendee email addresses"),
  location: z.string().optional(),
  description: z.string().optional(),
});

describe("zodToJsonSchema", () => {
  it("exports attendeeEmails as an array for send_calendar_invite", () => {
    const schema = zodToJsonSchema(sendCalendarInviteParams);

    expect(schema.properties).toMatchObject({
      attendeeEmails: {
        type: "array",
        items: { type: "string" },
      },
    });
    expect(schema.required).toContain("attendeeEmails");
    expect(schema).not.toEqual({ type: "object", properties: {} });
  });

  it("supports nested arrays on generic objects", () => {
    const schema = zodToJsonSchema(
      z.object({
        tags: z.array(z.string()),
        count: z.number(),
      }),
    );

    expect(schema.properties).toMatchObject({
      tags: { type: "array", items: { type: "string" } },
      count: { type: "number" },
    });
  });
});

describe("toolsToAnthropicFormat", () => {
  it("includes send_calendar_invite input_schema with attendeeEmails array", () => {
    const mockTool = {
      name: "send_calendar_invite",
      description: "Send calendar invite",
      parameters: sendCalendarInviteParams,
      handler: async () => "ok",
    };

    const [tool] = toolsToAnthropicFormat([
      mockTool as Parameters<typeof toolsToAnthropicFormat>[0][number],
    ]);

    expect(tool.name).toBe("send_calendar_invite");
    expect(tool.input_schema.properties).toHaveProperty("attendeeEmails");
    expect(
      (tool.input_schema.properties as Record<string, { type: string }>).attendeeEmails
        .type,
    ).toBe("array");
  });
});
