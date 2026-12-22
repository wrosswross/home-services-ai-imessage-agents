import { describe, expect, it } from "vitest";
import {
  parseBlooioErrorBody,
  shouldRetryBlooioSend,
} from "@/lib/channels/blooio/send-error";

describe("parseBlooioErrorBody", () => {
  it("retries 5xx and never retries 403 / 429 / safety codes", () => {
    expect(shouldRetryBlooioSend(parseBlooioErrorBody(500, "oops"))).toBe(true);
    expect(shouldRetryBlooioSend(parseBlooioErrorBody(403, '{"code":"reply_only"}'))).toBe(
      false,
    );
    expect(
      shouldRetryBlooioSend(
        parseBlooioErrorBody(429, '{"code":"slow","message":"throttled"}'),
      ),
    ).toBe(false);
    const parsed = parseBlooioErrorBody(429, '{"code":"slow","message":"throttled"}');
    expect(parsed.code).toBe("slow");
    expect(parsed.message).toBe("throttled");
  });
});
