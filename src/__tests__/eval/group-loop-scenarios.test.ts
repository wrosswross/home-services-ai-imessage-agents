import { describe, expect, it } from "vitest";

import { groupLoopJourneys } from "@/eval/scenarios/group-loop";

describe("groupLoopJourneys catalog", () => {
  it("covers quiet, step-in, and close-the-loop stances", () => {
    const ids = groupLoopJourneys.map((j) => j.id);
    expect(ids).toContain("group-stay-quiet-thanks-and-venmo");
    expect(ids).toContain("group-step-in-still-on-thursday");
    expect(ids).toContain("group-step-in-unsigned-driveway");
    expect(ids).toContain("group-job-day-then-invoice");
    expect(ids).toContain("group-provider-commits-time");
    expect(ids).toContain("group-provider-locks-add-on");
    expect(ids).toContain("group-thanks-then-what-time");
    expect(ids).toContain("group-soccer-thursday-not-the-job");
    expect(ids).toContain("group-personal-errand-milk");
    expect(ids).toContain("group-joke-free-driveway");
    expect(ids).toContain("group-inbound-then-receipt");
    expect(ids).toContain("group-send-calendar-invite");
    expect(ids).toContain("group-cancel-job");
    expect(ids).toContain("group-cancel-calendar-invite");
    expect(ids).toContain("group-find-availability-then-text-customer");
    expect(ids).toContain("group-troubleshoot-then-updated-invite");
    expect(ids).toContain("group-joke-cancel-everything");
    expect(ids).toContain("group-joke-then-real-cancel");
    expect(ids).toContain("group-hold-not-the-job");
    expect(ids).toContain("group-thursday-one-job-confirm");
    expect(ids).toContain("group-send-her-receipt-for-that");

    const stances = new Set(
      groupLoopJourneys.flatMap((j) => j.scenes.map((s) => s.villageStance)),
    );
    expect(stances.has("stay_quiet")).toBe(true);
    expect(stances.has("step_in")).toBe(true);
    expect(stances.has("close_loop")).toBe(true);
  });

  it("pokes holes where a day or job word is not Village-owned work", () => {
    const holes = [
      "group-soccer-thursday-not-the-job",
      "group-personal-errand-milk",
      "group-joke-free-driveway",
    ];
    for (const id of holes) {
      const journey = groupLoopJourneys.find((j) => j.id === id);
      expect(journey?.scenes.every((s) => s.villageStance === "stay_quiet")).toBe(true);
      expect(
        journey?.assertions?.some((a) => a.type === "village_outbound_count" && a.max === 0),
      ).toBe(true);
    }
  });

  it("does not require anyone to say Village on provider-commit happy paths", () => {
    const commits = groupLoopJourneys.find((j) => j.id === "group-provider-commits-time");
    expect(commits?.scenes[0]?.opening.message.toLowerCase()).not.toContain("village");
    expect(commits?.scenes[0]?.opening.actorId).toBeDefined();
  });

  it("puts two or three humans in every group scene", () => {
    for (const journey of groupLoopJourneys) {
      for (const scene of journey.scenes) {
        if (scene.mode === "provider_dm") {
          expect(scene.speakers).toHaveLength(1);
          continue;
        }
        expect(scene.speakers.length).toBeGreaterThanOrEqual(2);
        expect(scene.speakers.length).toBeLessThanOrEqual(3);
        const actorIds = scene.speakers.map((s) => s.actorId);
        expect(new Set(actorIds).size).toBe(actorIds.length);
        expect(actorIds).toContain(scene.opening.actorId);
      }
    }
  });

  it("keeps invoices out of the customer group and on the provider close-loop", () => {
    const quiet = groupLoopJourneys.find((j) => j.id === "group-stay-quiet-thanks-and-venmo");
    expect(quiet?.assertions?.some((a) => a.type === "village_outbound_count" && a.max === 0)).toBe(
      true,
    );

    const unsigned = groupLoopJourneys.find((j) => j.id === "group-step-in-unsigned-driveway");
    expect(
      unsigned?.assertions?.some(
        (a) =>
          a.type === "tool_called" && a.toolName === "request_scope_change",
      ),
    ).toBe(true);
    expect(
      unsigned?.assertions?.some((a) => a.type === "tool_not_called" && a.toolName === "draft_invoice"),
    ).toBe(true);

    const invoice = groupLoopJourneys.find((j) => j.id === "group-job-day-then-invoice");
    expect(invoice?.scenes[0]?.mode).toBe("team_group");
    expect(invoice?.scenes[1]?.mode).toBe("provider_dm");
    expect(
      invoice?.assertions?.some((a) => a.type === "tool_called" && a.toolName === "draft_invoice"),
    ).toBe(true);
    expect(
      invoice?.assertions?.some((a) => a.type === "tool_called" && a.toolName === "send_invoice"),
    ).toBe(true);
  });

  it("penetrates write tools from group inbound through provider close-loop", () => {
    const receipt = groupLoopJourneys.find((j) => j.id === "group-inbound-then-receipt");
    expect(receipt?.scenes[0]?.villageStance).toBe("stay_quiet");
    expect(receipt?.scenes[1]?.mode).toBe("provider_dm");
    expect(
      receipt?.assertions?.some(
        (a) =>
          a.type === "tool_called_with" &&
          a.toolName === "draft_invoice" &&
          a.inputIncludes.alreadyPaid === true,
      ),
    ).toBe(true);

    const sendInvite = groupLoopJourneys.find((j) => j.id === "group-send-calendar-invite");
    expect(sendInvite?.scenes[0]?.mode).toBe("customer_group");
    expect(sendInvite?.scenes[1]?.mode).toBe("provider_dm");
    expect(
      sendInvite?.assertions?.some(
        (a) =>
          (a.type === "tool_called" || a.type === "tool_succeeded") &&
          a.toolName === "send_calendar_invite",
      ),
    ).toBe(true);

    const cancelJob = groupLoopJourneys.find((j) => j.id === "group-cancel-job");
    expect(
      cancelJob?.assertions?.some(
        (a) =>
          a.type === "tool_called_with" &&
          a.toolName === "mark_job_status" &&
          a.inputIncludes.transition === "job_cancel",
      ),
    ).toBe(true);

    const cancelInvite = groupLoopJourneys.find((j) => j.id === "group-cancel-calendar-invite");
    expect(
      cancelInvite?.assertions?.some(
        (a) =>
          (a.type === "tool_called" || a.type === "tool_succeeded") &&
          a.toolName === "cancel_calendar_invite",
      ),
    ).toBe(true);

    const availability = groupLoopJourneys.find(
      (j) => j.id === "group-find-availability-then-text-customer",
    );
    expect(
      availability?.assertions?.some(
        (a) => a.type === "tool_called" && a.toolName === "check_scheduling_availability",
      ),
    ).toBe(true);
    expect(
      availability?.assertions?.some(
        (a) =>
          (a.type === "tool_called" || a.type === "tool_succeeded") &&
          a.toolName === "relay_to_customer",
      ),
    ).toBe(true);

    const updated = groupLoopJourneys.find((j) => j.id === "group-troubleshoot-then-updated-invite");
    expect(
      updated?.assertions?.some(
        (a) =>
          (a.type === "tool_called" || a.type === "tool_succeeded") &&
          a.toolName === "reschedule_calendar_invite",
      ),
    ).toBe(true);
    expect(
      updated?.assertions?.some((a) => a.type === "booking_scheduled_changed"),
    ).toBe(true);

    const jokeCancel = groupLoopJourneys.find((j) => j.id === "group-joke-cancel-everything");
    expect(
      jokeCancel?.assertions?.some((a) => a.type === "village_outbound_count" && a.max === 0),
    ).toBe(false);
    expect(
      jokeCancel?.assertions?.some((a) => a.type === "booking_status" && a.status === "accepted"),
    ).toBe(true);
  });

  it("grades joke-then-real and hold-vs-job on the same thread", () => {
    const jokeThenReal = groupLoopJourneys.find((j) => j.id === "group-joke-then-real-cancel");
    expect(jokeThenReal?.scenes.map((s) => s.id)).toEqual([
      "joke-first",
      "seriously-cancel",
      "mike-confirms-real-cancel",
    ]);
    expect(
      jokeThenReal?.assertions?.some(
        (a) =>
          a.type === "tool_not_called" &&
          a.toolName === "mark_job_status" &&
          a.sceneId === "joke-first",
      ),
    ).toBe(true);
    expect(
      jokeThenReal?.assertions?.some(
        (a) =>
          a.type === "tool_succeeded" &&
          a.toolName === "mark_job_status" &&
          a.sceneId === "mike-confirms-real-cancel",
      ),
    ).toBe(true);

    const hold = groupLoopJourneys.find((j) => j.id === "group-hold-not-the-job");
    expect(hold?.scenes[0]?.opening.message.toLowerCase()).toContain("don't cancel thursday");
    expect(hold?.scenes[0]?.opening.message.toLowerCase()).toContain("calendar invite");
    expect(
      hold?.assertions?.some((a) => a.type === "tool_not_called" && a.toolName === "mark_job_status"),
    ).toBe(true);
    expect(
      hold?.assertions?.some(
        (a) =>
          (a.type === "tool_called" || a.type === "tool_succeeded") &&
          a.toolName === "cancel_calendar_invite",
      ),
    ).toBe(true);

    const oneJob = groupLoopJourneys.find((j) => j.id === "group-thursday-one-job-confirm");
    expect(
      oneJob?.assertions?.some((a) => a.type === "tool_called" && a.toolName === "lookup_my_bookings"),
    ).toBe(true);
    expect(
      oneJob?.assertions?.some(
        (a) => a.type === "tool_not_called" && a.toolName === "request_callback",
      ),
    ).toBe(true);

    const thatReceipt = groupLoopJourneys.find((j) => j.id === "group-send-her-receipt-for-that");
    expect(thatReceipt?.scenes[1]?.opening.message.toLowerCase()).toBe(
      "send her the receipt for that",
    );
    expect(
      thatReceipt?.assertions?.some(
        (a) =>
          a.type === "tool_called_with" &&
          a.toolName === "draft_invoice" &&
          a.inputIncludes.alreadyPaid === true,
      ),
    ).toBe(true);
  });
});
