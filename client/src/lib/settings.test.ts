import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAPTURE_PAGE_TEXT,
  CONFIRM_BEFORE_SAVE,
  readCapturePageText,
  readConfirmBeforeSave,
  writeCapturePageText,
  writeConfirmBeforeSave,
} from "./settings";

function fakeStorage(initial: Record<string, unknown> = {}) {
  const bag = { ...initial };
  return {
    bag,
    local: {
      get: vi.fn(async (key: string) => (key in bag ? { [key]: bag[key] } : {})),
      set: vi.fn(async (patch: Record<string, unknown>) => Object.assign(bag, patch)),
    },
  };
}

describe("confirm before save", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to reviewing, so nothing is written unseen until you ask", async () => {
    vi.stubGlobal("chrome", { storage: fakeStorage() });
    await expect(readConfirmBeforeSave()).resolves.toBe(true);
  });

  it("reads back what the toggle stored", async () => {
    const storage = fakeStorage();
    vi.stubGlobal("chrome", { storage });
    await writeConfirmBeforeSave(false);
    expect(storage.bag[CONFIRM_BEFORE_SAVE]).toBe(false);
    await expect(readConfirmBeforeSave()).resolves.toBe(false);
  });

  // A value left by an older build, or by a hand-edited profile, is not a
  // reason to start saving pages without showing them.
  it("ignores a stored value that is not a boolean", async () => {
    vi.stubGlobal("chrome", { storage: fakeStorage({ [CONFIRM_BEFORE_SAVE]: "no" }) });
    await expect(readConfirmBeforeSave()).resolves.toBe(true);
  });

  it("falls back to reviewing when storage is absent or throws", async () => {
    vi.stubGlobal("chrome", undefined);
    await expect(readConfirmBeforeSave()).resolves.toBe(true);

    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => {
            throw new Error("storage is gone");
          }),
        },
      },
    });
    await expect(readConfirmBeforeSave()).resolves.toBe(true);
  });
});

// The switch whose default is a privacy decision rather than a convenience.
// Every one of these asserts the same thing from a different direction: the
// answer is false unless someone stored `true`, because the alternative is a
// capture that keeps the body of a page nobody meant to keep.
describe("storing the text of the page", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("is off until it is turned on", async () => {
    vi.stubGlobal("chrome", { storage: fakeStorage() });
    await expect(readCapturePageText()).resolves.toBe(false);
  });

  it("reads back what the switch stored", async () => {
    const storage = fakeStorage();
    vi.stubGlobal("chrome", { storage });
    await writeCapturePageText(true);
    expect(storage.bag[CAPTURE_PAGE_TEXT]).toBe(true);
    await expect(readCapturePageText()).resolves.toBe(true);
  });

  it("ignores a stored value that is not a boolean", async () => {
    vi.stubGlobal("chrome", { storage: fakeStorage({ [CAPTURE_PAGE_TEXT]: "yes" }) });
    await expect(readCapturePageText()).resolves.toBe(false);
  });

  // A storage read that fails must not be read as consent.
  it("falls back to off when storage is absent or throws", async () => {
    vi.stubGlobal("chrome", undefined);
    await expect(readCapturePageText()).resolves.toBe(false);

    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => {
            throw new Error("storage is gone");
          }),
        },
      },
    });
    await expect(readCapturePageText()).resolves.toBe(false);
  });
});
