import { describe, it, expect } from "vitest";

import { pickPreferredInboxTask } from "@/lib/inbox/task-match";

describe("pickPreferredInboxTask", () => {
  it("prefers an exact subjectActorId over an unscoped row", () => {
    const picked = pickPreferredInboxTask(
      [
        { subjectActorId: null, createdAt: new Date("2026-08-29T17:00:00.000Z") },
        { subjectActorId: "actor-1", createdAt: new Date("2026-08-29T16:00:00.000Z") },
      ],
      "actor-1",
    );
    expect(picked?.subjectActorId).toBe("actor-1");
  });

  it("falls back to a null-subject row before any other kind-matched row", () => {
    const picked = pickPreferredInboxTask(
      [
        { subjectActorId: "other", createdAt: new Date("2026-08-29T18:00:00.000Z") },
        { subjectActorId: null, createdAt: new Date("2026-08-29T16:00:00.000Z") },
      ],
      "actor-1",
    );
    expect(picked?.subjectActorId).toBeNull();
  });
});
