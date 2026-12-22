import { describe, expect, it } from "vitest";
import { parseFirstSessionReply } from "@/lib/first-session/parse";

describe("parseFirstSessionReply", () => {
  it("accepts numbered replies", () => {
    expect(parseFirstSessionReply("1")).toEqual({
      kind: "choice",
      role: "home_service",
      leftover: "",
    });
    expect(parseFirstSessionReply("1.")).toEqual({
      kind: "choice",
      role: "home_service",
      leftover: "",
    });
    expect(parseFirstSessionReply("2")).toEqual({
      kind: "choice",
      role: "need_work",
      leftover: "",
    });
    expect(parseFirstSessionReply("2 I need my lawn mowed Saturday")).toEqual({
      kind: "choice",
      role: "need_work",
      leftover: "I need my lawn mowed Saturday",
    });
  });

  it("accepts yes / I run a home service phrases", () => {
    expect(parseFirstSessionReply("yes")).toMatchObject({
      kind: "choice",
      role: "home_service",
    });
    expect(parseFirstSessionReply("Yes, I run a home service")).toMatchObject({
      kind: "choice",
      role: "home_service",
    });
    expect(parseFirstSessionReply("I run a home service")).toMatchObject({
      kind: "choice",
      role: "home_service",
    });
    expect(parseFirstSessionReply("home service provider")).toMatchObject({
      kind: "choice",
      role: "home_service",
    });
  });

  it("accepts no / need work / house phrases", () => {
    expect(parseFirstSessionReply("no")).toMatchObject({ kind: "choice", role: "need_work" });
    expect(parseFirstSessionReply("need work")).toMatchObject({
      kind: "choice",
      role: "need_work",
    });
    expect(parseFirstSessionReply("I need work at my house")).toMatchObject({
      kind: "choice",
      role: "need_work",
    });
    expect(parseFirstSessionReply("house")).toMatchObject({ kind: "choice", role: "need_work" });
  });

  it("does not treat provider alone as a yes", () => {
    expect(parseFirstSessionReply("provider")).toEqual({ kind: "ambiguous" });
    expect(parseFirstSessionReply("I am a provider")).toEqual({ kind: "ambiguous" });
  });

  it("re-asks when both roles or neither appear", () => {
    expect(parseFirstSessionReply("hello")).toEqual({ kind: "ambiguous" });
    expect(parseFirstSessionReply("yes I need work at my house")).toEqual({
      kind: "ambiguous",
    });
    expect(parseFirstSessionReply("")).toEqual({ kind: "ambiguous" });
  });
});
