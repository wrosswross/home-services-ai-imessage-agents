import { describe, expect, it } from "vitest";

import { parseGroupCoordinatorReply } from "@/eval/persona-driver";

const KAREN = "eeeeeeee-e0a1-0004-0001-000000000001";
const MIKE = "eeeeeeee-e0a1-0005-0001-000000000001";

describe("parseGroupCoordinatorReply", () => {
  it("accepts a speaker from the allowlist", () => {
    const parsed = parseGroupCoordinatorReply(
      `{"actorId":"${MIKE}","nextMessage":"venmo is fine","sceneComplete":false,"gaveUp":false}`,
      [KAREN, MIKE],
    );
    expect(parsed).toEqual({
      actorId: MIKE,
      nextMessage: "venmo is fine",
      sceneComplete: false,
      gaveUp: false,
    });
  });

  it("rejects an actor who is not in the scene", () => {
    expect(
      parseGroupCoordinatorReply(
        `{"actorId":"not-a-speaker","nextMessage":"hi","sceneComplete":false,"gaveUp":false}`,
        [KAREN, MIKE],
      ),
    ).toBeNull();
  });

  it("strips markdown fences", () => {
    const parsed = parseGroupCoordinatorReply(
      "```json\n" +
        `{"actorId":"${KAREN}","nextMessage":"thanks","sceneComplete":true,"gaveUp":false}\n` +
        "```",
      [KAREN, MIKE],
    );
    expect(parsed?.sceneComplete).toBe(true);
    expect(parsed?.actorId).toBe(KAREN);
  });
});
