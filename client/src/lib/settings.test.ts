import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIRM_BEFORE_SAVE, readConfirmBeforeSave, writeConfirmBeforeSave } from "./settings";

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
