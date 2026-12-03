// A Chrome extension API double, enough of one to drive the service worker.
//
// It exists because of what its absence cost: `background/index.ts` and
// `popup.tsx` are the two files in this repository with the most branches and
// they had no tests at all, not through neglect but because importing either
// one throws on the first `chrome.*` it touches. The link-context fix shipped
// untested for exactly that reason.
//
// So this is deliberately a *recording* double rather than a pile of spies. The
// service worker's whole job is side effects — badge text, menu items, a crop
// left in session storage, a notification — and a test that asserts "setBadgeText
// was called with these arguments" is asserting the call, not the outcome. What
// a reader wants to know is what the toolbar now says, so `badgeText` is a map
// from tab id to the text that tab's badge ends up showing.
//
// Two rules it holds to, because breaking either turns a passing test into a
// lie:
//
//   - Nothing resolves synchronously that Chrome resolves asynchronously. Every
//     promise-returning method really returns a promise, so a handler that
//     forgets to await is a test failure rather than a coin flip.
//   - Nothing is permissive where Chrome is strict. `tabs.get` on a tab that is
//     gone rejects; `tabs.sendMessage` with no responder rejects, which is the
//     signal `ensureContentScript` reads to decide whether to inject.

/** A listener list with the shape `chrome.events.Event` presents. */
export interface FakeEvent<Args extends unknown[]> {
  addListener(listener: (...args: Args) => unknown): void;
  removeListener(listener: (...args: Args) => unknown): void;
  hasListeners(): boolean;
  /** Test-facing: calls every listener and collects what they returned. */
  emit(...args: Args): unknown[];
}

function fakeEvent<Args extends unknown[]>(): FakeEvent<Args> {
  const listeners = new Set<(...args: Args) => unknown>();
  return {
    addListener: (listener) => void listeners.add(listener),
    removeListener: (listener) => void listeners.delete(listener),
    hasListeners: () => listeners.size > 0,
    emit: (...args) => [...listeners].map((listener) => listener(...args)),
  };
}

export interface FakeTab {
  id: number;
  url?: string;
  title?: string;
  windowId: number;
  active: boolean;
}

export interface FakeMenuItem {
  id: string;
  title: string;
  contexts: string[];
}

export interface FakeNotification {
  id: string;
  title: string;
  message: string;
  buttons?: { title: string }[];
  requireInteraction?: boolean;
}

/** A node of the bookmark tree, as much of one as the import reads. */
export interface FakeBookmarkNode {
  title?: string;
  url?: string;
  dateAdded?: number;
  children?: FakeBookmarkNode[];
}

export interface FakeAlarm {
  name: string;
  periodInMinutes?: number;
}

/** A message a tab's content script would answer, keyed by `type`. */
export type TabResponder = (message: { type?: string } & Record<string, unknown>) => unknown;

export const EXTENSION_ID = "recalltestextensionidaaaaaaaaaaaa";
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}/`;

type StorageBag = Record<string, unknown>;

/**
 * One `chrome.storage` area.
 *
 * `get` takes four shapes in the real API and the extension uses three of them,
 * so all four are here rather than only the one a given test happens to need —
 * a double that supports less than the code does fails in the test rather than
 * in the browser.
 */
function storageArea(bag: StorageBag) {
  return {
    async get(keys?: string | string[] | StorageBag | null): Promise<StorageBag> {
      if (keys === undefined || keys === null) return { ...bag };
      if (typeof keys === "string") return keys in bag ? { [keys]: bag[keys] } : {};
      if (Array.isArray(keys)) {
        const out: StorageBag = {};
        for (const key of keys) if (key in bag) out[key] = bag[key];
        return out;
      }
      const out: StorageBag = { ...keys };
      for (const key of Object.keys(keys)) if (key in bag) out[key] = bag[key];
      return out;
    },
    async set(items: StorageBag): Promise<void> {
      Object.assign(bag, items);
    },
    async remove(keys: string | string[]): Promise<void> {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete bag[key];
    },
    async clear(): Promise<void> {
      for (const key of Object.keys(bag)) delete bag[key];
    },
  };
}

export interface FakeChrome {
  // --- the namespace, as the code under test sees it ---
  runtime: {
    id: string;
    getURL(path: string): string;
    sendMessage(message: unknown): Promise<unknown>;
    onInstalled: FakeEvent<[]>;
    onMessage: FakeEvent<[unknown, chrome.runtime.MessageSender, (response: unknown) => void]>;
    lastError?: { message: string };
  };
  tabs: {
    get(tabId: number): Promise<FakeTab>;
    query(info: {
      active?: boolean;
      currentWindow?: boolean;
      lastFocusedWindow?: boolean;
    }): Promise<FakeTab[]>;
    create(info: { url: string; active?: boolean }): Promise<FakeTab>;
    update(info: { url: string }): Promise<FakeTab | undefined>;
    sendMessage(tabId: number, message: Record<string, unknown>): Promise<unknown>;
    captureVisibleTab(windowId: number, options: { format: string }): Promise<string>;
    onUpdated: FakeEvent<[number, { status?: string; url?: string }, FakeTab]>;
    onActivated: FakeEvent<[{ tabId: number }]>;
  };
  omnibox: {
    setDefaultSuggestion(suggestion: { description: string }): void;
    onInputChanged: FakeEvent<[string, (suggestions: chrome.omnibox.SuggestResult[]) => void]>;
    onInputEntered: FakeEvent<[string, `${chrome.omnibox.OnInputEnteredDisposition}`]>;
  };
  contextMenus: {
    create(item: FakeMenuItem): void;
    removeAll(callback?: () => void): void;
    onClicked: FakeEvent<[chrome.contextMenus.OnClickData, FakeTab | undefined]>;
  };
  storage: {
    local: ReturnType<typeof storageArea>;
    session: ReturnType<typeof storageArea>;
  };
  notifications: {
    create(id: string, options: Record<string, unknown>): Promise<string>;
    clear(id: string): Promise<boolean>;
    onClicked: FakeEvent<[string]>;
    onButtonClicked: FakeEvent<[string, number]>;
  };
  action: {
    setBadgeText(details: { tabId?: number; text: string }): Promise<void>;
    setTitle(details: { tabId?: number; title: string }): Promise<void>;
    setBadgeBackgroundColor(details: { color: string }): Promise<void>;
    openPopup(): Promise<void>;
  };
  alarms: {
    create(name: string, info: { periodInMinutes?: number }): void;
    onAlarm: FakeEvent<[FakeAlarm]>;
  };
  scripting: {
    executeScript(details: { target: { tabId: number }; files: string[] }): Promise<unknown[]>;
  };
  permissions: {
    request(request: { permissions: string[] }): Promise<boolean>;
    remove(request: { permissions: string[] }): Promise<boolean>;
    contains(request: { permissions: string[] }): Promise<boolean>;
  };
  bookmarks: {
    getTree(): Promise<FakeBookmarkNode[]>;
  };

  // --- what the test reads back ---
  /** Badge text per tab id. "" is Chrome's way of saying "no badge". */
  badgeText: Map<number, string>;
  badgeTitle: Map<number, string>;
  badgeColor?: string;
  menuItems: FakeMenuItem[];
  notificationLog: FakeNotification[];
  alarmLog: FakeAlarm[];
  /** URLs handed to `tabs.create`, in order. */
  openedTabs: string[];
  /** URLs handed to `tabs.update` — where the address bar sent the current tab. */
  navigatedTabs: string[];
  /** The line the address bar shows above the suggestions, last one wins. */
  defaultSuggestion?: string;
  injectedScripts: { tabId: number; files: string[] }[];
  popupOpenCount: number;
  /** Each `permissions.request`, in order, as the user was asked. */
  permissionRequests: string[][];
  /**
   * What is granted right now.
   *
   * A set rather than a log because the question a test asks about an optional
   * permission is not only "was it requested" but "is it still held" — the
   * bookmark import is supposed to hand it back.
   */
  grantedPermissions: Set<string>;
  local: StorageBag;
  session: StorageBag;

  // --- what the test controls ---
  /** Registers the tabs the browser is pretending to have. */
  setTabs(tabs: Partial<FakeTab>[]): FakeTab[];
  /** What a tab answers `tabs.sendMessage`; absent means "no content script". */
  respondInTab(tabId: number, responder: TabResponder | undefined): void;
  /** What `captureVisibleTab` hands back. */
  setVisibleTabImage(dataUrl: string): void;
  /** Make `action.openPopup()` refuse, the way Chrome does outside a gesture. */
  refusePopup(refuse: boolean): void;
  /** What the user does at the permission prompt. Granting is the default. */
  answerPermissionRequest(grant: boolean): void;
  /** The tree `bookmarks.getTree()` hands back. */
  setBookmarkTree(tree: FakeBookmarkNode[]): void;
  /** A sender that passes the extension-page check in the worker. */
  extensionPageSender(): chrome.runtime.MessageSender;
}

export interface InstallOptions {
  /** Tabs the browser starts with. */
  tabs?: Partial<FakeTab>[];
  /** Initial `chrome.storage.local` contents. */
  local?: StorageBag;
  /** Initial `chrome.storage.session` contents. */
  session?: StorageBag;
}

/**
 * Builds the double and installs it as `globalThis.chrome`.
 *
 * It installs itself because the modules under test read `chrome` at import
 * time, so a test has to have the global in place before the dynamic import —
 * returning an object the caller then has to remember to assign would make
 * forgetting the common mistake.
 */
export function installChrome(options: InstallOptions = {}): FakeChrome {
  const local: StorageBag = { ...options.local };
  const session: StorageBag = { ...options.session };
  const responders = new Map<number, TabResponder>();

  let tabs: FakeTab[] = [];
  let visibleTabImage = "data:image/png;base64,iVBORw0KGgo=";
  let popupRefused = false;
  let permissionGranted = true;
  let bookmarkTree: FakeBookmarkNode[] = [];

  const fake: FakeChrome = {
    runtime: {
      id: EXTENSION_ID,
      getURL: (path) => `${EXTENSION_ORIGIN}${path.replace(/^\//, "")}`,
      // The worker is the thing being driven, so a message sent *from* it has
      // no receiver. Chrome rejects in that case, and events.ts depends on
      // that rejection being catchable rather than thrown.
      sendMessage: async () => {
        throw new Error("Could not establish connection. Receiving end does not exist.");
      },
      onInstalled: fakeEvent(),
      onMessage: fakeEvent(),
    },

    tabs: {
      get: async (tabId) => {
        const tab = tabs.find((entry) => entry.id === tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}.`);
        return tab;
      },
      query: async (info) => tabs.filter((tab) => (info.active === undefined ? true : tab.active)),
      create: async ({ url, active = true }) => {
        fake.openedTabs.push(url);
        const tab: FakeTab = { id: 9000 + fake.openedTabs.length, url, windowId: 1, active };
        return tab;
      },
      // No tab id: Chrome takes this as the active tab of the current window,
      // which is what the address bar means by "this tab".
      update: async ({ url }) => {
        fake.navigatedTabs.push(url);
        const tab = tabs.find((entry) => entry.active);
        if (tab) tab.url = url;
        return tab;
      },
      sendMessage: async (tabId, message) => {
        const responder = responders.get(tabId);
        // No responder is "no content script in that tab", which is the case
        // `ensureContentScript` and `readPageMetadata` both branch on.
        if (!responder) throw new Error("Could not establish connection. Receiving end does not exist.");
        return responder(message);
      },
      captureVisibleTab: async () => visibleTabImage,
      onUpdated: fakeEvent(),
      onActivated: fakeEvent(),
    },

    omnibox: {
      setDefaultSuggestion: ({ description }) => void (fake.defaultSuggestion = description),
      onInputChanged: fakeEvent(),
      onInputEntered: fakeEvent(),
    },

    contextMenus: {
      create: (item) => void fake.menuItems.push(item),
      removeAll: (callback) => {
        fake.menuItems.length = 0;
        // Chrome calls this back asynchronously, and the worker creates every
        // item inside it, so resolving it on a microtask rather than inline is
        // the difference between testing the real ordering and a nicer one.
        if (callback) void Promise.resolve().then(callback);
      },
      onClicked: fakeEvent(),
    },

    storage: { local: storageArea(local), session: storageArea(session) },

    notifications: {
      create: async (id, options) => {
        fake.notificationLog.push({
          id,
          title: String(options.title ?? ""),
          message: String(options.message ?? ""),
          buttons: options.buttons as { title: string }[] | undefined,
          requireInteraction: options.requireInteraction as boolean | undefined,
        });
        return id;
      },
      clear: async (id) => {
        const before = fake.notificationLog.length;
        fake.notificationLog = fake.notificationLog.filter((entry) => entry.id !== id);
        return fake.notificationLog.length < before;
      },
      onClicked: fakeEvent(),
      onButtonClicked: fakeEvent(),
    },

    action: {
      setBadgeText: async ({ tabId, text }) => {
        if (tabId !== undefined) fake.badgeText.set(tabId, text);
      },
      setTitle: async ({ tabId, title }) => {
        if (tabId !== undefined) fake.badgeTitle.set(tabId, title);
      },
      setBadgeBackgroundColor: async ({ color }) => {
        fake.badgeColor = color;
      },
      openPopup: async () => {
        // Chrome refuses outside a user gesture, and both callers have a
        // fallback that only runs on the rejection.
        if (popupRefused) throw new Error("openPopup() may only be called in response to a user gesture.");
        fake.popupOpenCount += 1;
      },
    },

    alarms: {
      create: (name, info) => void fake.alarmLog.push({ name, ...info }),
      onAlarm: fakeEvent(),
    },

    scripting: {
      executeScript: async ({ target, files }) => {
        fake.injectedScripts.push({ tabId: target.tabId, files });
        return [];
      },
    },

    permissions: {
      request: async ({ permissions }) => {
        fake.permissionRequests.push([...permissions]);
        if (!permissionGranted) return false;
        for (const permission of permissions) fake.grantedPermissions.add(permission);
        return true;
      },
      remove: async ({ permissions }) => {
        for (const permission of permissions) fake.grantedPermissions.delete(permission);
        return true;
      },
      contains: async ({ permissions }) =>
        permissions.every((permission) => fake.grantedPermissions.has(permission)),
    },

    bookmarks: {
      // Strict, like Chrome: the namespace exists because the manifest lists
      // `bookmarks` as optional, and calling it without the grant fails. A
      // permissive double here would hide the one ordering that matters — the
      // request has to come before the read.
      getTree: async () => {
        if (!fake.grantedPermissions.has("bookmarks")) {
          throw new Error("The 'bookmarks' permission is required.");
        }
        return bookmarkTree;
      },
    },

    badgeText: new Map(),
    badgeTitle: new Map(),
    menuItems: [],
    notificationLog: [],
    alarmLog: [],
    openedTabs: [],
    navigatedTabs: [],
    injectedScripts: [],
    popupOpenCount: 0,
    permissionRequests: [],
    grantedPermissions: new Set(),
    local,
    session,

    setTabs: (next) => {
      tabs = next.map((tab, index) => ({
        id: tab.id ?? index + 1,
        url: tab.url,
        title: tab.title,
        windowId: tab.windowId ?? 1,
        active: tab.active ?? index === 0,
      }));
      return tabs;
    },
    respondInTab: (tabId, responder) => {
      if (responder) responders.set(tabId, responder);
      else responders.delete(tabId);
    },
    setVisibleTabImage: (dataUrl) => void (visibleTabImage = dataUrl),
    refusePopup: (refuse) => void (popupRefused = refuse),
    answerPermissionRequest: (grant) => void (permissionGranted = grant),
    setBookmarkTree: (tree) => void (bookmarkTree = tree),
    // Both halves matter: a content script carries the extension's id too, and
    // only the URL tells the worker it is talking to one of its own pages.
    extensionPageSender: () =>
      ({ id: EXTENSION_ID, url: `${EXTENSION_ORIGIN}popup.html` }) as chrome.runtime.MessageSender,
  };

  fake.setTabs(options.tabs ?? []);
  (globalThis as { chrome?: unknown }).chrome = fake;
  return fake;
}

/** Removes the double, so a test that forgot to install one fails loudly. */
export function uninstallChrome() {
  delete (globalThis as { chrome?: unknown }).chrome;
}

/**
 * Sends a message to the worker's `onMessage` listeners and resolves with the
 * response.
 *
 * The listener contract is the awkward part of `chrome.runtime.onMessage` and
 * the worker depends on both halves of it: returning `true` keeps the channel
 * open for an async `sendResponse`, and anything else closes it immediately. A
 * helper that waits for the response when the listener asked to, and resolves
 * `undefined` when it did not, is the difference between a test that pins the
 * contract and one that hangs.
 */
export function sendRuntimeMessage(
  fake: FakeChrome,
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  return new Promise((resolve) => {
    let settled = false;
    const sendResponse = (response: unknown) => {
      settled = true;
      resolve(response);
    };
    const kept = fake.runtime.onMessage.emit(message, sender, sendResponse).some((value) => value === true);
    if (!kept && !settled) resolve(undefined);
  });
}
