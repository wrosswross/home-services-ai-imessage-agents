import { describe, expect, it } from "vitest";

import {
  DOCUMENT_SMS_MAX_LENGTH,
  DocumentSmsBodyError,
  resolveEditedDocumentSmsBody,
} from "@/lib/inbox/document-sms-body";

const PUBLIC_URL = "https://village.example.com/quotes/tok-1";

describe("resolveEditedDocumentSmsBody", () => {
  it("keeps provider edits and inserts the canonical link exactly once", () => {
    const body = resolveEditedDocumentSmsBody({
      kind: "quote",
      publicUrl: PUBLIC_URL,
      editedBody: "Ada, quote is ready: [Quote link]. Thanks.",
    });
    expect(body).toBe(`Ada, quote is ready: ${PUBLIC_URL}. Thanks.`);
    expect(body.split(PUBLIC_URL)).toHaveLength(2);
  });

  it("appends the canonical link when the edit omitted it", () => {
    const body = resolveEditedDocumentSmsBody({
      kind: "quote",
      publicUrl: PUBLIC_URL,
      editedBody: "Ada, quote is ready. Thanks.",
    });
    expect(body).toBe(`Ada, quote is ready. Thanks. ${PUBLIC_URL}`);
    expect(body.split(PUBLIC_URL)).toHaveLength(2);
  });

  it("replaces a stale document path so the canonical URL appears once", () => {
    const body = resolveEditedDocumentSmsBody({
      kind: "invoice",
      publicUrl: "https://village.example.com/invoices/tok-1",
      editedBody: "Invoice VLG-1: /invoices/oldtok and /invoices/oldtok",
    });
    expect(body).toBe("Invoice VLG-1: https://village.example.com/invoices/tok-1 and");
    expect(body.split("https://village.example.com/invoices/tok-1")).toHaveLength(2);
  });

  it("rejects an empty enabled message without echoing the body", () => {
    try {
      resolveEditedDocumentSmsBody({
        kind: "quote",
        publicUrl: PUBLIC_URL,
        editedBody: "   ",
      });
      throw new Error("expected empty body to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DocumentSmsBodyError);
      expect((err as DocumentSmsBodyError).code).toBe("empty_message");
      expect(String(err)).not.toContain("Ada");
    }
  });

  it("rejects a body that exceeds the route maximum after the link is inserted", () => {
    const editedBody = `${"x".repeat(DOCUMENT_SMS_MAX_LENGTH)} [Quote link]`;
    expect(() =>
      resolveEditedDocumentSmsBody({
        kind: "quote",
        publicUrl: PUBLIC_URL,
        editedBody,
      }),
    ).toThrow(/480 characters or fewer/);
  });
});
