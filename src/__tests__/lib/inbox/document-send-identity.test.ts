import { describe, it, expect } from "vitest";

import {
  buildDocumentSendToolCalls,
  documentTaskKindsForTool,
  parseDocumentSendIdentity,
} from "@/lib/inbox/document-send-identity";

const TASK = "33333333-3333-4333-8333-333333333333";
const QUOTE = "44444444-4444-4444-8444-444444444444";

describe("document send identity", () => {
  it("round-trips task and entity identity on toolCalls", () => {
    const payload = buildDocumentSendToolCalls({
      toolName: "send_quote",
      entityKind: "quote",
      entityId: QUOTE,
      taskId: TASK,
    });

    expect(parseDocumentSendIdentity(payload)).toEqual({
      toolName: "send_quote",
      entityKind: "quote",
      entityId: QUOTE,
      taskId: TASK,
    });
  });

  it("reads entity-only payloads without a task id", () => {
    expect(
      parseDocumentSendIdentity([
        { name: "send_invoice", input: { entityKind: "invoice", entityId: QUOTE } },
      ]),
    ).toEqual({
      toolName: "send_invoice",
      entityKind: "invoice",
      entityId: QUOTE,
    });
  });

  it("ignores invented non-uuid ids", () => {
    const payload = buildDocumentSendToolCalls({
      toolName: "send_quote",
      entityKind: "quote",
      entityId: "not-a-uuid",
      taskId: "also-bad",
    });
    expect(JSON.stringify(payload)).not.toContain("not-a-uuid");
    expect(parseDocumentSendIdentity([{ name: "send_quote", input: { taskId: "nope" } }])?.taskId).toBeUndefined();
  });

  it("narrows quote sends away from callback_requested", () => {
    expect(documentTaskKindsForTool("send_quote")).toEqual([
      "quote_requested",
      "confirm_send",
    ]);
    expect(documentTaskKindsForTool("send_invoice")).not.toContain("callback_requested");
  });
});
