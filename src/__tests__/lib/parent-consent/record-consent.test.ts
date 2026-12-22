import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    consentRecord: { findFirst: vi.fn(), create: vi.fn() },
    actor: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    providerParentLink: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { prisma } from "@/lib/prisma";
import { recordParentConsent } from "@/lib/parent-consent/record-consent";
import type { ParentConsentReviewData } from "@/lib/internal-review/build-emails";

const baseData: ParentConsentReviewData = {
  kind: "consent_submitted",
  minorName: "Ada Lovelace",
  minorEmail: "ada@example.com",
  providerProfileId: "provider-1",
  parentName: "Jamie Parent",
  parentEmail: "jamie@example.com",
  parentPhone: "+14045550100",
  idPhotoUrl: "https://signed/id.png",
  consentRecord: {
    relationship: "guardian",
    approvedAt: "2026-05-09T12:00:00.000Z",
    ipAddress: "1.2.3.4",
  },
  consentTexts: {
    parentAttestationText: "I am the parent/legal guardian...",
    providerAttestationText: "Ada Lovelace agreed to Village's Provider Terms of Service...",
    documentVersion: "June 30, 2026",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("recordParentConsent", () => {
  it("skips non consent_submitted events", async () => {
    const res = await recordParentConsent({ ...baseData, kind: "invitation_sent" });
    expect(res.status).toBe("skipped_not_consent_submitted");
    expect(prisma.consentRecord.findFirst).not.toHaveBeenCalled();
  });

  it("skips when providerProfileId is missing", async () => {
    const res = await recordParentConsent({ ...baseData, providerProfileId: null });
    expect(res.status).toBe("skipped_missing_data");
    expect(prisma.actor.findUnique).not.toHaveBeenCalled();
  });

  it("skips when parentPhone is missing", async () => {
    const res = await recordParentConsent({ ...baseData, parentPhone: null });
    expect(res.status).toBe("skipped_missing_data");
  });

  it("is idempotent — does not duplicate a ConsentRecord for the same provider", async () => {
    vi.mocked(prisma.consentRecord.findFirst).mockResolvedValue({
      id: "existing-record",
    } as never);

    const res = await recordParentConsent(baseData);

    expect(res).toEqual({ status: "already_recorded", consentRecordId: "existing-record" });
    expect(prisma.actor.create).not.toHaveBeenCalled();
    expect(prisma.consentRecord.create).not.toHaveBeenCalled();
  });

  it("creates a new parent Actor, a primary ProviderParentLink, and the ConsentRecord", async () => {
    vi.mocked(prisma.consentRecord.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.create).mockResolvedValue({
      id: "actor-1",
      firstName: "Jamie",
      lastName: "Parent",
      email: "jamie@example.com",
    } as never);
    vi.mocked(prisma.providerParentLink.findFirst)
      .mockResolvedValueOnce(null as never) // existingLink for this actor
      .mockResolvedValueOnce(null as never); // anyActiveLink for this provider
    vi.mocked(prisma.consentRecord.create).mockResolvedValue({
      id: "record-1",
    } as never);

    const res = await recordParentConsent(baseData);

    expect(prisma.actor.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "parent",
        phoneE164: "+14045550100",
        email: "jamie@example.com",
        firstName: "Jamie",
        lastName: "Parent",
      }),
    });

    expect(prisma.providerParentLink.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        providerProfileId: "provider-1",
        parentActorId: "actor-1",
        relationship: "guardian",
        isPrimary: true,
        active: true,
        consentGrantedAt: new Date("2026-05-09T12:00:00.000Z"),
      }),
    });

    expect(prisma.consentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        providerProfileId: "provider-1",
        obtainedMethod: "dashboard",
        consentingActorId: "actor-1",
        parentAttestationText: "I am the parent/legal guardian...",
        providerAttestationText: "Ada Lovelace agreed to Village's Provider Terms of Service...",
        documentVersion: "June 30, 2026",
        artifacts: expect.objectContaining({
          idPhotoUrl: "https://signed/id.png",
          ipAddress: "1.2.3.4",
        }),
      }),
    });

    expect(res).toEqual({ status: "recorded", consentRecordId: "record-1" });
  });

  it("reuses an existing Actor and active ProviderParentLink instead of duplicating them", async () => {
    vi.mocked(prisma.consentRecord.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.findUnique).mockResolvedValue({
      id: "actor-1",
      firstName: "Jamie",
      lastName: "Parent",
      email: "jamie@example.com",
    } as never);
    vi.mocked(prisma.providerParentLink.findFirst).mockResolvedValueOnce({
      id: "link-1",
      active: true,
    } as never);
    vi.mocked(prisma.consentRecord.create).mockResolvedValue({ id: "record-2" } as never);

    await recordParentConsent(baseData);

    expect(prisma.actor.create).not.toHaveBeenCalled();
    expect(prisma.actor.update).not.toHaveBeenCalled();
    expect(prisma.providerParentLink.create).not.toHaveBeenCalled();
    expect(prisma.providerParentLink.update).not.toHaveBeenCalled();
  });

  it("reactivates a previously deactivated ProviderParentLink", async () => {
    vi.mocked(prisma.consentRecord.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.findUnique).mockResolvedValue({
      id: "actor-1",
      firstName: "Jamie",
      lastName: "Parent",
      email: "jamie@example.com",
    } as never);
    vi.mocked(prisma.providerParentLink.findFirst).mockResolvedValueOnce({
      id: "link-1",
      active: false,
    } as never);
    vi.mocked(prisma.consentRecord.create).mockResolvedValue({ id: "record-3" } as never);

    await recordParentConsent(baseData);

    expect(prisma.providerParentLink.update).toHaveBeenCalledWith({
      where: { id: "link-1" },
      data: expect.objectContaining({ active: true, deactivatedAt: null }),
    });
  });

  it("falls back to default attestation text when consentTexts is absent", async () => {
    vi.mocked(prisma.consentRecord.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.findUnique).mockResolvedValue({
      id: "actor-1",
      firstName: "Jamie",
      lastName: "Parent",
      email: "jamie@example.com",
    } as never);
    vi.mocked(prisma.providerParentLink.findFirst).mockResolvedValueOnce({
      id: "link-1",
      active: true,
    } as never);
    vi.mocked(prisma.consentRecord.create).mockResolvedValue({ id: "record-4" } as never);

    await recordParentConsent({ ...baseData, consentTexts: null });

    expect(prisma.consentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        parentAttestationText: expect.stringContaining("parent-consent web form"),
        providerAttestationText: expect.stringContaining("Ada Lovelace"),
        documentVersion: "unknown",
      }),
    });
  });

  it("maps the 'parent' and 'stepparent' relationships to comms' narrower enum", async () => {
    vi.mocked(prisma.consentRecord.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.create).mockResolvedValue({ id: "actor-1" } as never);
    vi.mocked(prisma.providerParentLink.findFirst)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(null as never);
    vi.mocked(prisma.consentRecord.create).mockResolvedValue({ id: "record-5" } as never);

    await recordParentConsent({
      ...baseData,
      consentRecord: { ...baseData.consentRecord, relationship: "stepparent" },
    });

    expect(prisma.providerParentLink.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ relationship: "other" }),
    });
  });
});
