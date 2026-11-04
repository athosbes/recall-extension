import { describe, expect, it } from "vitest";
import { matchPendingScreenshot, PENDING_SCREENSHOT_TTL, type PendingScreenshot } from "./pending-screenshot";

const CROP = "data:image/png;base64,iVBORw0KGgo=";

function queued(overrides: Partial<PendingScreenshot> = {}): PendingScreenshot {
  return {
    dataUrl: CROP,
    tabId: 7,
    normalizedUrl: "mail.example.com/inbox",
    domain: "mail.example.com",
    capturedAt: Date.now(),
    ...overrides,
  };
}

const onThatPage = { tabId: 7, normalizedUrl: "mail.example.com/inbox" };

describe("matchPendingScreenshot", () => {
  it("attaches a crop to the page it was taken from", () => {
    const match = matchPendingScreenshot(queued(), onThatPage);
    expect(match).toEqual({ status: "ready", dataUrl: CROP, domain: "mail.example.com" });
  });

  // The whole point of the finding: a crop of an authenticated page used to be
  // attached to whatever the popup happened to be building next.
  it("refuses to attach a crop to a different page", () => {
    expect(matchPendingScreenshot(queued(), { tabId: 7, normalizedUrl: "example.com/other" })).toEqual({
      status: "elsewhere",
      domain: "mail.example.com",
    });
  });

  // Same URL in a second tab is still not the window the user was looking at.
  it("refuses to attach a crop taken in another tab", () => {
    expect(matchPendingScreenshot(queued(), { ...onThatPage, tabId: 9 })).toEqual({
      status: "elsewhere",
      domain: "mail.example.com",
    });
  });

  it("refuses when the page has no canonical URL to match on", () => {
    expect(
      matchPendingScreenshot(queued({ normalizedUrl: "" }), { tabId: 7, normalizedUrl: "" }).status,
    ).toBe("elsewhere");
  });

  it("expires a crop nobody collected", () => {
    const stale = queued({ capturedAt: Date.now() - PENDING_SCREENSHOT_TTL - 1 });
    expect(matchPendingScreenshot(stale, onThatPage).status).toBe("expired");
  });

  it("keeps one that is still within the window", () => {
    const recent = queued({ capturedAt: Date.now() - PENDING_SCREENSHOT_TTL + 5_000 });
    expect(matchPendingScreenshot(recent, onThatPage).status).toBe("ready");
  });

  // Session storage is a boundary like any other, so the envelope read back out
  // of it is validated rather than assumed.
  it("ignores anything that is not a crop we could have produced", () => {
    expect(matchPendingScreenshot(undefined, onThatPage).status).toBe("none");
    expect(matchPendingScreenshot("data:image/png;base64,x", onThatPage).status).toBe("none");
    expect(
      matchPendingScreenshot(queued({ dataUrl: "https://evil.example/beacon.png" }), onThatPage).status,
    ).toBe("none");
    expect(matchPendingScreenshot(queued({ tabId: "7" as unknown as number }), onThatPage).status).toBe(
      "none",
    );
  });

  it("takes the clock from the caller so the rule can be pinned", () => {
    const pending = queued({ capturedAt: 1_000 });
    expect(matchPendingScreenshot(pending, { ...onThatPage, now: 1_000 }).status).toBe("ready");
    expect(
      matchPendingScreenshot(pending, { ...onThatPage, now: 1_000 + PENDING_SCREENSHOT_TTL + 1 }).status,
    ).toBe("expired");
  });
});
