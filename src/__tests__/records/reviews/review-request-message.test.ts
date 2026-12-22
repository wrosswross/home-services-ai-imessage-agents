import { describe, expect, it } from "vitest";
import {
  reviewPlaceFromUrl,
  reviewRequestCaption,
  reviewRequestMessage,
} from "@/records/lib/messaging/copy";

describe("reviewRequestCaption", () => {
  it("thanks first and names the Village service", () => {
    expect(
      reviewRequestCaption({ destination: "village", serviceName: "Lawn care" }),
    ).toBe("Thanks again for having us. How was the Lawn care?");
  });

  it("omits the service clause when the name is missing", () => {
    expect(reviewRequestCaption({ destination: "village" })).toBe(
      "Thanks again for having us. How did we do?",
    );
  });

  it("names Google and Yelp from the URL host", () => {
    expect(
      reviewRequestCaption({
        destination: "external",
        reviewUrl: "https://g.page/r/abc",
      }),
    ).toBe("Thanks again for having us. A Google review would mean a lot.");
    expect(
      reviewRequestCaption({
        destination: "external",
        reviewUrl: "https://www.yelp.com/writeareview/biz/x",
      }),
    ).toBe("Thanks again for having us. A Yelp review would mean a lot.");
  });

  it("uses generic copy for an unknown external host", () => {
    expect(
      reviewRequestCaption({
        destination: "external",
        reviewUrl: "https://reviews.example/x",
      }),
    ).toBe("Thanks again for having us. If you have a minute, we would love a review.");
  });
});

describe("reviewRequestMessage", () => {
  it("puts the URL on its own paragraph after the caption", () => {
    const url = "https://village.example.com/reviews/abcTok123";
    const msg = reviewRequestMessage({
      destination: "village",
      serviceName: "Detailing",
      reviewUrl: url,
    });
    expect(msg).toBe(`Thanks again for having us. How was the Detailing?\n\n${url}`);
    expect(msg).not.toContain("⭐");
    expect(msg).not.toContain("Excellent experience");
  });
});

describe("reviewPlaceFromUrl", () => {
  it("classifies Google, Yelp, and other hosts", () => {
    expect(reviewPlaceFromUrl("https://maps.google.com/x")).toBe("google");
    expect(reviewPlaceFromUrl("https://yelp.com/biz/x")).toBe("yelp");
    expect(reviewPlaceFromUrl("https://example.com")).toBe("other");
  });
});
