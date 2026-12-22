import { describe, expect, it } from "vitest";

import { parseBlooioReaction } from "@/lib/channels/blooio/parse-reaction";

describe("parseBlooioReaction", () => {
  it("reads a carousel like, including which image was tapped", () => {
    const parsed = parseBlooioReaction({
      message_id: "msg_carousel",
      sender: "+15555550100",
      reaction: "+like",
      action: "add",
      part_index: 2,
      direction: "inbound",
      reacted_attachment: {
        index: 2,
        url: "https://example.com/03-booking.png",
        media_type: "image/png",
      },
    });

    expect(parsed).toEqual({
      messageId: "msg_carousel",
      sender: "+15555550100",
      reaction: "+like",
      action: "add",
      partIndex: 2,
      attachmentIndex: 2,
      direction: "inbound",
    });
  });

  it("accepts a data envelope and a remove", () => {
    const parsed = parseBlooioReaction({
      type: "message.reaction",
      data: {
        message_id: "msg_1",
        contact: { identifier: "+15555550111" },
        reaction: "+👍",
        action: "remove",
        part_index: 0,
        reacted_attachment: null,
      },
    });

    expect(parsed).toMatchObject({
      messageId: "msg_1",
      sender: "+15555550111",
      reaction: "+👍",
      action: "remove",
      partIndex: 0,
      attachmentIndex: null,
    });
  });

  it("returns null when the message or sender is missing", () => {
    expect(parseBlooioReaction({ reaction: "+like" })).toBeNull();
    expect(parseBlooioReaction(null)).toBeNull();
  });
});
