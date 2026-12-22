import { describe, expect, it } from "vitest";

import {
  countEmoji,
  createTurnEmojiLimiter,
  limitReplyEmoji,
  recentVillageRepliesFromHistory,
} from "@/lib/presence/emoji-limit";

const none: string[] = [];

describe("countEmoji", () => {
  it("counts grapheme clusters, not code points", () => {
    expect(countEmoji("Nice 👍🏽")).toBe(1);
    expect(countEmoji("Family 👨‍👩‍👧 trip ❤️")).toBe(2);
    expect(countEmoji("Flag 🇺🇸 keycap 1️⃣")).toBe(2);
  });

  it("ignores emoticons, typography, and arrows", () => {
    expect(countEmoji("Welcome to Village! :)")).toBe(0);
    expect(countEmoji("Village™ © 2026 ↔ 3 → 4")).toBe(0);
    expect(countEmoji("$45/hr, 2-3 days")).toBe(0);
  });
});

describe("limitReplyEmoji", () => {
  it("keeps one emoji and strips the rest", () => {
    expect(limitReplyEmoji("All set 🎉 see you Thursday 👍", { recentVillageReplies: none })).toEqual({
      text: "All set 🎉 see you Thursday",
      kept: 1,
      stripped: 1,
    });
  });

  it("strips every emoji when Village used one in its last 3 replies", () => {
    const recent = ["Booked.", "Great photo 📸", "Thanks."];
    expect(limitReplyEmoji("Done 🎉!", { recentVillageReplies: recent }).text).toBe("Done!");
  });

  it("ignores emoji older than the last 3 replies", () => {
    const recent = ["Booked.", "Sure.", "Thanks.", "Great photo 📸"];
    expect(limitReplyEmoji("Done 🎉", { recentVillageReplies: recent }).text).toBe("Done 🎉");
  });

  it("tidies spacing around stripped emoji", () => {
    const recent = ["Ok 👍"];
    expect(limitReplyEmoji("🎉 All set, see you 👋 Thursday.", { recentVillageReplies: recent }).text).toBe(
      "All set, see you Thursday.",
    );
    expect(limitReplyEmoji("Thanks 🙏🙏🙏", { recentVillageReplies: recent }).text).toBe("Thanks");
    expect(limitReplyEmoji("Line one 🙂\nLine two", { recentVillageReplies: recent }).text).toBe(
      "Line one\nLine two",
    );
  });

  it("returns the original text untouched when nothing is stripped", () => {
    const text = "Booked for 9am  Thursday.";
    expect(limitReplyEmoji(text, { recentVillageReplies: none }).text).toBe(text);
    expect(limitReplyEmoji("", { recentVillageReplies: none }).text).toBe("");
  });

  it("keeps a multi-codepoint emoji whole", () => {
    expect(limitReplyEmoji("Nice work 👍🏽👍🏽", { recentVillageReplies: none }).text).toBe(
      "Nice work 👍🏽",
    );
  });
});

describe("createTurnEmojiLimiter", () => {
  it("shares one emoji across a turn's bubbles", () => {
    const limit = createTurnEmojiLimiter(none);
    expect(limit("Booked 🎉")).toBe("Booked 🎉");
    expect(limit("Text me if anything changes 👍")).toBe("Text me if anything changes");
  });
});

describe("recentVillageRepliesFromHistory", () => {
  it("returns Village text replies newest first, skipping tool rows and tapbacks", () => {
    const history = [
      { role: "assistant", content: "oldest 🙂" },
      { role: "user", content: "thanks" },
      { role: "assistant", content: "TAPBACK: love" },
      { role: "assistant", content: [{ type: "tool_use" }] },
      { role: "user", content: "when?" },
      { role: "assistant", content: "Thursday at 9." },
      { role: "assistant", content: "Booked." },
    ];
    expect(recentVillageRepliesFromHistory(history)).toEqual([
      "Booked.",
      "Thursday at 9.",
      "oldest 🙂",
    ]);
    expect(recentVillageRepliesFromHistory(history, 1)).toEqual(["Booked."]);
  });
});
