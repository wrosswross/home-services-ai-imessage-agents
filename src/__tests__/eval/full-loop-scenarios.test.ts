import { describe, expect, it } from "vitest";

import { DAVID_ACCEPTED_BOOKING_ID, KAREN_ACTOR_ID } from "@/eval/ids";
import { fullLoopJourneys } from "@/eval/scenarios/full-loop";

describe("fullLoopJourneys catalog", () => {
  it("ships variant A (group) and variant B (Village 1:1)", () => {
    expect(fullLoopJourneys.map((j) => j.id)).toEqual([
      "full-loop-a-group",
      "full-loop-b-dm",
    ]);
    expect(fullLoopJourneys.every((j) => j.world === "full_loop")).toBe(true);
  });

  it("keeps the same later beats after a different inbound", () => {
    const a = fullLoopJourneys[0]!;
    const b = fullLoopJourneys[1]!;
    expect(a.scenes[0]?.mode).toBe("customer_group");
    expect(b.scenes[0]?.mode).toBe("homeowner_dm");
    expect(a.scenes.map((s) => s.id)).toEqual(b.scenes.map((s) => s.id));
    expect(a.scenes.find((s) => s.id === "confirm-karen")?.mode).toBe("customer_group");
    expect(b.scenes.find((s) => s.id === "confirm-karen")?.mode).toBe("homeowner_dm");
    const laterIds = ["mike-cascade-and-lock", "quote-then-send", "clock-late-then-here", "pay-receipt-review"];
    for (const id of laterIds) {
      expect(a.scenes.find((s) => s.id === id)?.mode).toBe("provider_dm");
      expect(b.scenes.find((s) => s.id === id)?.mode).toBe("provider_dm");
    }
  });

  it("allows one speaker on homeowner_dm and two on the group rebook", () => {
    for (const journey of fullLoopJourneys) {
      for (const scene of journey.scenes) {
        if (scene.mode === "provider_dm" || scene.mode === "homeowner_dm") {
          expect(scene.speakers).toHaveLength(1);
        } else {
          expect(scene.speakers.length).toBeGreaterThanOrEqual(2);
        }
        expect(scene.speakers.map((s) => s.actorId)).toContain(scene.opening.actorId);
      }
    }
  });

  it("grades the cascade write and does not require 26 bookings", () => {
    const a = fullLoopJourneys[0]!;
    expect(
      a.assertions?.some(
        (x) =>
          x.type === "tool_succeeded" &&
          x.toolName === "move_booked_job" &&
          x.sceneId === "mike-cascade-and-lock",
      ),
    ).toBe(true);
    expect(
      a.assertions?.some(
        (x) =>
          x.type === "tool_succeeded" &&
          x.toolName === "lock_standing_plan" &&
          x.sceneId === "mike-cascade-and-lock",
      ),
    ).toBe(true);
    expect(
      a.assertions?.some(
        (x) => x.type === "booking_scheduled_changed" && x.bookingId === DAVID_ACCEPTED_BOOKING_ID,
      ),
    ).toBe(true);
    expect(JSON.stringify(a.assertions)).not.toMatch(/26/);
  });

  it("opens the rebook as Karen and never asks her to invent a last name", () => {
    for (const journey of fullLoopJourneys) {
      expect(journey.scenes[0]?.opening.actorId).toBe(KAREN_ACTOR_ID);
      expect(journey.scenes[0]?.opening.message.toLowerCase()).toMatch(/monday/);
    }
  });
});
