import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/inngest/client", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) =>
        Object.assign((args: unknown) => handler(args), {
          opts,
          trigger,
          fn: handler,
        }),
    ),
  },
}));

import { autoReviewRequest } from "@/inngest/functions/auto-review-request";

function getHandler() {
  return (
    autoReviewRequest as unknown as {
      fn: (args: {
        event: { data: { bookingId: string; providerProfileId: string } };
      }) => Promise<unknown>;
    }
  ).fn;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("auto review request", () => {
  it("does not send on job.completed", async () => {
    const result = await getHandler()({
      event: {
        data: {
          bookingId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
          providerProfileId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        },
      },
    });

    expect(result).toEqual({ skipped: "job_complete_path_retired" });
  });
});
