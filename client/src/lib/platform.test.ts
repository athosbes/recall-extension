import { afterEach, describe, expect, it } from "vitest";
import { api, supportsRichNotifications } from "@/lib/platform";

/**
 * Both namespaces, set and unset by hand.
 *
 * No Chrome double here: what is under test is the choice between two globals,
 * so the globals are the fixture. `installChrome` would only be able to answer
 * for one of the two.
 */
interface Scope {
  browser?: unknown;
  chrome?: unknown;
}

const scope = globalThis as Scope;

function clear() {
  delete scope.browser;
  delete scope.chrome;
}

/** A namespace that remembers who asked, so `this` can be checked. */
function namespace(label: string) {
  return {
    label,
    storage: {
      local: {
        name: "local",
        get(key: string) {
          // Reads `this`, so a shim that copied the method off the namespace
          // rather than reading it in place would come back undefined here.
          return Promise.resolve({ [key]: `${label}:${(this as { name: string }).name}` });
        },
      },
    },
    notifications: { onClicked: {} as unknown },
  };
}

afterEach(clear);

describe("which namespace the extension APIs come from", () => {
  it("prefers browser, which is the one whose promises are documented in both engines", async () => {
    scope.chrome = namespace("chrome");
    scope.browser = namespace("browser");

    await expect(api.storage.local.get("key")).resolves.toEqual({ key: "browser:local" });
  });

  it("falls back to chrome, which is all a Chrome before 148 has", async () => {
    scope.chrome = namespace("chrome");

    await expect(api.storage.local.get("key")).resolves.toEqual({ key: "chrome:local" });
  });

  it("answers undefined rather than throwing where there is no extension API at all", () => {
    // A component test that installed no double, and `vite dev` serving the
    // dashboard as a plain page, both land here. Neither is an error.
    expect(api.storage).toBeUndefined();
    expect(api.runtime?.id).toBeUndefined();
  });

  it("reads the namespace at the call, not at import", async () => {
    // This file imported `api` before either global existed — which is exactly
    // what every other test file does, since the Chrome double is installed per
    // case. A value captured at import time would be stuck as undefined.
    expect(api.storage).toBeUndefined();

    scope.chrome = namespace("first");
    await expect(api.storage.local.get("key")).resolves.toEqual({ key: "first:local" });

    scope.chrome = namespace("second");
    await expect(api.storage.local.get("key")).resolves.toEqual({ key: "second:local" });
  });
});

describe("whether notifications may carry more than the four fields", () => {
  it("says yes when the browser has an event for a button being clicked", () => {
    const chrome = namespace("chrome");
    (chrome.notifications as Record<string, unknown>).onButtonClicked = {};
    scope.chrome = chrome;

    expect(supportsRichNotifications()).toBe(true);
  });

  it("says no when it does not, which is Firefox", () => {
    // Firefox implements type, title, message and iconUrl, has no notification
    // buttons, and therefore has no onButtonClicked. One gap, two symptoms.
    scope.browser = namespace("browser");

    expect(supportsRichNotifications()).toBe(false);
  });

  it("says no when there is no extension API to ask", () => {
    expect(supportsRichNotifications()).toBe(false);
  });
});
