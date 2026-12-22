// Tests for the three internal review notification Inngest functions.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendOutboundEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

// Make createFunction synchronous so we can invoke the handler directly.
vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        _opts: { id: string },
        _trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => Object.assign((args: unknown) => handler(args), { fn: handler }),
    ),
    send: vi.fn(),
  },
}));

import {
  sendStudentVerificationReviewEmail,
  sendTrustDocumentReviewEmail,
  sendParentConsentReviewEmail,
} from "@/inngest/functions/send-internal-review-email";

const INTERNAL_REVIEW_EMAIL = "avery@village.example.com";
const HOUSE_TENANT = "00000000-0000-0000-0000-000000000000";

function makeStep() {
  return {
    run: vi.fn().mockImplementation(async (_name: string, fn: () => unknown) => fn()),
  };
}

function invoke(
  fn: unknown,
  data: unknown,
): Promise<unknown> {
  const handler = (fn as { fn: (args: unknown) => Promise<unknown> }).fn;
  return handler({ event: { data }, step: makeStep() });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSendOutboundEmail.mockResolvedValue({
    messageId: "m1",
    threadId: "t1",
    status: "sent",
  });
});

describe("sendStudentVerificationReviewEmail", () => {
  it("emails the owner from the house tenant with the internal_review trigger", async () => {
    await invoke(sendStudentVerificationReviewEmail, {
      studentName: "John Johnson",
      accountEmail: "john@acct.example.com",
      schoolName: "UCLA",
      studentEmail: "john@ucla.example.com",
      expectedGraduationYear: 2027,
      isMinor: true,
      documents: [
        { label: "Student ID", fileName: "id.pdf", url: "https://x/id.pdf" },
      ],
    });

    expect(mockSendOutboundEmail).toHaveBeenCalledTimes(1);
    const arg = mockSendOutboundEmail.mock.calls[0]![0];
    expect(arg.tenantId).toBe(HOUSE_TENANT);
    expect(arg.toEmail).toBe(INTERNAL_REVIEW_EMAIL);
    expect(arg.trigger).toBe("internal_review");
    expect(arg.subject).toContain("John Johnson");
    // Submission details + document link + decision instruction present.
    expect(arg.bodyText).toContain("UCLA");
    expect(arg.bodyText).toContain("john@ucla.example.com");
    expect(arg.bodyText).toContain("id.pdf");
    expect(arg.bodyText).toContain("https://x/id.pdf");
    expect(arg.bodyText).toContain("Minor (under 18): Yes");
    expect(arg.bodyText).toContain("student_status_verified = true");
    expect(arg.bodyHtml).toContain("john@ucla.example.com");
  });
});

describe("sendTrustDocumentReviewEmail", () => {
  it("emails the owner with the document label, file, and link", async () => {
    await invoke(sendTrustDocumentReviewEmail, {
      providerName: "Jordan Smith",
      accountEmail: "jordan@example.com",
      documentLabel: "Certificate of insurance",
      fileName: "coi.pdf",
      url: "https://x/coi.pdf",
    });

    const arg = mockSendOutboundEmail.mock.calls[0]![0];
    expect(arg.toEmail).toBe(INTERNAL_REVIEW_EMAIL);
    expect(arg.trigger).toBe("internal_review");
    expect(arg.subject).toContain("Jordan Smith");
    expect(arg.bodyText).toContain("Certificate of insurance");
    expect(arg.bodyText).toContain("coi.pdf");
    expect(arg.bodyText).toContain("https://x/coi.pdf");
    expect(arg.bodyText).toContain("jordan@example.com");
  });
});

describe("sendParentConsentReviewEmail", () => {
  it("sends the invitation_sent heads-up with contact info", async () => {
    await invoke(sendParentConsentReviewEmail, {
      kind: "invitation_sent",
      minorName: "Ada Lovelace",
      minorEmail: "ada@example.com",
      parentName: "Jamie Parent",
      parentEmail: "jamie@example.com",
      parentPhone: "+14045550100",
    });

    const arg = mockSendOutboundEmail.mock.calls[0]![0];
    expect(arg.toEmail).toBe(INTERNAL_REVIEW_EMAIL);
    expect(arg.trigger).toBe("internal_review");
    expect(arg.subject).toContain("invitation sent");
    expect(arg.subject).toContain("Ada Lovelace");
    expect(arg.bodyText).toContain("Jamie Parent");
    expect(arg.bodyText).toContain("jamie@example.com");
    expect(arg.bodyText).toContain("+14045550100");
    expect(arg.bodyText).toContain("ada@example.com");
  });

  it("sends the consent_submitted review email with the ID photo link", async () => {
    await invoke(sendParentConsentReviewEmail, {
      kind: "consent_submitted",
      minorName: "Ada Lovelace",
      minorEmail: "ada@example.com",
      parentName: "Jamie Parent",
      parentEmail: null,
      parentPhone: "+14045550100",
      idPhotoUrl: "https://signed/id.png",
      consentRecord: {
        relationship: "guardian",
        approvedAt: "2026-05-09T12:00:00.000Z",
        ipAddress: "1.2.3.4",
      },
    });

    const arg = mockSendOutboundEmail.mock.calls[0]![0];
    expect(arg.subject).toContain("review required");
    expect(arg.bodyText).toContain("https://signed/id.png");
    expect(arg.bodyText).toContain("guardian");
    expect(arg.bodyText).toContain("1.2.3.4");
    expect(arg.bodyHtml).toContain("https://signed/id.png");
  });
});
