import { describe, expect, it } from "vitest";
import { parseBlooioPollVote } from "@/lib/channels/blooio/poll-vote";

describe("parseBlooioPollVote", () => {
  it("reads a flat v2 vote", () => {
    expect(
      parseBlooioPollVote({
        poll_id: "poll_1",
        sender: "+14045550101",
        voted_options: ["Yes, I run a home service"],
      }),
    ).toEqual({
      pollId: "poll_1",
      from: "+14045550101",
      body: "Yes, I run a home service",
      messageSid: "poll-vote:poll_1:+14045550101:Yes, I run a home service",
    });
  });

  it("never reuses the poll or poll message id, so dedupe keeps the vote", () => {
    const vote = parseBlooioPollVote({
      poll_id: "poll_1",
      message_id: "poll_1",
      sender: "+14045550101",
      voted_options: ["Yes, I run a home service"],
    });
    expect(vote?.messageSid).not.toBe("poll_1");
    expect(vote?.messageSid).toMatch(/^poll-vote:/);
  });

  it("reads a v4 envelope", () => {
    const vote = parseBlooioPollVote({
      type: "poll.voted",
      data: {
        poll_id: "poll_2",
        sender: "+14045550999",
        voted_options: ["No, I need work at my house"],
      },
    });
    expect(vote?.body).toBe("No, I need work at my house");
    expect(vote?.from).toBe("+14045550999");
  });

  it("returns null without a sender or option", () => {
    expect(parseBlooioPollVote({ voted_options: ["Yes"] })).toBeNull();
    expect(parseBlooioPollVote({ sender: "+14045550101" })).toBeNull();
  });
});
