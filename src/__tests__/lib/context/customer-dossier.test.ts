import { describe, it, expect } from "vitest";

import {
  DOSSIER_STALE_MS,
  hashDossierVersion,
  isDossierFresh,
} from "@/lib/context/customer-dossier";

describe("customer-dossier helpers", () => {
  it("hashDossierVersion is stable for the same parts", () => {
    const a = hashDossierVersion({ memoryCount: 3, taskCount: 1 });
    const b = hashDossierVersion({ memoryCount: 3, taskCount: 1 });
    expect(a).toBe(b);
    expect(a).toHaveLength(32);
  });

  it("isDossierFresh is false when older than 24h", () => {
    const dossier = {
      briefingText: "x",
      versionHash: "h",
      refreshedAt: new Date(Date.now() - DOSSIER_STALE_MS - 1),
    };
    expect(isDossierFresh(dossier)).toBe(false);
  });

  it("isDossierFresh is false on version mismatch", () => {
    const dossier = {
      briefingText: "x",
      versionHash: "old",
      refreshedAt: new Date(),
    };
    expect(
      isDossierFresh(dossier, { currentVersionHash: "new" }),
    ).toBe(false);
  });

  it("isDossierFresh is false when memory is newer than refresh", () => {
    const refreshedAt = new Date(Date.now() - 60_000);
    const dossier = {
      briefingText: "x",
      versionHash: "h",
      refreshedAt,
    };
    expect(
      isDossierFresh(dossier, {
        newestInputAt: new Date(),
      }),
    ).toBe(false);
  });

  it("isDossierFresh is true for a recent matching dossier", () => {
    const dossier = {
      briefingText: "x",
      versionHash: "h",
      refreshedAt: new Date(),
    };
    expect(
      isDossierFresh(dossier, {
        currentVersionHash: "h",
        newestInputAt: new Date(Date.now() - 5_000),
      }),
    ).toBe(true);
  });
});
