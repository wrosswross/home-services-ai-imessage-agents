import { describe, expect, it } from "vitest";

import { apiErrorBody } from "@/records/lib/api/errors";

describe("api error helpers", () => {
  it("standardizes user-visible errors with message keys", () => {
    expect(apiErrorBody("Not authenticated", "ApiErrors.auth.notAuthenticated")).toEqual({
      error: "Not authenticated",
      messageKey: "ApiErrors.auth.notAuthenticated",
    });
  });
});
