import { describe, it, expect } from "vitest";

import {
  formatToolOk,
  formatToolFailed,
} from "@/lib/tools/shared/format-tool-result";

describe("formatToolOk", () => {
  it("prefixes success messages with OK:", () => {
    expect(formatToolOk("Quote created and sent as PDF.")).toBe(
      "OK: Quote created and sent as PDF.",
    );
  });

  it("is idempotent when already prefixed", () => {
    expect(formatToolOk("OK: already good")).toBe("OK: already good");
    expect(formatToolOk("ok: lowercase")).toBe("ok: lowercase");
  });

  it("preserves multi-line bodies after the prefix", () => {
    expect(formatToolOk("Line one.\nLine two.")).toBe("OK: Line one.\nLine two.");
  });
});

describe("formatToolFailed", () => {
  it("prefixes failure messages with FAILED:", () => {
    expect(formatToolFailed("could not create the quote")).toBe(
      "FAILED: could not create the quote",
    );
  });

  it("is idempotent when already prefixed", () => {
    expect(formatToolFailed("FAILED: already failed")).toBe(
      "FAILED: already failed",
    );
  });
});
