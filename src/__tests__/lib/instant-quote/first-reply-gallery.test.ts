import { describe, expect, it } from "vitest";

import {
  renderDirectFirstText,
  renderFirstReplyGallery,
  renderGroupFirstTexts,
  renderRequestReceivedTexts,
  renderMoveToGroupLine,
  SAMPLE_FIRST_REPLY,
} from "@/lib/instant-quote/first-reply-gallery";

describe("first reply gallery", () => {
  it("renders the direct text exactly as the brief's example", () => {
    expect(renderDirectFirstText(SAMPLE_FIRST_REPLY)).toBe(
      "Hi Sarah, it's Clearwater Pro Wash (Reed's assistant). Your house wash runs $450 to $585. Reed has Thu 9am or Fri 2pm open. Want one?",
    );
  });

  it("renders today's group texts and each move line", () => {
    expect(renderGroupFirstTexts(SAMPLE_FIRST_REPLY)[0]).toMatch(/^Hi, this is Village, an assistant for Clearwater Pro Wash\./);
    expect(renderMoveToGroupLine(SAMPLE_FIRST_REPLY, "time_picked", "Thu 9am")).toBe(
      "Adding Reed from Clearwater Pro Wash so you two can lock in Thu 9am.",
    );
  });

  it("covers every variant, with no em dashes anywhere", () => {
    const gallery = renderFirstReplyGallery();
    expect(gallery.map((g) => g.id)).toEqual([
      "direct_two_times",
      "direct_one_time",
      "direct_no_times",
      "direct_held_time",
      "move_time_picked",
      "move_customer_asked_for_person",
      "move_owner_asked",
      "group_today",
    ]);
    for (const entry of gallery) {
      for (const text of entry.texts) expect(text).not.toContain("—");
    }
  });
});

describe("renderRequestReceivedTexts (Meta lead ads test lead preview)", () => {
  const opts = {
    businessName: "Ridgeline Lawn & Wash",
    ownerFirstName: "Jordan",
    services: ["fall leaf cleanup"],
    addressLine1: "48 Wickford Ct",
  };

  it("direct: one text from the business's assistant, no price, no form name", () => {
    const texts = renderRequestReceivedTexts({ ...opts, mode: "direct" });
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Ridgeline Lawn & Wash (Jordan's assistant)");
    expect(texts[0]).toContain("fall leaf cleanup");
    expect(texts[0]).not.toMatch(/\$/);
  });

  it("group: the opener, then the reply", () => {
    const texts = renderRequestReceivedTexts({ ...opts, mode: "group" });
    expect(texts).toHaveLength(2);
    expect(texts[0]).toMatch(/^Hi, this is Village/);
  });

  it("meets the conversation bar: no em dashes, no reply-keyword asks, one question at most", () => {
    for (const mode of ["direct", "group"] as const) {
      for (const text of renderRequestReceivedTexts({ ...opts, mode })) {
        expect(text).not.toMatch(/[\u2013\u2014]/);
        expect(text).not.toMatch(/\breply\s+[A-Z]{2,}\b/);
        expect((text.match(/\?/g) ?? []).length).toBeLessThanOrEqual(1);
      }
    }
  });
});

