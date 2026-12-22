import { describe, expect, it } from "vitest";

import { buildUnprovisionedProviderAlertEmail } from "@/lib/internal-review/build-emails";

describe("buildUnprovisionedProviderAlertEmail", () => {
  it("includes provider id, slug, email, and created-at for each healed provider", () => {
    const built = buildUnprovisionedProviderAlertEmail({
      providers: [
        {
          providerProfileId: "provider-1",
          slug: "joes-mowing",
          ownerEmail: "joe@example.com",
          createdAt: "2026-06-01T12:00:00.000Z",
        },
      ],
    });

    expect(built.subject).toContain("1");
    expect(built.subject.toLowerCase()).toContain("investigate");
    expect(built.bodyText).toContain("provider-1");
    expect(built.bodyText).toContain("joes-mowing");
    expect(built.bodyText).toContain("joe@example.com");
    expect(built.bodyText).toContain("2026-06-01T12:00:00.000Z");
    expect(built.bodyText.toLowerCase()).toContain("investigate");
    expect(built.bodyHtml).toContain("provider-1");
    expect(built.bodyHtml).toContain("joes-mowing");
  });

  it("pluralizes the subject correctly for multiple healed providers", () => {
    const built = buildUnprovisionedProviderAlertEmail({
      providers: [
        {
          providerProfileId: "provider-1",
          slug: "joes-mowing",
          ownerEmail: "joe@example.com",
          createdAt: "2026-06-01T12:00:00.000Z",
        },
        {
          providerProfileId: "provider-2",
          slug: "amys-cleaning",
          ownerEmail: "amy@example.com",
          createdAt: "2026-06-02T09:30:00.000Z",
        },
      ],
    });

    expect(built.subject).toContain("2");
    expect(built.subject).toContain("providers");
    expect(built.bodyText).toContain("provider-2");
    expect(built.bodyText).toContain("amy@example.com");
  });
});
