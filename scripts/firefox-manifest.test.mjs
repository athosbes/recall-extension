import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { API_FLOOR, GECKO_ID, STRICT_MIN_VERSION, toFirefoxManifest } from "./firefox-manifest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The manifest the extension actually ships with, not a sample of one. */
const CHROME_MANIFEST = JSON.parse(
  await readFile(path.join(root, "client", "public", "manifest.json"), "utf8"),
);

describe("the Firefox manifest, derived from the Chrome one", () => {
  it("gives Firefox a background it can run", () => {
    // Firefox has no extension service workers, so a package carrying only
    // `service_worker` installs, does nothing, and says nothing about why: no
    // badge, no context menu, no backup alarm, no address-bar search.
    const firefox = toFirefoxManifest(CHROME_MANIFEST);

    expect(firefox.background).toEqual({ scripts: ["background.js"], type: "module" });
    expect(firefox.background.service_worker).toBeUndefined();
  });

  it("keeps the module type, because the worker entry imports a shared chunk", () => {
    // Vite emits background.js as an ES module that imports from assets/. A
    // classic script would throw on the first import and the add-on would be
    // just as dead as with no background at all.
    expect(toFirefoxManifest(CHROME_MANIFEST).background.type).toBe("module");
  });

  it("carries an id, so that two builds are one add-on", () => {
    const { gecko } = toFirefoxManifest(CHROME_MANIFEST).browser_specific_settings;

    expect(gecko.id).toBe(GECKO_ID);
    // Email-shaped or brace-wrapped UUID are the two forms Firefox accepts.
    expect(gecko.id).toMatch(/^[^@\s]+@[^@\s]+$|^\{[0-9a-f-]{36}\}$/i);
  });

  it("will not install on a Firefox too old for the APIs it uses", () => {
    // The floor is `tabs.captureVisibleTab` with nothing but `activeTab`
    // granted, which arrived in 126. Below that the screenshot silently fails
    // on every page, and the alternative — asking for <all_urls> — is the one
    // thing the README promises Recall does not do.
    const { gecko } = toFirefoxManifest(CHROME_MANIFEST).browser_specific_settings;

    expect(gecko.strict_min_version).toBe(STRICT_MIN_VERSION);
    expect(Number(gecko.strict_min_version.split(".")[0])).toBeGreaterThanOrEqual(
      Number(API_FLOOR.split(".")[0]),
    );
  });

  it("changes nothing else", () => {
    // The whole value of deriving rather than duplicating: a permission, a
    // command, an icon size or a locale key added to the Chrome manifest is in
    // the Firefox one without anybody remembering to put it there. So this
    // asserts the complement — everything except the two keys that differ comes
    // through untouched, whatever it happens to be.
    const firefox = toFirefoxManifest(CHROME_MANIFEST);

    const rest = { ...firefox };
    delete rest.background;
    delete rest.browser_specific_settings;

    const original = { ...CHROME_MANIFEST };
    delete original.background;

    expect(rest).toEqual(original);
  });

  it("leaves the Chrome manifest alone", () => {
    // Both packages are built in one run from one parsed file, so a derivation
    // that mutated its input would quietly give Chrome the Firefox background.
    const before = structuredClone(CHROME_MANIFEST);
    toFirefoxManifest(CHROME_MANIFEST);

    expect(CHROME_MANIFEST).toEqual(before);
  });

  it("keeps the keys Firefox supports and Chrome also has", () => {
    // Checked against MDN's compatibility data rather than from memory: omnibox
    // is Firefox 52, optional_permissions 55, the MV3 action 109, and
    // content_security_policy.extension_pages 72 — all at or below the
    // strict_min_version above, so none of them is a reason to ship less.
    const firefox = toFirefoxManifest(CHROME_MANIFEST);

    expect(firefox.omnibox?.keyword).toBe("rc");
    expect(firefox.optional_permissions).toEqual(["bookmarks", "downloads"]);
    expect(firefox.action?.default_popup).toBe("popup.html");
    expect(firefox.content_security_policy?.extension_pages).toContain("connect-src 'none'");
  });
});
