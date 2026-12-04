// The one place that decides which namespace the extension APIs are read from.
//
// Chrome puts them on `chrome`. Firefox and Safari put them on `browser`, which
// is the proposed standard, and Chrome has had `browser` too since 148 — so
// `browser` is the namespace to prefer and `chrome` is the fallback, rather
// than a branch on which engine is running.
//
// The reason it is a preference and not a nicety: every call in this codebase is
// awaited. Firefox answers to `chrome` as a porting aid, but what MDN documents
// about that namespace is callback support — it does not say what a `chrome.*`
// call returns when no callback is passed, and "the promise Firefox probably
// returns" is not something to build a library on. `browser` is documented to
// return promises in both engines. So the rule is: ask for the namespace whose
// contract is written down.
//
// Why a Proxy rather than `const api = globalThis.browser ?? globalThis.chrome`:
// the namespace has to be read at the moment of the call, not when this module
// is first imported. The unit suite installs its double per test, long after
// every import has run (see client/src/test/chrome.ts), so a value captured at
// import time would be `undefined`, or the double from the test before.

/** The API surface, as `@types/chrome` describes it. Firefox's `browser` is a superset for everything used here. */
type ExtensionApi = typeof chrome;

interface ApiScope {
  browser?: ExtensionApi;
  chrome?: ExtensionApi;
}

function extensionApi(): ExtensionApi | undefined {
  const scope = globalThis as unknown as ApiScope;
  return scope.browser ?? scope.chrome;
}

/**
 * The extension APIs, resolved per property access.
 *
 * Reads like the global it replaces — `api.storage.local.get(…)` — and the
 * method is read off the real namespace object, so `this` is whatever the
 * browser expects it to be.
 *
 * Each namespace comes back `undefined` when there is no API to read it from,
 * which makes `api.runtime?.id` a safe question to ask anywhere. There are
 * three ways to have no API, and all of them happen: a component test under
 * jsdom that never installed the double, the dashboard opened as a plain web
 * page by `vite dev`, and a page in a browser with no extension APIs at all.
 * None is an error, so this is `undefined` rather than a throw — and callers
 * that used to ask `typeof chrome !== "undefined"` first can stop, because the
 * question they actually wanted to ask now answers itself.
 */
export const api: ExtensionApi = new Proxy({} as ExtensionApi, {
  get: (_target, property) => extensionApi()?.[property as keyof ExtensionApi],
});

/**
 * Whether a notification may carry more than the four fields every engine has.
 *
 * Chrome's `NotificationOptions` has ten; Firefox implements `type`, `title`,
 * `message` and `iconUrl` and **throws** on any other property rather than
 * ignoring it — so `priority`, `buttons` and `requireInteraction` have to be
 * left out there, not sent and quietly dropped.
 *
 * The probe is `notifications.onButtonClicked`, which Firefox does not have.
 * That is not a proxy for "is this Firefox": it is the same gap asked about from
 * the other end. A browser that cannot tell this extension that a notification
 * button was clicked has no business being handed one to draw, and the two are
 * missing together because they are one feature.
 */
export function supportsRichNotifications(): boolean {
  return Boolean(extensionApi()?.notifications?.onButtonClicked);
}
